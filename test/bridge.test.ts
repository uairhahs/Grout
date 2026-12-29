import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createBridge, detectBrowser } from "../src/background/bridge.ts";
import { createPairing } from "../src/pairing/pairing.ts";
import { makeShell, settle } from "./helpers/fake-shell.ts";
import { makeTimers } from "./helpers/fake-timers.ts";

const HOST = "com.mosaicshell.grout";

/** The `chrome` the service worker sees, with everything it can be told recorded for the test. */
function makeEnv({
  tabs = [],
  connectThrows = false,
  shell = makeShell({ running: false }),
  store = { load: async () => [], save: async () => {} },
  replies = {},
}: any = {}): any {
  const timers = makeTimers();
  const env: any = {
    timers,
    ports: [],
    connectCalls: [],
    tabMessages: [],
    alarms: [],
    listeners: { message: [], removed: [], updated: [], alarm: [] },
    shell,
    lastError: undefined,
    lastErrorReads: 0,
    badge: [],
    title: undefined,
  };

  const event = (list) => ({ addListener: (fn) => list.push(fn) });

  env.chrome = {
    action: {
      setBadgeText: async (details) => env.badge.push(details.text),
      setBadgeBackgroundColor: async () => {},
      setTitle: async (details) => {
        env.title = details.title;
      },
    },
    runtime: {
      id: "grout-extension-id",
      get lastError() {
        env.lastErrorReads++;
        return env.lastError;
      },
      connectNative(name) {
        env.connectCalls.push(name);
        if (connectThrows)
          throw new Error("Specified native messaging host not found.");
        const onMessageListeners = [];
        const onDisconnectListeners = [];
        const port = {
          sent: [],
          postMessage: (m) => port.sent.push(m),
          onMessage: event(onMessageListeners),
          onDisconnect: event(onDisconnectListeners),
          emit: (m) => onMessageListeners.forEach((l) => l(m)),
          disconnect: () => onDisconnectListeners.forEach((l) => l(port)),
        };
        env.ports.push(port);
        return port;
      },
      onMessage: event(env.listeners.message),
    },
    tabs: {
      onRemoved: event(env.listeners.removed),
      onUpdated: event(env.listeners.updated),
      query: async () => tabs,
      sendMessage: async (tabId, message) => {
        env.tabMessages.push({ tabId, message });
        if (message.kind === "snapshot") {
          if (!(tabId in replies))
            throw new Error(
              "Could not establish connection. Receiving end does not exist.",
            );
          return replies[tabId];
        }
        return undefined;
      },
    },
    alarms: {
      create: (name, info) => env.alarms.push({ name, info }),
      onAlarm: event(env.listeners.alarm),
    },
  };

  env.bridge = createBridge({
    chrome: env.chrome,
    version: "0.1.0",
    browser: "edge",
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    pairing: (events) =>
      createPairing({
        ...events,
        store,
        now: () => Date.UTC(2026, 11, 29) + timers.now,
        openSocket: shell.open,
        setTimeout: timers.setTimeout,
        clearTimeout: timers.clearTimeout,
      }),
  });

  env.port = () => env.ports.at(-1);
  /** What the toolbar popup gets when it asks the worker: a message from an extension page, which has no tab. */
  env.status = (
    sender = {
      id: "grout-extension-id",
      url: "chrome-extension://grout-extension-id/popup.html",
    },
  ) => {
    let answer;
    env.listeners.message.forEach((listener) =>
      listener({ kind: "status" }, sender, (reply) => (answer = reply)),
    );
    return answer;
  };
  /** What the popup's buttons send. */
  env.press = (kind) => {
    let answer;
    const url = "chrome-extension://grout-extension-id/popup.html";
    env.listeners.message.forEach((l) =>
      l({ kind }, { id: "grout-extension-id", url }, (r) => (answer = r)),
    );
    return answer;
  };
  env.fromTab = (
    message,
    tab = { id: 7, windowId: 3, audible: true },
    origin = "https://music.youtube.com",
  ) =>
    env.listeners.message.forEach((l) => l(message, { tab, origin }, () => {}));
  env.sessions = (port = env.port()) =>
    port.sent.filter((m) => m.type === "session");
  return env;
}

