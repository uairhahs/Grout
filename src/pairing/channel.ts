// A connection to the MosaicShell Grout is paired with, once each has proved it knows the secret. To the bridge it looks
// like a native messaging port; underneath, every message is encrypted.

import * as pairing from "./crypto.ts";
import { Line, PORTS, type LineDeps } from "./line.ts";
import type { Pairing } from "./store.ts";

export type LinkPort = {
  postMessage(message: unknown): void;
  listen(onMessage: (message: unknown) => void, onClose: () => void): void;
  close(): void;
};
/** "unknown": something answered that it has no such pairing. "absent": nothing answered that could be believed. */
export type Attempt = LinkPort | "unknown" | "absent";

const MAX_PLAIN_BYTES = 65536;

function channel(
  line: Line,
  out: pairing.FrameCipher,
  back: pairing.FrameCipher,
): LinkPort {
  // Encrypting takes a moment, so each direction is a queue: frames must go out and be opened in order.
  let sending = Promise.resolve();
  let reading = Promise.resolve();
  return {
    postMessage(message) {
      const text = JSON.stringify(message);
      if (new TextEncoder().encode(text).length > MAX_PLAIN_BYTES) return;
      sending = sending.then(async () => {
        const frame = await out.seal(text);
        if (line.socket.readyState === WebSocket.OPEN) line.socket.send(frame);
      });
    },
    listen(onMessage, onClose) {
      line.release((data) => {
        reading = reading.then(async () => {
          const text =
            data instanceof ArrayBuffer
              ? await back.open(new Uint8Array(data))
              : null;
          if (text === null) return line.close();
          let message: unknown;
          try {
            message = JSON.parse(text);
          } catch {
            return line.close();
          }
          onMessage(message);
        });
      }, onClose);
    },
    close() {
      void sending.then(() => line.close());
    },
  };
}

async function prove(line: Line, { id, secret }: Pairing): Promise<Attempt> {
  const nonce = pairing.randomNonce();
  const challenge = await line.ask({
    type: "auth-start",
    v: 1,
    id: pairing.toBase64Url(id),
    nonce: pairing.toBase64Url(nonce),
  });
  if (challenge?.type === "unpaired") return "unknown";
  const theirNonce = pairing.fromBase64Url(challenge?.nonce);
  const theirProof = pairing.fromBase64Url(challenge?.proof);
  if (
    challenge?.type !== "auth-challenge" ||
    theirNonce?.length !== pairing.NONCE_BYTES ||
    !theirProof
  )
    return "absent";

  const session = pairing.sessionOf(id, nonce, theirNonce);
  if (!(await pairing.isMosaicshellProof(secret, session, theirProof)))
    return "absent";
  const out = await pairing.FrameCipher.to("mosaicshell", secret, session);
  const back = await pairing.FrameCipher.to("grout", secret, session);
  const proof = await pairing.groutProof(secret, session);
  if (line.closed) return "absent";
  line.send({ type: "auth-proof", proof: pairing.toBase64Url(proof) });
  return channel(line, out, back);
}

/** Tries every port at once and keeps the first MosaicShell that proves it holds this pairing. */
export function connectTo(deps: LineDeps, paired: Pairing): Promise<Attempt> {
  return new Promise((resolve) => {
    let left = PORTS.length;
    let settled = false;
    let result: Attempt = "absent";
    for (const port of PORTS) {
      const line = new Line(deps, port);
      void prove(line, paired)
        .catch((): Attempt => "absent")
        .then((attempt) => {
          left -= 1;
          if (typeof attempt === "string" || settled) line.close();
          else {
            settled = true;
            resolve(attempt);
          }
          if (attempt === "unknown") result = "unknown";
          if (left === 0 && !settled) resolve(result);
        });
    }
  });
}
