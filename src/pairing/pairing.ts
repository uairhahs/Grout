// Pairing with a MosaicShell on this computer, and what Grout remembers of it. The person starts and confirms it in the
// popup, but it runs here in the worker, because the popup closes as soon as they click on MosaicShell.

import { connectTo, type Attempt } from "./channel.ts";
import * as crypto from "./crypto.ts";
import { Line, PORTS, type LineDeps } from "./line.ts";
import type { Pairing, PairingStore } from "./store.ts";

/** "compare": the code is shown. "confirmed": the person agreed here and MosaicShell has not yet. */
export type PairingStep = "compare" | "confirmed" | "stopped";
type Current = {
  line?: Line;
  code?: string;
  confirm?: () => void;
  confirmed: boolean;
};
export type PairingOptions = LineDeps & {
  store: PairingStore;
  now: () => number;
  /** The step changed. */
  onChange: () => void;
  /** Both sides agreed and the pairing is kept. */
  onPaired: () => void;
};

const OPEN_MS = 5 * 60_000;
const WAIT_MS = 20_000;
/** The popup asks for the status every second; looking for MosaicShell that often is not needed. */
const LOOK_EVERY_MS = 2000;

export function createPairing(options: PairingOptions) {
  const { store, now, onChange, onPaired } = options;
  let kept: Pairing[] = [];
  let current: Current | null = null;
  let stopped = false;
  let seen = { found: false, open: false };
  let looking = false;
  let lookedAt = -Infinity;

  async function load(): Promise<void> {
    kept = await store.load().catch(() => []);
  }

  /** Asks every port whether pairing is open there. The first open line in port order is kept, the others are closed. */
  async function ask(): Promise<Line | undefined> {
    const lines = PORTS.map((port) => new Line(options, port));
    const answers = await Promise.all(
      lines.map((line) => line.ask({ type: "pair-ask", v: 1 })),
    );
    const found = answers.map((answer) => answer?.type === "pair-state");
    const chosen = lines.find(
      (line, i) => found[i] && answers[i]?.open === true && !line.closed,
    );
    for (const line of lines) if (line !== chosen) line.close();
    seen = { found: found.includes(true), open: chosen !== undefined };
    return chosen;
  }

  /** Finds out, for the open popup, whether a MosaicShell is there and ready to pair. */
  async function look(): Promise<void> {
    if (looking || current || now() - lookedAt < LOOK_EVERY_MS) return;
    looking = true;
    try {
      (await ask())?.close();
    } finally {
      looking = false;
      lookedAt = now();
    }
  }

  /** Both confirmations, or null when either side stopped or did not answer in time. */
  async function confirmedByBoth(
    attempt: Current,
    line: Line,
    agreed: crypto.Agreement,
    replaces: crypto.Bytes,
  ): Promise<boolean> {
    let waiting: ReturnType<LineDeps["setTimeout"]>;
    const keepAwake = () => {
      line.send({ type: "pair-wait" });
      waiting = options.setTimeout(keepAwake, WAIT_MS);
    };
    waiting = options.setTimeout(keepAwake, WAIT_MS);
    const here = new Promise<boolean>((resolve) => {
      attempt.confirm = () => resolve(true);
    }).then(async () => {
      const mac = await crypto.groutOk(agreed.secret, replaces);
      line.send({
        type: "pair-ok",
        replaces: crypto.toBase64Url(replaces),
        mac: crypto.toBase64Url(mac),
      });
      return true;
    });
    const there = line.answer(OPEN_MS).then(async (message) => {
      const mac = crypto.fromBase64Url(message?.mac);
      return (
        message?.type === "pair-ok" &&
        mac !== null &&
        (await crypto.isMosaicshellOk(agreed.secret, mac))
      );
    });
    try {
      if (!(await there)) return false;
      // MosaicShell agreed. Until the person agrees here too, it can still close the line or run out of time.
      const gone = line.answer(OPEN_MS).then(() => false);
      return await Promise.race([here, gone]);
    } finally {
      options.clearTimeout(waiting);
    }
  }

  async function exchange(attempt: Current): Promise<Pairing | null> {
    const line = attempt.line!;
    const keys = await crypto.newKeys();
    const pub = await crypto.publicBytes(keys);
    const nonce = crypto.randomNonce();
    const commit = await crypto.commitment(pub, nonce);
    line.send({
      type: "pair-start",
      v: 1,
      commit: crypto.toBase64Url(commit),
    });
    const answer = await line.answer();
    const theirs = crypto.fromBase64Url(answer?.pub);
    if (answer?.type !== "pair-key" || !theirs) return null;
    const agreed = await crypto.agree(keys, theirs, nonce);
    if (!agreed) return null;
    line.send({
      type: "pair-reveal",
      pub: crypto.toBase64Url(pub),
      nonce: crypto.toBase64Url(nonce),
    });

    attempt.code = agreed.code;
    const old = kept.at(-1);
    const both = confirmedByBoth(
      attempt,
      line,
      agreed,
      old?.id ?? new Uint8Array(),
    );
    onChange();
    if (!(await both)) return null;
    const paired = { id: agreed.id, secret: agreed.secret, pairedAt: now() };
    const next = old ? [paired, old] : [paired];
    await store.save(next);
    kept = next;
    return paired;
  }

  async function pair(): Promise<void> {
    if (current) return;
    const attempt: Current = { confirmed: false };
    current = attempt;
    stopped = false;
    let paired: Pairing | null = null;
    try {
      attempt.line = await ask();
      if (!attempt.line) {
        current = null;
        onChange();
        return;
      }
      paired = await exchange(attempt);
    } catch {
      paired = null;
    }
    attempt.line?.close();
    current = null;
    stopped = paired === null;
    seen = { found: seen.found, open: false };
    onChange();
    if (paired) onPaired();
  }

  function confirm(): void {
    if (!current?.confirm || current.confirmed) return;
    current.confirmed = true;
    current.confirm();
    onChange();
  }

  /** Closing the line ends the attempt on both sides. */
  function cancel(): void {
    current?.line?.close();
  }

  /** Connects with the newest pairing that works, and then drops the one it replaced. */
  async function connect(): Promise<{ attempt: Attempt; pairedAt: number }> {
    let unknown = false;
    for (const paired of [...kept]) {
      const attempt = await connectTo(options, paired);
      if (typeof attempt !== "string") {
        if (kept.length > 1 && kept.includes(paired)) {
          kept = [paired];
          await store.save(kept).catch(() => {});
        }
        stopped = false;
        return { attempt, pairedAt: paired.pairedAt };
      }
      unknown ||= attempt === "unknown";
    }
    return { attempt: unknown ? "unknown" : "absent", pairedAt: 0 };
  }

  async function forget(): Promise<void> {
    kept = [];
    seen = { found: true, open: false };
    await store.save([]).catch(() => {});
  }

  function step(): PairingStep | undefined {
    if (current?.code) return current.confirmed ? "confirmed" : "compare";
    return stopped ? "stopped" : undefined;
  }

  return {
    load,
    look,
    pair,
    confirm,
    cancel,
    connect,
    forget,
    isPaired: () => kept.length > 0,
    status: () => ({
      step: step(),
      code: current?.code,
      found: seen.found,
      open: seen.open,
    }),
  };
}

export type PairingControl = ReturnType<typeof createPairing>;