const snapshot = (over: Record<string, unknown> = {}) => ({
  title: "Humid",
  artist: "Moody Good",
  album: "",
  artwork: [
    { src: "https://i.ytimg.com/vi/x/sddefault.jpg", sizes: "320x180" },
  ],
  playbackState: "playing",
  ...over,
});

const media = (s: unknown) => ({ kind: "media", snapshot: s });

async function started(options: any = {}): Promise<any> {
  const env = makeEnv(options);
  await env.bridge.start();
  return env;
}

describe("connecting", () => {
  it("opens the native host and says hello with the protocol, its version and the browser", async () => {
    const env = await started();

    assert.deepEqual(env.connectCalls, [HOST]);
    assert.deepEqual(env.port().sent, [
      {
        type: "hello",
        protocol: 1,
        extensionVersion: "0.1.0",
        browser: "edge",
      },
    ]);
  });

  it("asks the browser to wake the worker regularly, so a sleeping worker reconnects", async () => {
    const env = await started();

    assert.deepEqual(env.alarms, [
      { name: "grout-keepalive", info: { periodInMinutes: 0.5 } },
    ]);
  });

  it("keeps trying, with growing gaps, when the host is not installed", async () => {
    const env = await started({ connectThrows: true });
    assert.equal(env.connectCalls.length, 1);

    await env.timers.advance(1000);
    assert.equal(env.connectCalls.length, 2);
    await env.timers.advance(2000);
    assert.equal(env.connectCalls.length, 3);
    await env.timers.advance(4000);
    assert.equal(env.connectCalls.length, 4);
  });

  it("caps the gap between attempts", async () => {
    const env = await started({ connectThrows: true });
    await env.timers.advance(10 * 60_000);
    const calls = env.connectCalls.length;

    await env.timers.advance(60_000);

    assert.ok(
      env.connectCalls.length - calls >= 2 &&
        env.connectCalls.length - calls <= 3,
      "about one attempt every 30 s",
    );
  });

  it("reconnects after the port closes, and says hello again", async () => {
    const env = await started();
    env.port().disconnect();
    assert.equal(env.ports.length, 1);

    await env.timers.advance(1000);

    assert.equal(env.ports.length, 2);
    assert.equal(env.port().sent[0].type, "hello");
  });

  it("reads the disconnect reason so the browser does not log an unchecked error", async () => {
    const env = await started();
    env.lastError = { message: "Native host has exited." };

    env.port().disconnect();

    assert.ok(env.lastErrorReads > 0);
  });

  it("starts the backoff again once the host has answered", async () => {
    const env = await started();
    env.port().disconnect();
    await env.timers.advance(1000);
    env.port().disconnect();
    await env.timers.advance(2000);
    env.port().emit({ type: "resync" });
    env.port().disconnect();

    await env.timers.advance(1000);

    assert.equal(env.ports.length, 4, "the gap is back to one second");
  });

  it("pings while connected and stops when the port closes", async () => {
    const env = await started();
    await env.timers.advance(20_000);
    assert.equal(env.port().sent.filter((m) => m.type === "ping").length, 1);

    const port = env.port();
    port.disconnect();
    await env.timers.advance(20_000);
    assert.equal(port.sent.filter((m) => m.type === "ping").length, 1);
  });

  it("reconnects on the keepalive alarm when it has no port", async () => {
    const env = await started({ connectThrows: true });
    const calls = env.connectCalls.length;

    env.listeners.alarm.forEach((l) => l({ name: "grout-keepalive" }));

    assert.equal(env.connectCalls.length, calls + 1);
  });

  it("does not open a second port when the alarm fires while connected", async () => {
    const env = await started();

    env.listeners.alarm.forEach((l) => l({ name: "grout-keepalive" }));

    assert.equal(env.ports.length, 1);
  });
});

