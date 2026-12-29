# Pairing and the local connection, version 1

How Grout talks to a MosaicShell that cannot register a native messaging host (its Microsoft Store copy). Every other
copy of MosaicShell uses native messaging, which needs no pairing. `test/fixtures/pairing-v1.json` holds test values for
everything below; Grout and MosaicShell each check their own code against the same file. A published version never
changes: a change in any label, message or port is version 2.

## Connection

- MosaicShell listens on `127.0.0.1` only, on the first free port of **27316, 31954, 38461, 47616, 23719**.
- Grout opens `ws://127.0.0.1:<port>/grout/v1` with subprotocol `grout.v1` on all five at once and allows 2 seconds for
  the first answer. It does so only when native messaging closed without an answer from MosaicShell, and only when it is
  paired or while its popup is open. A Grout that was never paired opens no connection by itself.
- MosaicShell answers 403 unless `Origin` is exactly an allowed `chrome-extension://<id>` and `Host` is
  `127.0.0.1:<port>`. This keeps web pages and other extensions out; a program can forge both, which is what pairing is for.
- Before a connection has proved itself, messages are JSON text of at most 4096 bytes, each step has 5 seconds, and at
  most 4 such connections are open. A message that is out of order, malformed or too long closes the connection.
- Bytes are base64url without padding. `||` joins bytes. `MAC(k, ...)` is HMAC-SHA-256. Labels are ASCII.

## Pairing

The person opens pairing in MosaicShell. It stays open for 5 minutes and takes one attempt. Grout asks first with
`{"type":"pair-ask","v":1}`, and MosaicShell answers `{"type":"pair-state","open":true}` or `false`. Asking uses up
nothing. When several MosaicShells answer (two people signed in), Grout uses the first open one in port order. It then
pairs on the same connection. A `pair-start` while pairing is closed closes the connection.

| Step | From        | Message                                                       |
| ---- | ----------- | ------------------------------------------------------------- |
| 1    | Grout       | `{"type":"pair-start","v":1,"commit"}`                        |
| 2    | MosaicShell | `{"type":"pair-key","pub"}`                                   |
| 3    | Grout       | `{"type":"pair-reveal","pub","nonce"}`                        |
| 4    | both        | show the code; the person chooses Codes match in **each** app |
| 5    | Grout       | `{"type":"pair-ok","replaces","mac"}`                         |
| 5    | MosaicShell | `{"type":"pair-ok","mac"}`                                    |

Each side makes a new P-256 key for every attempt. Public keys are uncompressed points (65 bytes, `04 || X || Y`); a
point that is not on the curve ends the attempt. The nonce is 32 random bytes.

```text
commit = SHA-256("grout pair v1 commit" || grout_pub || nonce)
shared = SHA-256(ECDH x coordinate)
t      = grout_pub || mosaicshell_pub || nonce
code   = first 4 bytes of MAC(shared, "grout pair v1 code" || t), big-endian, mod 1000000, as 6 digits
id     = first 16 bytes of MAC(shared, "grout pair v1 id" || t)
secret = MAC(shared, "grout pair v1 secret" || t)
ok     = Grout:       MAC(secret, "grout pair v1 ok grout" || replaces)
         MosaicShell: MAC(secret, "grout pair v1 ok mosaicshell")
```

- MosaicShell checks `commit` before it shows a code. Grout is bound to its key before it sees MosaicShell's, so nobody in
  between can search for keys that make the two codes match.
- A side sends its `pair-ok` only when the person confirms there, and keeps the pairing only when it has both sent its own
  and checked the other's. The other side's word is never enough.
- `replaces` is the 16-byte id of the pairing Grout had, or empty. Both sides keep the old pairing until the new one first
  connects, then delete it.
- While the code is shown Grout sends `{"type":"pair-wait"}` every 20 seconds. The popup closes as soon as the person
  clicks on MosaicShell, and this keeps the browser from stopping Grout's worker meanwhile. It means nothing else.
- Cancel, a failed check, a closed connection or the time limit ends the attempt. Nothing is kept.

MosaicShell stores `secret` encrypted for the person's account. Grout stores it as a browser key that cannot be exported.
Neither sends or logs it.

## Connecting once paired

| Step | From        | Message                                                                                       |
| ---- | ----------- | --------------------------------------------------------------------------------------------- |
| 1    | Grout       | `{"type":"auth-start","v":1,"id","nonce"}`                                                    |
| 2    | MosaicShell | `{"type":"auth-challenge","nonce","proof"}`, or `{"type":"unpaired"}` when it has no such id  |
| 3    | Grout       | `{"type":"auth-proof","proof"}`                                                               |

```text
a                 = id || grout_nonce || mosaicshell_nonce          (nonces are 32 random bytes)
MosaicShell proof = MAC(secret, "grout auth v1 mosaicshell" || a)
Grout proof       = MAC(secret, "grout auth v1 grout" || a)
key to MosaicShell = MAC(secret, "grout session v1 to mosaicshell" || a)
key to Grout       = MAC(secret, "grout session v1 to grout" || a)
```

A wrong proof closes the connection. Grout then tries the next port: the answer may have come from another program, or
from another person's MosaicShell. `unpaired` is not proof of anything either, so Grout keeps its secret, tries the other
ports, and asks to pair again only when none of them proves itself. It keeps trying meanwhile, so if the answer came from
another person's MosaicShell, starting one's own is enough.

After step 3 every message is a binary frame: AES-256-GCM ciphertext followed by its 16-byte tag, with no extra data. The
12-byte nonce is not sent: it is 4 zero bytes and an 8-byte big-endian counter, from 0, one counter for each direction. A
frame that does not open closes the connection. Plaintext is at most 65536 bytes.

Inside are the same messages native messaging carries, starting with Grout's `hello`, plus

`{"type":"forget"}`, from either side: this pairing was removed here. The other side deletes it too, and the connection
closes.

## What this does not stop

A program already running as the same person can read what that person can, including MosaicShell's stored secret. The
session keys come from the stored secret alone, so someone who recorded a connection and later stole the secret could read
the recording.
