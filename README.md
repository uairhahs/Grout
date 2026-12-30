# Grout

> _Your desktop, composed._

<p align="center">
  <img src="assets/branding/compact-256.png" alt="Grout" width="120" height="120" />
</p>

A browser extension that tells [MosaicShell](https://github.com/uairhahs/MosaicShell) what your browser is
playing: title, artist, cover, and the heart and thumbs-down on YouTube Music. Grout fills the gaps that the system's
own media session leaves.

It works with MosaicShell on Windows and Linux, in Edge and Chrome 116 or later, and on Linux also in Chromium, Brave and
Vivaldi. It runs only on YouTube Music, YouTube, Spotify and SoundCloud, and it talks only to MosaicShell on your computer.

## Why an extension

Windows' media session carries title, artist and cover, but no like state. Reading the buttons through Windows
accessibility works only while the browser window is on screen: a browser stops updating a window it cannot see,
so the state freezes when the window is covered or minimised. Grout reads the page itself, so it works whatever
the window is doing, and in a background tab.

It also keeps working when another extension replaces the page's Media Session (KDE's Plasma Integration does),
because it reads the page's Media Session in the page's own world, where the page's copy is what the page set.

## How it works

```text
page (its own world)  ->  content script  ->  service worker  ->  native messaging
   -> MosaicShell.BrowserRelay  ->  named pipe (this user only)  ->  MosaicShell
```

MosaicShell's Microsoft Store copy cannot register a native messaging host. With that copy, the service worker connects
to MosaicShell on `127.0.0.1` instead, once the two are paired. [docs/pairing.md](docs/pairing.md) describes the pairing
and the encrypted connection.

- `src/page/` runs in the page's own world. It reads the page's Media Session and media elements, and on YouTube
  Music the like and dislike buttons, and answers the content script over window messages. Only the four supported
  sites are ever read.
- `src/content/` runs in the extension's isolated world. It polls the page about once a second and sends the
  service worker a message only when something changed. It passes like and dislike requests back to the page.
- `src/background/` keeps the connection to MosaicShell open, reports each tab, and passes requests to the right tab.
  The wire format is `BrowserProtocol` in MosaicShell (`host/MosaicShell.Core/Services/BrowserBridge/`).

## Pairing

Only MosaicShell's Microsoft Store copy needs this.

1. In MosaicShell, open Settings, Browser media and choose **Pair Grout**.
2. Open Grout's popup and choose **Pair with MosaicShell**.
3. Both show a six-digit code. If they match, choose **Codes match** in both.

**Forget**, in either one, removes the pairing in both. If one side loses it, Grout's popup says **Pair again** and the
same three steps make a new one.

## Like and dislike

The state is read from the two buttons in YouTube Music's player bar and a request presses at most one of them,
so from any state one press reaches the wanted state. If the page does not say what the state is, nothing is
pressed and the buttons are not offered for that moment: a button that is already on would turn off.

Other sites report what is playing and nothing more, until their buttons have been measured.

## The toolbar popup

Click Grout's icon to see whether it is working. The dot says how the link to MosaicShell is doing:

- **Green, connected.** MosaicShell answered. If the tab you are on is playing, the popup shows what Grout is reporting
  for it.
- **Blue, waiting.** MosaicShell is not running, or the two are being paired. Start MosaicShell; Grout connects by itself
  and keeps trying.