describe("reporting what tabs play", () => {
  it("reports a tab's media with where it is and whether it is audible", async () => {
    const env = await started();

    env.fromTab(
      media(snapshot({ rating: "liked", capabilities: ["rating", "dislike"] })),
    );

    assert.deepEqual(env.sessions(), [
      {
        type: "session",
        tabId: 7,
        windowId: 3,
        origin: "https://music.youtube.com",
        title: "Humid",
        artist: "Moody Good",
        album: "",
        artwork: [
          { src: "https://i.ytimg.com/vi/x/sddefault.jpg", sizes: "320x180" },
        ],
        playbackState: "playing",
        audible: true,
        rating: "liked",
        capabilities: ["rating", "dislike"],
      },
    ]);
  });

  it("leaves rating and capabilities out for a site that has none", async () => {
    const env = await started();

    env.fromTab(media(snapshot()));

    const [session] = env.sessions();
    assert.equal("rating" in session, false);
    assert.equal("capabilities" in session, false);
  });

  it("does not repeat a report that has not changed", async () => {
    const env = await started();

    env.fromTab(media(snapshot()));
    env.fromTab(media(snapshot()));

    assert.equal(env.sessions().length, 1);
  });

  it("sends a report again when the track changes", async () => {
    const env = await started();

    env.fromTab(media(snapshot()));
    env.fromTab(media(snapshot({ title: "Next" })));

    assert.deepEqual(
      env.sessions().map((s) => s.title),
      ["Humid", "Next"],
    );
  });

  it("says nothing to the host for a tab that never had media", async () => {
    const env = await started();

    env.fromTab(media(null));

    assert.deepEqual(
      env.port().sent.map((m) => m.type),
      ["hello"],
    );
  });

  it("says the tab is gone when its page stops publishing media", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.fromTab(media(null));

    assert.deepEqual(env.port().sent.at(-1), { type: "removed", tabId: 7 });
  });

  it("says the tab is gone when it is closed", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.listeners.removed.forEach((l) => l(7));

    assert.deepEqual(env.port().sent.at(-1), { type: "removed", tabId: 7 });
  });

  it("says nothing when a tab without media is closed", async () => {
    const env = await started();

    env.listeners.removed.forEach((l) => l(99));

    assert.deepEqual(
      env.port().sent.map((m) => m.type),
      ["hello"],
    );
  });

  it("reports when the tab becomes audible or silent", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.listeners.updated.forEach((l) => l(7, { audible: false }, {}));

    assert.deepEqual(
      env.sessions().map((s) => s.audible),
      [true, false],
    );
  });

  it("ignores tab updates that change nothing it reports", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.listeners.updated.forEach((l) => l(7, { title: "Another title" }, {}));
    env.listeners.updated.forEach((l) => l(7, { status: "complete" }, {}));
    env.listeners.updated.forEach((l) => l(42, { audible: true }, {}));

    assert.deepEqual(
      env.port().sent.map((m) => m.type),
      ["hello", "session"],
    );
  });

  it("drops a tab's session when the tab starts loading another page, which may have no content script to say so", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.listeners.updated.forEach((l) => l(7, { status: "loading" }, {}));

    assert.deepEqual(env.port().sent.at(-1), { type: "removed", tabId: 7 });
  });

  it("reports the tab again when the page it loaded has media", async () => {
    const env = await started();
    env.fromTab(media(snapshot({ title: "First" })));
    env.listeners.updated.forEach((l) => l(7, { status: "loading" }, {}));

    env.fromTab(media(snapshot({ title: "Second" })));

    assert.deepEqual(
      env.sessions().map((s) => s.title),
      ["First", "Second"],
    );
  });

  it("does nothing when a tab that never had media starts loading", async () => {
    const env = await started();

    env.listeners.updated.forEach((l) => l(7, { status: "loading" }, {}));

    assert.deepEqual(
      env.port().sent.map((m) => m.type),
      ["hello"],
    );
  });

  it("keeps two tabs apart", async () => {
    const env = await started();

    env.fromTab(media(snapshot({ title: "A" })), {
      id: 1,
      windowId: 1,
      audible: true,
    });
    env.fromTab(media(snapshot({ title: "B" })), {
      id: 2,
      windowId: 1,
      audible: false,
    });
    env.listeners.removed.forEach((l) => l(1));

    assert.deepEqual(
      env.sessions().map((s) => `${s.tabId}:${s.title}`),
      ["1:A", "2:B"],
    );
    assert.deepEqual(env.port().sent.at(-1), { type: "removed", tabId: 1 });
  });

  it("ignores a message that did not come from a web page tab", async () => {
    const env = await started();

    env.listeners.message.forEach((l) => l(media(snapshot()), {}, () => {}));
    env.fromTab(
      media(snapshot()),
      { id: 7, windowId: 3, audible: true },
      "http://insecure.example",
    );
    env.fromTab(
      media(snapshot()),
      { id: 7, windowId: 3, audible: true },
      "chrome-extension://abc",
    );
    env.fromTab({ kind: "other" });
    env.fromTab(undefined);

    assert.equal(env.sessions().length, 0);
  });

  it("holds what tabs report while there is no connection and sends it once connected", async () => {
    const env = await started({ connectThrows: true });
    env.fromTab(media(snapshot()));
    assert.equal(env.ports.length, 0);

    env.chrome.runtime.connectNative = (name) => {
      env.connectCalls.push(name);
      const port = {
        sent: [],
        postMessage: (m) => port.sent.push(m),
        onMessage: { addListener() {} },
        onDisconnect: { addListener() {} },
      };
      env.ports.push(port);
      return port;
    };
    await env.timers.advance(1000);

    assert.deepEqual(
      env.port().sent.map((m) => m.type),
      ["hello", "session"],
    );
  });
});

