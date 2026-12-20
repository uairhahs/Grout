// The toolbar popup: asks the service worker how the link to MosaicShell is doing and shows it. It keeps asking while
// it is open, so a MosaicShell that starts a moment later turns the popup green without reopening it.
import { SITES, isEnabled, loadDisabled, onDisabledChange, resetSites, setSiteEnabled, summary } from "../settings.ts";
import { describeStatus } from "./view.ts";

const REFRESH_MS = 1000;

/** Text only, never markup: what a page calls its track is the page's to choose. */
function setText(id: string, text: string) {
  const element = document.getElementById(id);
  if (element) element.textContent = text;
}

async function refresh() {
  let status: unknown;
  try {
    status = await chrome.runtime.sendMessage({ kind: "status" });
  } catch {
    status = undefined; // the worker is not up yet
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const view = describeStatus(status, tab?.id);

  document.body.dataset.tone = view.tone;
  setText("heading", view.heading);
  setText("body", view.body);
  setText("extension-id", view.extensionId ?? chrome.runtime.id);

  const track = document.getElementById("track");
  if (track) track.hidden = view.track === undefined;
  if (view.track) {
    setText("track-title", view.track.title || "Untitled");
    setText("track-artist", view.track.artist);
    setText("track-state", view.track.playing ? "Playing" : "Paused");
  }
}

void refresh();
setInterval(refresh, REFRESH_MS);

/** One switch per supported site. Built with text and properties only, so nothing here is markup. */
function renderSites(disabled: string[]) {
  const list = document.getElementById("sites");
  if (!list) return;
  const items = SITES.map(({ host, label }) => {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = isEnabled(disabled, host);
    input.addEventListener("change", () => void setSiteEnabled(host, input.checked));
    const text = document.createElement("span");
    text.textContent = label;
    const row = document.createElement("label");
    row.append(input, text);
    const item = document.createElement("li");
    item.append(row);
    return item;
  });
  items.forEach((item, index) => item.style.setProperty("--i", String(index)));
  list.replaceChildren(...items);

  const label = document.getElementById("sites-summary");
  if (label) label.textContent = summary(disabled);
  const section = document.getElementById("sites-section");
  if (section) section.dataset.custom = String(summary(disabled) === "Custom");
  // The leading segment's action is "all sites again", so it has nothing to do while everything is already on (it stays lit, and does nothing).
  document.getElementById("sites-reset")?.setAttribute("aria-disabled", String(summary(disabled) === "All"));
}

/** The trailing segment opens and closes the list of switches. It starts closed each time the popup opens. */
function setOpen(open: boolean) {
  const section = document.getElementById("sites-section");
  const toggle = document.getElementById("sites-toggle");
  const panel = document.getElementById("sites-panel");
  if (!section || !toggle || !panel) return;
  section.dataset.open = String(open);
  toggle.setAttribute("aria-expanded", String(open));
  panel.inert = !open; // closed switches are not reachable with the keyboard
}

document.getElementById("sites-reset")?.addEventListener("click", () => void resetSites());

document.getElementById("sites-toggle")?.addEventListener("click", () => {
  setOpen(document.getElementById("sites-toggle")?.getAttribute("aria-expanded") !== "true");
});

void loadDisabled().then(renderSites);
onDisabledChange(renderSites);
