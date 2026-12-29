# /// script
# requires-python = ">=3.10"
# dependencies = ["cryptography"]
# ///
"""Writes test/fixtures/pairing-v1.json, the test values for docs/pairing.md.

It follows the document on its own, sharing no code with Grout or MosaicShell, so a mistake in either shows as a
difference. The keys and nonces are fixed and are not secrets. MosaicShell's tests hold a copy of the output.

Run from the repository root:  uv run scripts/make-pairing-vectors.py
"""

import base64
import hashlib
import hmac
import json
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def fixed(label: str) -> bytes:
    return hashlib.sha256(b"grout test value: " + label.encode()).digest()


def mac(key: bytes, label: str, *parts: bytes) -> bytes:
    return hmac.new(key, label.encode() + b"".join(parts), hashlib.sha256).digest()


def private(scalar: bytes) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(scalar, "big"), ec.SECP256R1())


def public(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(Encoding.X962, PublicFormat.UncompressedPoint)


def pairing(name: str, replaces: bytes) -> dict:
    grout_scalar, shell_scalar = fixed(name + " grout key"), fixed(name + " mosaicshell key")
    grout, shell, nonce = private(grout_scalar), private(shell_scalar), fixed(name + " nonce")
    grout_pub, shell_pub = public(grout), public(shell)
    shared = hashlib.sha256(grout.exchange(ec.ECDH(), shell.public_key())).digest()
    t = grout_pub + shell_pub + nonce
    code = int.from_bytes(mac(shared, "grout pair v1 code", t)[:4], "big") % 1_000_000
    secret = mac(shared, "grout pair v1 secret", t)
    return {
        "groutPrivate": b64(grout_scalar),
        "mosaicshellPrivate": b64(shell_scalar),
        "groutPublic": b64(grout_pub),
        "mosaicshellPublic": b64(shell_pub),
        "nonce": b64(nonce),
        "replaces": b64(replaces),
        "commit": b64(hashlib.sha256(b"grout pair v1 commit" + grout_pub + nonce).digest()),
        "code": f"{code:06d}",
        "id": b64(mac(shared, "grout pair v1 id", t)[:16]),
        "secret": b64(secret),
        "groutOk": b64(mac(secret, "grout pair v1 ok grout", replaces)),
        "mosaicshellOk": b64(mac(secret, "grout pair v1 ok mosaicshell")),
    }


def session(paired: dict) -> dict:
    def raw(name: str) -> bytes:
        return base64.urlsafe_b64decode(paired[name] + "=" * (-len(paired[name]) % 4))

    secret, grout_nonce, shell_nonce = raw("secret"), fixed("session grout nonce"), fixed("session mosaicshell nonce")
    a = raw("id") + grout_nonce + shell_nonce

    def frames(key: bytes, messages: list[str]) -> list[dict]:
        return [
            {"text": m, "frame": b64(AESGCM(key).encrypt(i.to_bytes(12, "big"), m.encode(), None))}
            for i, m in enumerate(messages)
        ]

    to_shell = mac(secret, "grout session v1 to mosaicshell", a)
    to_grout = mac(secret, "grout session v1 to grout", a)
    hello = '{"type":"hello","protocol":1,"extensionVersion":"0.0.0","browser":"chrome"}'
    return {
        "groutNonce": b64(grout_nonce),
        "mosaicshellNonce": b64(shell_nonce),
        "mosaicshellProof": b64(mac(secret, "grout auth v1 mosaicshell", a)),
        "groutProof": b64(mac(secret, "grout auth v1 grout", a)),
        "keyToMosaicshell": b64(to_shell),
        "keyToGrout": b64(to_grout),
        "toMosaicshell": frames(to_shell, [hello, '{"type":"ping"}', '{"title":"Größe ♪"}']),
        "toGrout": frames(to_grout, ['{"type":"resync"}', '{"type":"forget"}']),
    }


# A scalar whose code starts with a zero, so dropping leading zeros is caught.
padded = next(n for n in (f"padded {i}" for i in range(1000)) if pairing(n, b"")["code"].startswith("0"))
first = pairing("first", b"")
off_curve = bytearray(base64.urlsafe_b64decode(first["mosaicshellPublic"] + "="))
off_curve[-1] ^= 1

out = Path(__file__).resolve().parent.parent / "test" / "fixtures" / "pairing-v1.json"
out.write_text(
    json.dumps(
        {
            "version": 1,
            "ports": [27316, 31954, 38461, 47616, 23719],
            "pairings": [first, pairing(padded, fixed("replaced id")[:16])],
            "offCurvePublic": b64(bytes(off_curve)),
            "session": session(first),
        },
        indent=2,
        ensure_ascii=False,
    )
    + "\n",
    encoding="utf-8",
)
print(out)