describe("the host", () => {
  it("asks for everything again after a resync", async () => {
    const env = await started();
    env.fromTab(media(snapshot()), { id: 1, windowId: 1, audible: true });
    env.fromTab(media(snapshot({ title: "B" })), {
      id: 2,
      windowId: 1,
      audible: true,
    });
    const before = env.sessions().length;

    env.port().emit({ type: "resync" });

    assert.equal(env.sessions().length, before + 2);
  });

  it("sends a like, dislike or clear to the tab it is for", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    for (const action of ["like", "dislike", "clear"]) {
      env.port().emit({ type: "command", tabId: 7, action });
    }

    assert.deepEqual(
      env.tabMessages.filter((m) => m.message.kind === "command"),
      ["like", "dislike", "clear"].map((action) => ({
        tabId: 7,
        message: { kind: "command", action },
      })),
    );
  });

  it("ignores commands it should not obey", async () => {
    const env = await started();
    env.fromTab(media(snapshot()));

    env.port().emit({ type: "command", tabId: 7, action: "delete-everything" });
    env.port().emit({ type: "command", tabId: 8, action: "like" });
    env.port().emit({ type: "command", tabId: "7", action: "like" });
    env.port().emit({ type: "command", action: "like" });
    env.port().emit({ type: "unknown" });
    env.port().emit(null);
    env.port().emit("like");

    assert.deepEqual(
      env.tabMessages.filter((m) => m.message.kind === "command"),
      [],
    );
  });
});

describe("catching up after the worker restarts", () => {
  it("asks each tab what it is playing and reports the ones that answer", async () => {
    const env = await started({
      tabs: [
        { id: 4, windowId: 1, audible: true },
        { id: 5, windowId: 1, audible: false },
        { id: 6, windowId: 2, audible: false },
      ],
      replies: {
        4: {
          origin: "https://music.youtube.com",
          snapshot: snapshot({ title: "Already playing" }),
        },
        6: { origin: "https://www.youtube.com", snapshot: null },
      },
    });

    assert.deepEqual(
      env.sessions().map((s) => `${s.tabId}:${s.title}:${s.audible}`),
      ["4:Already playing:true"],
    );
  });

  it("survives a tab that cannot be asked", async () => {
    const env = await started({
      tabs: [{ id: 1, windowId: 1, audible: false }],
      replies: {},
    });

    assert.deepEqual(env.sessions(), []);
  });

  it("does not report an answer from a page that is not https", async () => {
    const env = await started({
      tabs: [{ id: 1, windowId: 1, audible: true }],
      replies: {
        1: { origin: "http://insecure.example", snapshot: snapshot() },
      },
    });

    assert.deepEqual(env.sessions(), []);
  });
});

