import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (...parts: string[]) =>
  fs.readFileSync(path.join(root, ...parts), "utf8");
const manifest = JSON.parse(read("extension", "manifest.json"));
const privacy = read("PRIVACY.md");

// PRIVACY.md is what a user is told, so it must stay true of what the extension does.
describe("the privacy policy", () => {
  it("mentions every permission the manifest asks for, so a new one cannot ship unexplained", () => {
    for (const permission of manifest.permissions) {
      assert.ok(
        privacy.includes(`\`${permission}\``),
        `PRIVACY.md does not mention ${permission}`,
      );
    }
  });

  it("names the sites the content scripts run on and describes the manifest host-access boundary", () => {
    for (const site of ["YouTube Music", "YouTube", "Spotify", "SoundCloud"])
      assert.ok(privacy.includes(site), `PRIVACY.md does not name ${site}`);
    assert.equal(manifest.host_permissions, undefined);
    assert.match(privacy, /only video pages \(`\/watch` and `\/shorts`\)/);
    assert.match(privacy, /no separate `host_permissions` entry/);
    assert.match(privacy, /host access under browser-store terminology/);
  });

  it("states the keepalive interval the code really uses", () => {
    const bridge = read("src", "background", "bridge.ts");
    const minutes = Number(/periodInMinutes:\s*([\d.]+)/.exec(bridge)?.[1]);
    assert.equal(minutes * 60, 30);
    assert.match(privacy, /every 30 seconds/);
  });

  const built = (file: string) =>
    fs.readFileSync(path.join(root, "dist", `${file}.js`), "utf8");

  it("says the only connection is to this computer, only while the built code opens no other", () => {
    assert.match(privacy, /Grout makes no requests to any server or website/);
    assert.match(privacy, /`127\.0\.0\.1`, an address that only ever means/);
    const code = built("background");
    assert.equal(code.match(/new WebSocket\(/g)?.length, 1);
    assert.deepEqual(code.match(/\bwss?:\/\/[^/]*/g), ["ws://127.0.0.1:${port}"]);
  });

  it("says the pairing is kept in the browser's database, only while nothing else is there", () => {
    assert.match(privacy, /the browser's database for Grout/);
    const code = built("background");
    assert.equal(code.match(/indexedDB\.open\(/g)?.length, 1);
    assert.equal(code.match(/createObjectStore\(/g)?.length, 1);
  });

  it("says the extension otherwise keeps only the site switches, on this computer, and makes no requests, only while the built code does just that", () => {
    for (const file of ["background", "content", "page", "popup"]) {
      // The worker's one connection and one database are checked above.
      const code =
        file === "background"
          ? built(file).replace(/\bWebSocket\b|\bindexedDB\b/g, "")
          : built(file);
      assert.doesNotMatch(
        code,
        /chrome\.storage\.(sync|session|managed)|localStorage|sessionStorage|indexedDB|document\.cookie|chrome\.cookies|chrome\.history|\bfetch\s*\(|XMLHttpRequest|WebSocket/,
        `${file}.js`,
      );
    }
  });
});