- **Orange, needs you.** The icon also carries a `!` badge until it is fixed. One of these:
  - MosaicShell is not paired with Grout: see [Pairing](#pairing).
  - MosaicShell has not registered Grout's connection yet: start MosaicShell once.
  - MosaicShell does not trust this copy, because its extension ID is not one it allows: install Grout from the Chrome Web
    Store, or update MosaicShell. The popup shows the extension ID for this case.

The popup adds no permission and shows only what Grout already sends to MosaicShell on your own computer.

## Privacy

The full policy is [PRIVACY.md](PRIVACY.md). In short:

- Nothing is sent for a tab that plays nothing.
- Nothing leaves your computer: Grout talks only to MosaicShell, over native messaging or an encrypted connection to
  `127.0.0.1`.
- Permissions are `nativeMessaging`, `alarms` (a keepalive so the worker reconnects) and `storage` (which sites you
  switched off). There are no host permissions, so the extension cannot read pages or tab addresses itself; its scripts
  run only on the four sites.

## Install

1. Start MosaicShell once. It registers the native messaging host with your browsers, for the current user, and needs no
   administrator rights. The Microsoft Store copy cannot, and is paired in step 4 instead.
2. Install Grout from its [Chrome Web Store listing](https://chromewebstore.google.com/detail/grout/pcjkacalabdgejinbmfdejicfhlonnpf).
   Chrome installs it directly. Edge installs it from the same page once you allow extensions from other stores, and
   it keeps the same ID.
3. Reload any tab that was already playing; a content script only runs in pages loaded after it.
4. With MosaicShell from the Microsoft Store, pair the two once: see [Pairing](#pairing).

To install a build from source instead, run `npm install` and `npm run build`, open `edge://extensions` (or
`chrome://extensions`), turn on Developer mode, choose Load unpacked, and pick the `dist` folder.

The manifest carries the store listing's public key, so a build loaded unpacked has the same ID as the store copy,
`pcjkacalabdgejinbmfdejicfhlonnpf`, which is the ID MosaicShell's native host manifest allows. An unpacked copy built
before the store listing existed has the older ID `aaffcapodpfecchmelidkkhgiaamijpe`, which MosaicShell still allows.
A copy with any other ID is refused.

## Develop

```text
npm install
npm test          # builds, then runs the tests (Node 22 or later; CI runs Node 24)
npm run typecheck
```

Build and test scripts are TypeScript and run through `tsx`. Production code and scripts are typechecked strictly; tests use
`tsconfig.test.json` because their browser fakes are intentionally partial. The Pillow icon generator remains Python.

The tests run the page adapters, the content script's mapping and the service worker's logic against fakes of the
site and of `chrome`. There is no browser in the loop; MosaicShell's repository has an end-to-end script that drives a
real browser, the real relay and a stand-in for the Host.

### Branches

Use `dev` as the integration branch and `main` as the release branch. Work should move through pull requests in this
order:

```text
feature/<name> -> dev -> main
```

Start a feature from the latest `dev`, open its pull request against `dev`, and open a second pull request from `dev`
to `main` when a release is ready. The `CI` workflow tests both branches and all pull requests targeting them. Both
branches are protected: changes arrive by pull request, with the `test` job passing.

## Release

Every push to `main` runs `.github/workflows/release.yml`, the same way MosaicShell's release workflow does. It
typechecks and tests the extension, builds it, and publishes a GitHub release with:

- `Grout-<version>.zip`, the package to load unpacked;
- `Grout-<version>-store.zip`, the same package without the manifest `key`, to upload to a browser store;
- `Grout.zip`, the first zip under a name that never changes;
- `SHA256SUMS.txt`.

There is no `.crx`. Edge and Chrome install a `.crx` only if their own store has signed it, so one signed with Grout's
own key is refused with `Package is invalid: 'CRX_REQUIRED_PROOF_MISSING'` however valid it is, and only enterprise
policy could deploy one, which is not what Grout is for. To install Grout by hand use the zip and Load unpacked; the
browser then shows a developer-mode notice when it starts. The
[Chrome Web Store listing](https://chromewebstore.google.com/detail/grout/pcjkacalabdgejinbmfdejicfhlonnpf) is the
one-click route, and its ID is in MosaicShell's `AllowedExtensionIds`. A listing in any other store gets its own ID,
which must be added there before that copy is trusted.

**Versions** follow MosaicShell's date-build scheme, `yyyy.M.d-b{run_number}` (UTC date, no zero padding), which is
also the release tag. A browser's manifest `version` accepts only dot-separated integers, so the packaged manifest
gets `version` `yyyy.M.d.{run_number}` for the browser to compare and `version_name` `yyyy.M.d-b{run_number}` for
people to read. The source manifest is never edited. See `scripts/version.ts`.

**The extension ID** is fixed by the public `key` in `extension/manifest.json`, which is the Chrome Web Store listing's
public key. MosaicShell's native host allows that ID, so the key must never change. The key is public and safe to keep
in the repository, and nothing needs a private key: releases are plain zips and the stores sign their own packages.
`scripts/extension-id.ts` derives the ID from the manifest, the tests check it, and the release notes state it.

**Uploading to a store.** The Chrome Web Store and Edge Add-ons refuse a manifest with a `key` ("key field is not
allowed in manifest") and a `description` over 132 characters. Upload the `-store.zip` (or run `npm run package:store`
and zip the `store` folder). `scripts/store-package.ts` makes it and fails the build if the name or description is over
what a store accepts, and a test keeps the source manifest inside those limits.

A store picks the listing's extension ID itself. The Chrome Web Store listing is already done: its public key is the
manifest's `key`, its ID is pinned in `test/manifest.test.ts`, and MosaicShell allows it. For another store, such as
Edge Add-ons, which assigns a different ID from Chrome's, after the first upload:

1. Open the item's **Package** tab in the developer dashboard and choose **View public key**. Do not replace the
   manifest's `key` with it: the manifest holds one key, and a second store's ID is added on the MosaicShell side only.
2. Add that store's ID to `AllowedExtensionIds` in MosaicShell's `NativeHostRegistration`.

Each upload needs a higher `version` than the last; the date-build `version` from a release always is.

**Trying it without publishing.** Run the workflow by hand from the Actions tab and untick `publish`. It builds and
packages the extension and keeps the zip as a workflow artifact only.

## Branding

Grout uses MosaicShell's mark and tagline unchanged; the popup has its own colours. See
[docs/branding.md](docs/branding.md).

## License

Copyright (c) 2026 S Uddin. Grout is free software under the GNU General Public License, version 3 or (at your
option) any later version; see [LICENSE](LICENSE). Anyone who distributes Grout, or a modified version of it, must
pass on the same freedoms and make the source available under the same license. The package carries its own copy of
the license, and the source is this repository. The bottom of [LICENSE](LICENSE) also preserves, unchanged, the
copyright and permission notice of MIT-licensed work that this project may incorporate or be derived from in part.

See [AI_CONTRIBUTIONS.md](AI_CONTRIBUTIONS.md) for how AI assistance is handled in contributions.