describe("browser detection", () => {
  it("recognises Edge from its brand list", () => {
    assert.equal(
      detectBrowser({
        userAgentData: {
          brands: [{ brand: "Chromium" }, { brand: "Microsoft Edge" }],
        },
        userAgent: "",
      }),
      "edge",
    );
  });

  it("recognises Edge from the user agent when there is no brand list", () => {
    assert.equal(
      detectBrowser({
        userAgent: "Mozilla/5.0 Chrome/153.0 Safari/537.36 Edg/153.0",
      }),
      "edge",
    );
  });

  it("calls everything else Chrome", () => {
    assert.equal(
      detectBrowser({
        userAgentData: { brands: [{ brand: "Google Chrome" }] },
        userAgent: "Chrome/153",
      }),
      "chrome",
    );
    assert.equal(detectBrowser({ userAgent: "" }), "chrome");
  });
});

describe("connection status, for the toolbar popup", () => {
  const NOT_FOUND = "Specified native messaging host not found.";
  const FORBIDDEN =
    "Access to the specified native messaging host is forbidden.";

  it("starts as starting, before the worker has tried to connect", () => {
    const env = makeEnv();

    assert.equal(env.bridge.status().state, "starting");
  });

  it("is waiting once the port is open but MosaicShell has not answered", async () => {
    const env = makeEnv();
    await env.bridge.start();

    assert.equal(env.bridge.status().state, "waiting");
  });

  it("is connected once MosaicShell answers, and not before", async () => {
    const env = makeEnv();
    await env.bridge.start();

    env.port().emit({ type: "resync" });

    assert.equal(env.status().state, "connected");
  });

  it("is unavailable when the browser says the host is not registered, whether it throws or disconnects", async () => {
    const thrown = makeEnv({ connectThrows: true });
    await thrown.bridge.start();
    assert.equal(thrown.status().state, "unavailable");

    const closed = makeEnv();
    await closed.bridge.start();
    closed.lastError = { message: NOT_FOUND };
    closed.port().disconnect();
    assert.equal(closed.status().state, "unavailable");
  });

  it("is refused when the browser says this extension may not talk to the host", async () => {
    const env = makeEnv();
    await env.bridge.start();
    env.lastError = { message: FORBIDDEN };

    env.port().disconnect();

    assert.equal(env.status().state, "refused");
  });

  it("is waiting again when the relay exits, and connected when it comes back and answers", async () => {
    const env = makeEnv();
    await env.bridge.start();
    env.port().emit({ type: "resync" });
    env.lastError = { message: "Native host has exited." };

    env.port().disconnect();
    assert.equal(env.status().state, "waiting");

    await env.timers.advance(2000);
    env.port().emit({ type: "resync" });
    assert.equal(env.status().state, "connected");
  });

  it("puts a badge on the toolbar button when the user has to act, and clears it once connected", async () => {
    const env = makeEnv();
    await env.bridge.start();
    env.lastError = { message: NOT_FOUND };
    env.port().disconnect();
    assert.equal(
      env.badge.at(-1),
      "!",
      "the host is not set up: the user has to act",
    );

    env.lastError = undefined;
    await env.timers.advance(2000);
    env.port().emit({ type: "resync" });

    assert.equal(
      env.badge.at(-1),
      "",
      "MosaicShell answered, so there is nothing left to do",
    );
  });

  it("does not badge a MosaicShell that is simply not running", async () => {
    const env = makeEnv();
    await env.bridge.start();

    assert.ok(!env.badge.includes("!"), "waiting is not an error");
    env.port().emit({ type: "resync" });
    assert.equal(env.badge.at(-1) ?? "", "");
  });

  it("badges a refused extension, since nothing will work until it is fixed", async () => {
    const env = makeEnv();
    await env.bridge.start();
    env.lastError = { message: FORBIDDEN };

    env.port().disconnect();

    assert.equal(env.badge.at(-1), "!");
  });

  it("tells the popup what each tab is reporting, and drops it when the tab goes", async () => {
    const env = makeEnv();
    await env.bridge.start();
    env.fromTab({
      kind: "media",
      snapshot: {
        title: "Humid",
        artist: "Moody Good",
        album: "",
        artwork: [],
        playbackState: "playing",
      },
    });

    const [tab] = env.status().sessions;
    assert.deepEqual(tab, {
      tabId: 7,
      origin: "https://music.youtube.com",
      title: "Humid",
      artist: "Moody Good",
      playbackState: "playing",
    });

    env.listeners.removed.forEach((l) => l(7));
    assert.deepEqual(env.status().sessions, []);
  });

  it("carries the extension id, which is what MosaicShell has to allow", () => {
    assert.equal(makeEnv().bridge.status().extensionId, "grout-extension-id");
  });

  it("answers the extension's own pages, whether the popup or a page opened in a tab", async () => {
    const env = makeEnv();
    await env.bridge.start();

    const popup = {
      id: "grout-extension-id",
      url: "chrome-extension://grout-extension-id/popup.html",
    };
    const inATab = { ...popup, tab: { id: 3 } };
    assert.equal(env.status(popup).state, "waiting");
    assert.equal(env.status(inATab).state, "waiting");
  });

  it("does not answer a web page's script, which carries the extension's id but the website's address, or another extension", async () => {
    const env = makeEnv();
    await env.bridge.start();

    assert.equal(
      env.status({
        id: "grout-extension-id",
        tab: { id: 3 },
        url: "https://music.youtube.com/watch?v=x",
      }),
      undefined,
    );
    assert.equal(
      env.status({
        id: "some-other-extension",
        url: "chrome-extension://some-other-extension/popup.html",
      }),
      undefined,
    );
    assert.equal(
      env.status({
        id: "grout-extension-id",
        url: "chrome-extension://some-other-extension/popup.html",
      }),
      undefined,
      "the id and the address must agree",
    );
    assert.equal(
      env.status({ id: "grout-extension-id" }),
      undefined,
      "no address at all",
    );
    assert.equal(env.status({}), undefined);
  });
});

