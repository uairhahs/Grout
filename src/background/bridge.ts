// Grout's link to MosaicShell: keeps a native messaging port open, reports what tabs play, and passes
// the Host's rating commands to the right tab. It is a factory over `chrome` and timers so it can be tested
// without a browser.

import type { Artwork, PlaybackState, Rating, WireSnapshot } from "../wire.ts";

type Browser = "chrome" | "edge";
type LinkState =
  "starting" | "waiting" | "connected" | "unavailable" | "refused";
type TimerHandle = number | ReturnType<typeof setTimeout>;
type BrowserNavigator = {
  userAgentData?: { brands?: { brand: string }[] };
  userAgent?: string;
};
type SnapshotInput = Partial<WireSnapshot>;
type Session = {
  tab: { id: number; windowId: number; audible: boolean };
  origin: string;
  snapshot: SnapshotInput;
};
type SessionMessage = {
  type: "session";
  tabId: number;
  windowId: number;
  origin: string;
  title: string;
  artist: string;
  album: string;
  artwork: Artwork[];
  playbackState: PlaybackState | undefined;
  audible: boolean;
  rating?: Rating;
  capabilities?: string[];
};
type HostMessage = { type?: unknown; tabId?: unknown; action?: unknown };
type ContentMessage = { kind?: unknown; snapshot?: SnapshotInput | null };
type BridgeOptions = {
  chrome: typeof chrome;
  version: string;
  browser: Browser;
  setTimeout: (fn: () => void, ms?: number) => TimerHandle;
  clearTimeout: (id: TimerHandle | undefined) => void;
  setInterval: (fn: () => void, ms: number) => TimerHandle;
  clearInterval: (id: TimerHandle | undefined) => void;
};

export const HOST_NAME = "com.mosaicshell.grout";
export const PROTOCOL_VERSION = 1;

const KEEPALIVE_ALARM = "grout-keepalive";
const PING_MS = 20_000;
const FIRST_RETRY_MS = 1000;
const MAX_RETRY_MS = 30_000;
const COMMANDS = new Set(["like", "dislike", "clear"]);

export function detectBrowser(nav: BrowserNavigator): Browser {
  const brands = nav.userAgentData?.brands ?? [];
  if (brands.some((b) => b.brand === "Microsoft Edge")) return "edge";
  return /\bEdg\//.test(nav.userAgent ?? "") ? "edge" : "chrome";
}

const isHttps = (origin: unknown): origin is string =>
  typeof origin === "string" && origin.startsWith("https://");
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";
const errorMessage = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message ?? "")
    : "";

/** How the link to MosaicShell is doing. The toolbar popup shows it, and the two that need the user to act get a badge. */
const NEEDS_ACTION = new Set<LinkState>(["unavailable", "refused"]);
const LINK_TITLES: Record<LinkState, string> = {
  starting: "Grout: starting",
  waiting: "Grout: waiting for MosaicShell",
  connected: "Grout: connected to MosaicShell",
  unavailable: "Grout: MosaicShell has not set Grout up",
  refused: "Grout: MosaicShell does not trust this copy of Grout",
};
/** The amber of MosaicShell's palette: attention, not alarm. */
const BADGE_COLOR = "#B48331";

/** What a browser's reason for closing the native port means. Anything else is the relay or MosaicShell simply not being there yet. */
export function linkFor(reason: string): LinkState {
  if (/not found/i.test(reason)) return "unavailable";
  if (/forbidden|not allowed/i.test(reason)) return "refused";
  return "waiting";
}

