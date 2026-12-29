import { createPairing } from "../pairing/pairing.ts";
import { browserStore } from "../pairing/store.ts";
import { createBridge, detectBrowser } from "./bridge.ts";

const setTimeout = globalThis.setTimeout.bind(globalThis);
const clearTimeout = globalThis.clearTimeout.bind(globalThis);

createBridge({
  chrome,
  version: chrome.runtime.getManifest().version,
  browser: detectBrowser(navigator),
  setTimeout,
  clearTimeout,
  setInterval: globalThis.setInterval.bind(globalThis),
  clearInterval: globalThis.clearInterval.bind(globalThis),
  pairing: (events) =>
    createPairing({
      ...events,
      store: browserStore,
      now: Date.now,
      openSocket: (url, protocol) => new WebSocket(url, protocol),
      setTimeout,
      clearTimeout,
    }),
}).start();
