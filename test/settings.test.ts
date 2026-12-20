import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SITES, isEnabled, parseDisabled, summary, withSite } from "../src/settings.ts";

describe("site switches", () => {
  it("has every site on until the user switches one off", () => {
    for (const { host } of SITES) assert.equal(isEnabled([], host), true);
    assert.equal(isEnabled(["open.spotify.com"], "open.spotify.com"), false);
    assert.equal(isEnabled(["open.spotify.com"], "soundcloud.com"), true);
  });

  it("trusts nothing it reads back: only known hosts, once each, and anything else is no setting", () => {
    assert.deepEqual(parseDisabled("www.youtube.com"), []);
    assert.deepEqual(parseDisabled(undefined), []);
    assert.deepEqual(
      parseDisabled(["www.youtube.com", "www.youtube.com", "evil.example", 5, null]),
      ["www.youtube.com"],
    );
  });

  it("switches a site off and on without touching the others", () => {
    const off = withSite([], "www.youtube.com", false);
    assert.deepEqual(off, ["www.youtube.com"]);
    assert.deepEqual(withSite(off, "open.spotify.com", false), ["www.youtube.com", "open.spotify.com"]);
    assert.deepEqual(withSite(off, "www.youtube.com", true), []);
    assert.deepEqual(withSite(off, "www.youtube.com", false), ["www.youtube.com"]);
    assert.deepEqual(withSite([], "evil.example", false), []);
  });

  it("says All until anything is switched off, then Custom", () => {
    assert.equal(summary([]), "All");
    assert.equal(summary(["soundcloud.com"]), "Custom");
    assert.equal(summary(["evil.example"]), "All", "an unknown name is no setting");
  });

  it("lists exactly the hosts the manifest runs on", () => {
    assert.deepEqual(
      SITES.map((site) => site.host).sort(),
      ["music.youtube.com", "open.spotify.com", "soundcloud.com", "www.youtube.com"],
    );
  });
});