export function createBridge({
  chrome,
  version,
  browser,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
}: BridgeOptions) {
  /** tabId -> what that tab last said it plays. Held even while there is no connection. */
  const sessions = new Map<number, Session>();
  /** tabId -> the last report sent on the current port, so an unchanged report is not sent twice. */
  const lastSent = new Map<number, string>();
  let port: chrome.runtime.Port | null = null;
  let retryTimer: TimerHandle | undefined;
  let pingTimer: TimerHandle | undefined;
  let attempt = 0;
  let link: LinkState = "starting";

  function setLink(next: LinkState): void {
    if (next === link) return;
    link = next;

    const action = chrome.action;
    if (!action) return;
    const ignore = () => {}; // the button may not be ready yet; the next change tries again
    action
      .setBadgeText({ text: NEEDS_ACTION.has(link) ? "!" : "" })
      ?.catch?.(ignore);
    if (NEEDS_ACTION.has(link))
      action.setBadgeBackgroundColor({ color: BADGE_COLOR })?.catch?.(ignore);
    action.setTitle({ title: LINK_TITLES[link] })?.catch?.(ignore);
  }

  /** What the toolbar popup shows: the state of the link, our ID (the one MosaicShell must allow) and what each tab reports. */
  function status() {
    return {
      state: link,
      extensionId: chrome.runtime.id,
      sessions: [...sessions].map(([tabId, entry]) => ({
        tabId,
        origin: entry.origin,
        title: text(entry.snapshot.title),
        artist: text(entry.snapshot.artist),
        playbackState: entry.snapshot.playbackState,
      })),
    };
  }

  function post(message: unknown): boolean {
    const currentPort = port;
    if (!currentPort) return false;
    try {
      currentPort.postMessage(message);
      return true;
    } catch {
      return false;
    }
  }

  function buildSession(
    tabId: number,
    { tab, origin, snapshot }: Session,
  ): SessionMessage {
    const session: SessionMessage = {
      type: "session",
      tabId,
      windowId: tab.windowId,
      origin,
      title: text(snapshot.title),
      artist: text(snapshot.artist),
      album: text(snapshot.album),
      artwork: Array.isArray(snapshot.artwork) ? snapshot.artwork : [],
      playbackState: snapshot.playbackState,
      audible: tab.audible === true,
    };
    if (snapshot.rating) session.rating = snapshot.rating;
    if (
      Array.isArray(snapshot.capabilities) &&
      snapshot.capabilities.length > 0
    ) {
      session.capabilities = snapshot.capabilities;
    }
    return session;
  }

  function flush(tabId: number): void {
    const entry = sessions.get(tabId);
    if (!entry || !port) return;
    const message = buildSession(tabId, entry);
    const json = JSON.stringify(message);
    if (lastSent.get(tabId) === json) return;
    if (post(message)) lastSent.set(tabId, json);
  }

  function flushAll() {
    for (const tabId of sessions.keys()) flush(tabId);
  }

  function remove(tabId: number): void {
    if (!sessions.delete(tabId)) return;
    if (lastSent.delete(tabId) && port) post({ type: "removed", tabId });
  }

  function upsert(
    tab: chrome.tabs.Tab,
    origin: string,
    snapshot: SnapshotInput | null | undefined,
  ): void {
    const tabId = tab.id;
    if (typeof tabId !== "number") return;
    if (!snapshot || typeof snapshot !== "object") {
      remove(tabId);
      return;
    }
    sessions.set(tabId, {
      tab: { id: tabId, windowId: tab.windowId, audible: tab.audible === true },
      origin,
      snapshot,
    });
    flush(tabId);
  }

  function scheduleReconnect() {
    clearTimeout(retryTimer);
    const delay = Math.min(FIRST_RETRY_MS * 2 ** attempt, MAX_RETRY_MS);
    attempt += 1;
    retryTimer = setTimeout(connect, delay);
  }

  function onDisconnect(closed: chrome.runtime.Port): void {
    // Reading lastError marks it as handled, which the browser needs or it logs an unchecked runtime error. It also says
    // why the port closed, which is what tells "not set up" from "not running".
    const reason = chrome.runtime.lastError?.message ?? "";
    if (port !== closed) return;
    port = null;
    lastSent.clear();
    clearInterval(pingTimer);
    pingTimer = undefined;
    setLink(linkFor(reason));
    scheduleReconnect();
  }

  function sendCommand(message: HostMessage): void {
    if (
      typeof message.tabId !== "number" ||
      !Number.isInteger(message.tabId) ||
      !sessions.has(message.tabId) ||
      typeof message.action !== "string" ||
      !COMMANDS.has(message.action)
    )
      return;
    chrome.tabs
      .sendMessage(message.tabId, { kind: "command", action: message.action })
      .catch(() => {});
  }

  function onHostMessage(message: HostMessage | null | undefined): void {
    // Any answer means the Host is really there, so the next disconnect starts the retry gaps again.
    attempt = 0;
    setLink("connected");
    if (!message || typeof message !== "object") return;
    if (message.type === "resync") {
      lastSent.clear();
      flushAll();
    } else if (message.type === "command") {
      sendCommand(message);
    }
  }

  function connect() {
    if (port) return;
    let opened;
    try {
      opened = chrome.runtime.connectNative(HOST_NAME);
    } catch (error) {
      setLink(linkFor(errorMessage(error)));
      scheduleReconnect();
      return;
    }
    port = opened;
    // The port is open, but the browser only started the relay: nobody has answered until MosaicShell does.
    setLink("waiting");
    opened.onMessage.addListener(onHostMessage);
    opened.onDisconnect.addListener(() => onDisconnect(opened));
    post({
      type: "hello",
      protocol: PROTOCOL_VERSION,
      extensionVersion: version,
      browser,
    });
    pingTimer = setInterval(() => post({ type: "ping" }), PING_MS);
    flushAll();
  }

  function onContentMessage(
    message: ContentMessage | null | undefined,
    sender: chrome.runtime.MessageSender,
  ): void {
    if (message?.kind !== "media") return;
    const tab = sender.tab;
    const origin = sender.origin;
    if (!tab || typeof tab.id !== "number" || !isHttps(origin)) return;
    upsert(tab, origin, message.snapshot);
  }

  /**
   * Only this extension's own pages may ask for the status. A content script carries our id too, but it runs in a web
   * page, so its url is the website's; another extension has another id. (A tab has nothing to do with it: the popup
   * has none, and an extension page opened in a tab does.)
   */
  function isOwnPage(
    sender: chrome.runtime.MessageSender | undefined,
  ): boolean {
    return (
      sender?.id === chrome.runtime.id &&
      typeof sender.url === "string" &&
      sender.url.startsWith("chrome-extension://" + chrome.runtime.id + "/")
    );
  }

  /** The toolbar popup asks for the status; a page's content script sends media and gets no answer. */
  function onMessage(
    message: ContentMessage | null | undefined,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response?: unknown) => void,
  ): void {
    if (message?.kind === "status") {
      if (isOwnPage(sender)) sendResponse(status());
      return;
    }
    onContentMessage(message, sender);
  }

  function onTabUpdated(
    tabId: number,
    changeInfo: chrome.tabs.TabChangeInfo,
  ): void {
    // A tab that starts loading a new page has left its media. The new page may have no content script (a blank
    // tab, an http page), so nothing there could say so; if it does play media its script reports it again.
    if (changeInfo?.status === "loading") {
      remove(tabId);
      return;
    }

    const entry = sessions.get(tabId);
    if (!entry || typeof changeInfo?.audible !== "boolean") return;
    entry.tab.audible = changeInfo.audible;
    flush(tabId);
  }

  /** After the worker restarts it knows nothing; ask every tab what it is playing. */
  async function recover(): Promise<void> {
    let tabs: chrome.tabs.Tab[];
    try {
      tabs = await chrome.tabs.query({});
    } catch {
      return;
    }
    await Promise.all(
      tabs.map(async (tab) => {
        if (typeof tab.id !== "number") return;
        let reply:
          { snapshot?: SnapshotInput | null; origin?: unknown } | undefined;
        try {
          reply = await chrome.tabs.sendMessage(tab.id, { kind: "snapshot" });
        } catch {
          return; // No content script in that tab.
        }
        if (!reply?.snapshot) return;
        const origin = reply.origin;
        if (isHttps(origin)) upsert(tab, origin, reply.snapshot);
      }),
    );
  }

  async function start(): Promise<void> {
    // Listeners are registered before anything is awaited, as a service worker must.
    chrome.runtime.onMessage.addListener(onMessage);
    chrome.tabs.onRemoved.addListener(remove);
    chrome.tabs.onUpdated.addListener(onTabUpdated);
    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm.name === KEEPALIVE_ALARM) connect();
    });
    chrome.alarms.create(KEEPALIVE_ALARM, { periodInMinutes: 0.5 });
    connect();
    await recover();
  }

  return { start, status };
}
