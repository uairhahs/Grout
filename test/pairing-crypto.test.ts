import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import * as pairing from "../src/pairing/crypto.ts";

// Made by scripts/make-pairing-vectors.py; MosaicShell checks its own code against a copy of the same file.
const vectors = JSON.parse(
  fs.readFileSync(new URL("fixtures/pairing-v1.json", import.meta.url), "utf8"),
);
const raw = (text: string) => pairing.fromBase64Url(text)!;
const b64 = pairing.toBase64Url;
const none = new Uint8Array();

async function keysOf(scalar: string, publicKey: string): Promise<any> {
  const point = raw(publicKey);
  const jwk = {
    kty: "EC",
    crv: "P-256",
    x: b64(point.slice(1, 33)),
    y: b64(point.slice(33)),
  };
  const curve = { name: "ECDH", namedCurve: "P-256" };
  return {
    privateKey: await crypto.subtle.importKey(
      "jwk",
      { ...jwk, d: scalar },
      curve,
      false,
      ["deriveBits"],
    ),
    publicKey: await crypto.subtle.importKey("jwk", jwk, curve, true, []),
  };
}

const agreed = async (v: any) =>
  (await pairing.agree(
    await keysOf(v.groutPrivate, v.groutPublic),
    raw(v.mosaicshellPublic),
    raw(v.nonce),
  ))!;

describe("pairing cryptography, against the shared test values", () => {
  for (const v of vectors.pairings) {
    it(`agrees on the code, the id and both confirmations (code ${v.code})`, async () => {
      assert.equal(
        b64(await pairing.commitment(raw(v.groutPublic), raw(v.nonce))),
        v.commit,
      );
      const { code, id, secret } = await agreed(v);
      assert.equal(code, v.code);
      assert.equal(b64(id), v.id);
      assert.equal(
        b64(await pairing.groutOk(secret, raw(v.replaces))),
        v.groutOk,
      );
      assert.equal(
        await pairing.isMosaicshellOk(secret, raw(v.mosaicshellOk)),
        true,
      );
      assert.equal(
        await pairing.isMosaicshellOk(secret, raw(v.groutOk)),
        false,
        "Grout's own confirmation sent back to it is not MosaicShell's",
      );
    });
  }

  it("keeps the secret where no code can read it", async () => {
    const { secret } = await agreed(vectors.pairings[0]);
    assert.equal(secret.extractable, false);
    await assert.rejects(crypto.subtle.exportKey("raw", secret));
  });

  it("refuses a key that is not on the curve", async () => {
    const v = vectors.pairings[0];
    const own = await keysOf(v.groutPrivate, v.groutPublic);
    for (const bad of [
      raw(vectors.offCurvePublic),
      raw(v.mosaicshellPublic).slice(0, 64),
      none,
    ])
      assert.equal(await pairing.agree(own, bad, raw(v.nonce)), null);
  });

  it("proves itself, checks MosaicShell's proof and reads and writes the same frames", async () => {
    const s = vectors.session;
    const { id, secret } = await agreed(vectors.pairings[0]);
    const session = pairing.sessionOf(
      id,
      raw(s.groutNonce),
      raw(s.mosaicshellNonce),
    );
    assert.equal(b64(await pairing.groutProof(secret, session)), s.groutProof);
    assert.equal(
      await pairing.isMosaicshellProof(
        secret,
        session,
        raw(s.mosaicshellProof),
      ),
      true,
    );
    assert.equal(
      await pairing.isMosaicshellProof(secret, session, raw(s.groutProof)),
      false,
    );

    const out = await pairing.FrameCipher.to("mosaicshell", secret, session);
    const frames = await Promise.all(
      s.toMosaicshell.map((f: any) => out.seal(f.text)),
    );
    assert.deepEqual(
      frames.map(b64),
      s.toMosaicshell.map((f: any) => f.frame),
    );
    const back = await pairing.FrameCipher.to("grout", secret, session);
    for (const f of s.toGrout)
      assert.equal(await back.open(raw(f.frame)), f.text);
  });

  it("does not open a changed, repeated or out of order frame", async () => {
    const s = vectors.session;
    const { id, secret } = await agreed(vectors.pairings[0]);
    const session = pairing.sessionOf(
      id,
      raw(s.groutNonce),
      raw(s.mosaicshellNonce),
    );
    const open = () => pairing.FrameCipher.to("grout", secret, session);
    const [first, second] = s.toGrout.map((f: any) => raw(f.frame));

    const changed = first.slice();
    changed[0] ^= 1;
    assert.equal(await (await open()).open(changed), null);
    assert.equal(await (await open()).open(second), null);
    const repeated = await open();
    assert.equal(await repeated.open(first), s.toGrout[0].text);
    assert.equal(await repeated.open(first), null);
  });
});