describe("pairing with a MosaicShell that native messaging cannot reach", () => {
  /** The browser's store, kept between two workers. */
  const makeStore = () => {
    let kept = [];
    return {
      load: async () => kept,
      save: async (next) => {
        kept = next;
      },
      get kept() {
        return kept;
      },
    };
  };

  async function storeCopy(options: any = {}): Promise<any> {
    const shell = options.shell ?? makeShell();
    const store = options.store ?? makeStore();
    const env = await started({
      connectThrows: true,
      ...options,
      shell,
      store,
    });
    await settle();
    env.store = store;
    return env;
  }

  /** Pairs from the popup, both people agreeing, and waits for the connection. */
  async function pairUp(env): Promise<void> {
    env.shell.pairingOpen = true;
    env.press("pair");
    await settle();
    assert.equal(env.bridge.status().pairing.step, "compare");
    env.press("pair-confirm");
    env.shell.confirm();
    await settle();
    assert.equal(env.bridge.status().state, "connected");
  }

  it("opens no connection by itself while it was never paired", async () => {
    const env = await storeCopy();
    await env.timers.advance(120_000);
    assert.deepEqual(env.shell.opened, []);
  });

  it("finds MosaicShell when the popup opens, and sees when it is ready to pair", async () => {
    const env = await storeCopy();
    assert.equal(env.status().state, "unavailable");
    await settle();
    assert.equal(env.bridge.status().state, "unpaired");
    assert.equal(env.bridge.status().pairing.open, false);

    env.shell.pairingOpen = true;
    await env.timers.advance(2000);
    env.status();
    await settle();
    assert.equal(env.bridge.status().pairing.open, true);
    assert.equal(env.shell.pairingOpen, true, "looking uses up nothing");
  });

  it("does not look for MosaicShell at every question of an open popup", async () => {
    const env = await storeCopy();
    for (let i = 0; i < 5; i++) env.status();
    await settle();
    env.status();
    assert.equal(env.shell.opened.length, 5, "one try on each port");
  });

  it("shows the same code as MosaicShell, and keeps the pairing only once both agreed", async () => {
    const env = await storeCopy();
    env.shell.pairingOpen = true;
    env.press("pair");
    await settle();
    const { pairing } = env.bridge.status();
    assert.equal(pairing.step, "compare");
    assert.match(pairing.code, /^\d{6}$/);
    assert.equal(pairing.code, env.shell.code);
    assert.equal(env.badge.at(-1), "!", "the popup may be closed by now");

    env.shell.confirm();
    await settle();
    assert.deepEqual(env.store.kept, [], "MosaicShell's word is not enough");
    assert.equal(env.bridge.status().pairing.step, "compare");

    env.press("pair-confirm");
    await settle();
    assert.equal(env.store.kept.length, 1);
    assert.equal(env.store.kept[0].secret.extractable, false);
    assert.equal(env.bridge.status().state, "connected");
    assert.equal(env.badge.at(-1), "");
  });

  it("waits for MosaicShell when the person agrees here first", async () => {
    const env = await storeCopy();
    env.shell.pairingOpen = true;
    env.press("pair");
    await settle();
    assert.equal(env.press("pair-confirm").pairing.step, "confirmed");
    await settle();
    assert.deepEqual(env.store.kept, []);

    env.shell.confirm();
    await settle();
    assert.equal(env.bridge.status().state, "connected");
  });

  it("keeps the worker awake while the codes are compared, and gives up after five minutes", async () => {
    const env = await storeCopy();
    env.shell.pairingOpen = true;
    env.press("pair");
    await settle();
    await env.timers.advance(60_000);
    assert.equal(env.shell.waits, 3);
    assert.equal(env.bridge.status().pairing.step, "compare");

    await env.timers.advance(240_000);
    await settle();
    assert.equal(env.bridge.status().pairing.step, "stopped");
    assert.deepEqual(env.store.kept, []);
  });

  it("keeps nothing when either side cancels, even after the other agreed", async () => {
    const stops = [
      (env) => env.press("pair-cancel"),
      (env) => env.shell.cancel(),
      (env) => {
        env.press("pair-confirm");
        env.shell.cancel();
      },
      (env) => {
        env.shell.confirm();
        env.shell.cancel();
      },
    ];
    for (const stop of stops) {
      const env = await storeCopy();
      env.shell.pairingOpen = true;
      env.press("pair");
      await settle();
      stop(env);
      await settle();
      env.press("pair-confirm");
      await settle();
      assert.equal(env.bridge.status().pairing.step, "stopped", String(stop));
      assert.deepEqual(env.store.kept, [], String(stop));
    }
  });

  it("does not accept an agreement that MosaicShell's key did not make", async () => {
    const env = await storeCopy();
    env.shell.pairingOpen = true;
    env.shell.fault = "ok";
    env.press("pair");
    await settle();
    env.press("pair-confirm");
    env.shell.confirm();
    await settle();
    assert.equal(env.bridge.status().pairing.step, "stopped");
    assert.deepEqual(env.store.kept, []);
  });

  it("starts nothing when MosaicShell is not ready to pair", async () => {
    const env = await storeCopy();
    env.press("pair");
    await settle();
    assert.equal(env.bridge.status().state, "unpaired");
    assert.equal(env.bridge.status().pairing.step, undefined);
  });

  it("carries the same messages as native messaging: reports out, commands and resyncs in", async () => {
    const env = await storeCopy();
    env.fromTab(media(snapshot()));
    await pairUp(env);
    const { received } = env.shell;
    assert.deepEqual(
      received.map((m) => m.type),
      ["hello", "session"],
    );
    assert.equal(received[1].title, "Humid");

    env.shell.tell({ type: "resync" });
    env.shell.tell({ type: "command", tabId: 7, action: "like" });
    await settle();
    assert.equal(received.filter((m) => m.type === "session").length, 2);
    assert.deepEqual(env.tabMessages.at(-1), {
      tabId: 7,
      message: { kind: "command", action: "like" },
    });
    assert.equal(env.bridge.status().pairedAt, env.store.kept[0].pairedAt);
  });

  it("closes on a repeated or changed message, and does not act on it", async () => {
    const env = await storeCopy();
    env.fromTab(media(snapshot()));
    await pairUp(env);
    const frame = env.shell.tell({ type: "command", tabId: 7, action: "like" });
    await settle();
    const before = env.tabMessages.length;
    env.shell.deliver(frame);
    await settle();
    assert.equal(env.tabMessages.length, before);
    assert.equal(env.bridge.status().state, "waiting");
  });

  it("connects again by itself: after MosaicShell restarts, and after the browser does", async () => {
    const env = await storeCopy();
    await pairUp(env);
    env.shell.running = false;
    env.shell.connection.close();
    await settle();
    assert.equal(env.bridge.status().state, "waiting");
    assert.notEqual(env.badge.at(-1), "!", "nothing for the person to do");

    env.shell.running = true;
    await env.timers.advance(2000);
    await settle();
    assert.equal(env.bridge.status().state, "connected");

    const { shell, store } = env;
    const next = await storeCopy({ shell, store });
    assert.equal(next.bridge.status().state, "connected");
  });

  it("tries the local connection too when an old registration opens and closes without an answer", async () => {
    const env = await storeCopy();
    await pairUp(env);
    const { shell, store } = env;
    const next = await storeCopy({ shell, store, connectThrows: false });
    assert.equal(next.bridge.status().state, "waiting");
    next.lastError = { message: "Native host has exited." };
    next.port().disconnect();
    await settle();
    assert.equal(next.bridge.status().state, "connected");
  });

  it("does not believe a MosaicShell that cannot prove itself, and tells it nothing", async () => {
    const env = await storeCopy();
    await pairUp(env);
    const { shell, store } = env;
    shell.received.length = 0;
    for (const fault of ["proof", "silent"]) {
      shell.fault = fault;
      const next = await storeCopy({ shell, store });
      await next.timers.advance(2000);
      await settle();
      assert.equal(next.bridge.status().state, "waiting", fault);
    }
    assert.deepEqual(shell.received, []);
    assert.equal(store.kept.length, 1);
  });

  it("asks to pair again when MosaicShell lost the pairing, and replaces the old one once the new one works", async () => {
    const env = await storeCopy();
    await pairUp(env);
    const [old] = env.store.kept;
    env.shell.known.clear();
    env.shell.connection.close();
    await settle();
    await env.timers.advance(2000);
    await settle();
    assert.equal(env.bridge.status().state, "lost");
    assert.equal(env.badge.at(-1), "!");
    assert.deepEqual(env.store.kept, [old], "it may have been another program");

    await pairUp(env);
    assert.equal(env.shell.replaces, Buffer.from(old.id).toString("base64url"));
    assert.equal(env.store.kept.length, 1);
    assert.notDeepEqual(env.store.kept[0].id, old.id);
  });

  it("forgets the pairing on both sides, whichever side does it", async () => {
    const here = await storeCopy();
    await pairUp(here);
    here.press("forget");
    await settle();
    assert.equal(here.shell.received.at(-1).type, "forget");
    assert.deepEqual(here.store.kept, []);
    assert.equal(here.bridge.status().state, "unpaired");

    const there = await storeCopy();
    await pairUp(there);
    there.shell.tell({ type: "forget" });
    await settle();
    assert.deepEqual(there.store.kept, []);
    assert.equal(there.bridge.status().state, "unpaired");
    assert.equal(there.shell.connection, undefined);
  });

  it("takes orders only from its own popup, not from a web page's script", async () => {
    const env = await storeCopy();
    await pairUp(env);
    for (const kind of ["forget", "pair", "pair-confirm", "toString"])
      env.listeners.message.forEach((l) =>
        l(
          { kind },
          {
            id: "grout-extension-id",
            tab: { id: 7 },
            url: "https://music.youtube.com/watch?v=x",
          },
          () => assert.fail("no answer either"),
        ),
      );
    await settle();
    assert.equal(env.store.kept.length, 1);
    assert.equal(env.bridge.status().state, "connected");
  });
});
