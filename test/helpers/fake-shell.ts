// A stand-in for MosaicShell's side of docs/pairing.md, behind sockets that exist only in memory. It uses Node's own
// cryptography, not Grout's, so the two agree only when both follow the document.
import nodeCrypto from "node:crypto";

const b64 = (bytes) => Buffer.from(bytes).toString("base64url");
const raw = (text) => Buffer.from(text, "base64url");
const mac = (key, label, ...parts) =>
  nodeCrypto
    .createHmac("sha256", key)
    .update(Buffer.concat([Buffer.from(label), ...parts]))
    .digest();
const sha = (...parts) =>
  nodeCrypto.createHash("sha256").update(Buffer.concat(parts)).digest();

// Web Crypto works on real threads, so how many turns of the event loop it takes depends on how busy the machine is.
// Counting what is under way lets `settle` wait for it instead of guessing.
let underWay = 0;
const subtle = crypto.subtle as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
for (const name of ["generateKey", "importKey", "exportKey", "deriveBits", "deriveKey", "digest", "sign", "verify", "encrypt", "decrypt"]) {
  const real = subtle[name].bind(crypto.subtle);
  subtle[name] = (...args) => {
    underWay++;
    return real(...args).finally(() => underWay--);
  };
}

/** Waits until nothing is left to do: no cryptography under way, for several turns of the event loop in a row. */
export async function settle(): Promise<void> {
  const end = Date.now() + 10_000;
  for (let quiet = 0; quiet < 10; ) {
    await new Promise((resolve) => setImmediate(resolve));
    quiet = underWay === 0 ? quiet + 1 : 0;
    if (Date.now() > end) throw new Error("the cryptography did not finish");
  }
}

export function makeShell({ port = 27316, running = true }: any = {}): any {
  const shell: any = {
    running,
    pairingOpen: false,
    /** id -> secret */
    known: new Map(),
    opened: [],
    received: [],
    waits: 0,
    code: undefined,
    /** Set to misbehave: "proof", "ok", "silent". */
    fault: undefined,
    connection: undefined,
  };

  shell.open = (url, protocol) => {
    shell.opened.push(url);
    const socket: any = { readyState: 0, protocol };
    const close = () => {
      if (socket.readyState === 3) return;
      socket.readyState = 3;
      if (shell.connection?.socket === socket) shell.connection = undefined;
      if (shell.attempt?.socket === socket) shell.attempt = undefined;
      queueMicrotask(() => socket.onclose?.());
    };
    socket.close = close;
    socket.send = () => {};
    if (!shell.running || url !== `ws://127.0.0.1:${port}/grout/v1`) {
      queueMicrotask(close);
      return socket;
    }
    const reply = (message) =>
      queueMicrotask(() => {
        if (socket.readyState === 1)
          socket.onmessage?.({ data: JSON.stringify(message) });
      });
    socket.send = (data) => serve(socket, reply, close, data);
    queueMicrotask(() => {
      if (socket.readyState !== 0) return;
      socket.readyState = 1;
      socket.onopen?.();
    });
    return socket;
  };

  function serve(socket, reply, close, data): void {
    if (typeof data !== "string") {
      const { key } = socket.in;
      const frame = Buffer.from(data);
      const open = nodeCrypto.createDecipheriv(
        "aes-256-gcm",
        key,
        nonceOf(socket.in),
      );
      open.setAuthTag(frame.subarray(-16));
      const text = Buffer.concat([
        open.update(frame.subarray(0, -16)),
        open.final(),
      ]).toString();
      shell.received.push(JSON.parse(text));
      return;
    }
    const m = JSON.parse(data);
    if (shell.fault === "silent") return;
    if (m.type === "pair-ask")
      reply({ type: "pair-state", open: shell.pairingOpen });
    else if (m.type === "pair-start") {
      if (!shell.pairingOpen) return close();
      shell.pairingOpen = false;
      const key = nodeCrypto.createECDH("prime256v1");
      key.generateKeys();
      shell.attempt = { socket, reply, close, key, commit: m.commit };
      reply({ type: "pair-key", pub: b64(key.getPublicKey()) });
    } else if (m.type === "pair-reveal") {
      const a = shell.attempt;
      const [pub, nonce] = [raw(m.pub), raw(m.nonce)];
      if (b64(sha(Buffer.from("grout pair v1 commit"), pub, nonce)) !== a.commit)
        return close();
      const shared = sha(a.key.computeSecret(pub));
      const t = Buffer.concat([pub, a.key.getPublicKey(), nonce]);
      const n = mac(shared, "grout pair v1 code", t).readUInt32BE(0) % 1_000_000;
      shell.code = String(n).padStart(6, "0");
      a.id = b64(mac(shared, "grout pair v1 id", t).subarray(0, 16));
      a.secret = mac(shared, "grout pair v1 secret", t);
    } else if (m.type === "pair-wait") shell.waits++;
    else if (m.type === "pair-ok") {
      const a = shell.attempt;
      const expected = mac(a.secret, "grout pair v1 ok grout", raw(m.replaces));
      if (m.mac !== b64(expected)) return close();
      a.theirs = true;
      shell.replaces = m.replaces;
      keep();
    } else if (m.type === "auth-start") {
      const secret = shell.known.get(m.id);
      if (!secret) return reply({ type: "unpaired" });
      const nonce = nodeCrypto.randomBytes(32);
      const session = Buffer.concat([raw(m.id), raw(m.nonce), nonce]);
      const side = shell.fault === "proof" ? "grout" : "mosaicshell";
      socket.auth = { secret, session };
      reply({
        type: "auth-challenge",
        nonce: b64(nonce),
        proof: b64(mac(secret, `grout auth v1 ${side}`, session)),
      });
    } else if (m.type === "auth-proof") {
      const { secret, session } = socket.auth;
      if (m.proof !== b64(mac(secret, "grout auth v1 grout", session)))
        return close();
      const keyTo = (side) => ({
        key: mac(secret, `grout session v1 to ${side}`, session),
        count: 0,
      });
      socket.in = keyTo("mosaicshell");
      socket.out = keyTo("grout");
      shell.connection = { socket, close };
    }
  }

  function nonceOf(direction): Buffer {
    const nonce = Buffer.alloc(12);
    nonce.writeUInt32BE(direction.count++, 8);
    return nonce;
  }

  function keep(): void {
    const a = shell.attempt;
    if (!a?.ours || !a.theirs) return;
    shell.known.set(a.id, a.secret);
  }

  /** The person chooses Codes match in MosaicShell. */
  shell.confirm = () => {
    const a = shell.attempt;
    a.ours = true;
    const side = shell.fault === "ok" ? "grout" : "mosaicshell";
    a.reply({
      type: "pair-ok",
      mac: b64(mac(a.secret, `grout pair v1 ok ${side}`)),
    });
    keep();
  };
  shell.cancel = () => shell.attempt.close();

  /** Sends over the paired connection; `raw` sends the bytes as they are. */
  shell.tell = (message) => {
    const { socket } = shell.connection;
    const seal = nodeCrypto.createCipheriv(
      "aes-256-gcm",
      socket.out.key,
      nonceOf(socket.out),
    );
    const text = Buffer.concat([
      seal.update(JSON.stringify(message)),
      seal.final(),
      seal.getAuthTag(),
    ]);
    shell.deliver(text);
    return text;
  };
  shell.deliver = (bytes) =>
    shell.connection.socket.onmessage?.({ data: new Uint8Array(bytes).buffer });
  return shell;
}
