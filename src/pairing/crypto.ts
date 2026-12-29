// The cryptography of docs/pairing.md, on the browser's own Web Crypto. No messages and no storage here.
// The secret only ever exists as a key that cannot be exported, so it can be kept but never read.

export type Side = "grout" | "mosaicshell";
export type Bytes = Uint8Array;
export type Agreement = { code: string; id: Bytes; secret: CryptoKey };

export const NONCE_BYTES = 32;
const PUBLIC_BYTES = 65;
const ID_BYTES = 16;
const P256 = { name: "ECDH", namedCurve: "P-256" } as const;
const HMAC = { name: "HMAC", hash: "SHA-256" } as const;

const ascii = (label: string): Bytes => new TextEncoder().encode(label);

function join(...parts: Bytes[]): Bytes {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

export function toBase64Url(bytes: Bytes): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

/** Null when the text is not base64url. */
export function fromBase64Url(text: unknown): Bytes | null {
  if (typeof text !== "string" || !/^[\w-]*$/.test(text)) return null;
  try {
    const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(binary, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const randomNonce = (): Bytes =>
  crypto.getRandomValues(new Uint8Array(NONCE_BYTES));

const macKey = (bytes: Bytes): Promise<CryptoKey> =>
  crypto.subtle.importKey("raw", bytes, HMAC, false, ["sign", "verify"]);

async function mac(
  key: CryptoKey,
  label: string,
  ...parts: Bytes[]
): Promise<Bytes> {
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, join(ascii(label), ...parts)),
  );
}

export const newKeys = (): Promise<CryptoKeyPair> =>
  crypto.subtle.generateKey(P256, false, ["deriveBits"]);

export async function publicBytes(keys: CryptoKeyPair): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey));
}

export async function commitment(
  groutPublic: Bytes,
  nonce: Bytes,
): Promise<Bytes> {
  const data = join(ascii("grout pair v1 commit"), groutPublic, nonce);
  return new Uint8Array(await crypto.subtle.digest("SHA-256", data));
}

/** Grout's half of the key exchange. Null when MosaicShell's key is not a point on the curve. */
export async function agree(
  own: CryptoKeyPair,
  mosaicshellPublic: Bytes,
  nonce: Bytes,
): Promise<Agreement | null> {
  if (mosaicshellPublic.length !== PUBLIC_BYTES || mosaicshellPublic[0] !== 4)
    return null;
  let peer: CryptoKey;
  try {
    peer = await crypto.subtle.importKey(
      "raw",
      mosaicshellPublic,
      P256,
      false,
      [],
    );
  } catch {
    return null;
  }
  const x = await crypto.subtle.deriveBits(
    { name: "ECDH", public: peer },
    own.privateKey,
    256,
  );
  const shared = await macKey(
    new Uint8Array(await crypto.subtle.digest("SHA-256", x)),
  );
  const t = join(await publicBytes(own), mosaicshellPublic, nonce);
  const code = await mac(shared, "grout pair v1 code", t);
  return {
    code: String(new DataView(code.buffer).getUint32(0) % 1_000_000).padStart(
      6,
      "0",
    ),
    id: (await mac(shared, "grout pair v1 id", t)).slice(0, ID_BYTES),
    secret: await macKey(await mac(shared, "grout pair v1 secret", t)),
  };
}

/** What a side sends once the person has confirmed there. Only Grout's names the pairing it replaces. */
const okData = (side: Side, replaces: Bytes): Bytes =>
  side === "grout"
    ? join(ascii("grout pair v1 ok grout"), replaces)
    : ascii("grout pair v1 ok mosaicshell");

const authData = (side: Side, session: Bytes): Bytes =>
  join(ascii(`grout auth v1 ${side}`), session);

async function prove(secret: CryptoKey, data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.sign("HMAC", secret, data));
}

export const groutOk = (secret: CryptoKey, replaces: Bytes): Promise<Bytes> =>
  prove(secret, okData("grout", replaces));

export const isMosaicshellOk = (
  secret: CryptoKey,
  proof: Bytes,
): Promise<boolean> =>
  crypto.subtle.verify(
    "HMAC",
    secret,
    proof,
    okData("mosaicshell", new Uint8Array()),
  );

/** What both sides' proofs and session keys are bound to. */
export const sessionOf = (
  id: Bytes,
  groutNonce: Bytes,
  mosaicshellNonce: Bytes,
): Bytes => join(id, groutNonce, mosaicshellNonce);

export const groutProof = (
  secret: CryptoKey,
  session: Bytes,
): Promise<Bytes> => prove(secret, authData("grout", session));

export const isMosaicshellProof = (
  secret: CryptoKey,
  session: Bytes,
  proof: Bytes,
): Promise<boolean> =>
  crypto.subtle.verify(
    "HMAC",
    secret,
    proof,
    authData("mosaicshell", session),
  );

/** One direction of a connection. Frames must be opened in the order they were sealed; anything else fails. */
export class FrameCipher {
  #count = 0;
  readonly #key: CryptoKey;

  private constructor(key: CryptoKey) {
    this.#key = key;
  }

  static async to(
    side: Side,
    secret: CryptoKey,
    session: Bytes,
  ): Promise<FrameCipher> {
    const bytes = await mac(secret, `grout session v1 to ${side}`, session);
    return new FrameCipher(
      await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, [
        "encrypt",
        "decrypt",
      ]),
    );
  }

  /** Counted before anything is awaited, so frames sealed at once still get different nonces. */
  #next() {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setBigUint64(4, BigInt(this.#count++));
    return { name: "AES-GCM", iv };
  }

  async seal(text: string): Promise<Bytes> {
    const plain = new TextEncoder().encode(text);
    return new Uint8Array(
      await crypto.subtle.encrypt(this.#next(), this.#key, plain),
    );
  }

  /** Null when the frame was not sealed with this key, was changed, or is out of order. */
  async open(frame: Bytes): Promise<string | null> {
    try {
      const plain = await crypto.subtle.decrypt(this.#next(), this.#key, frame);
      return new TextDecoder("utf-8", { fatal: true }).decode(plain);
    } catch {
      return null;
    }
  }
}
