// The one thing Grout remembers: which of the supported sites the user has switched off. It is kept in the browser's
// own extension storage on this computer (never `sync`), read by the content script and written by the popup.

export const SITES: readonly { host: string; label: string }[] = [
  { host: "music.youtube.com", label: "YouTube Music" },
  { host: "www.youtube.com", label: "YouTube" },
  { host: "open.spotify.com", label: "Spotify" },
  { host: "soundcloud.com", label: "SoundCloud" },
];

const KEY = "disabledSites";

/** Stored data is untrusted input: keep only strings that name a supported site, once each. */
export function parseDisabled(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const known = new Set(SITES.map((site) => site.host));
  return [...new Set(value.filter((host): host is string => typeof host === "string" && known.has(host)))];
}

export function isEnabled(disabled: readonly string[], host: string): boolean {
  return !disabled.includes(host);
}

/** What the split button beside "Report from" says: everything is on, or the user has picked. */
export function summary(disabled: readonly string[]): "All" | "Custom" {
  return parseDisabled(disabled).length === 0 ? "All" : "Custom";
}

export function withSite(disabled: readonly string[], host: string, enabled: boolean): string[] {
  const rest = disabled.filter((entry) => entry !== host);
  return parseDisabled(enabled ? rest : [...rest, host]);
}

export async function loadDisabled(): Promise<string[]> {
  try {
    return parseDisabled((await chrome.storage.local.get(KEY))[KEY]);
  } catch {
    return []; // storage unavailable: report as before rather than go silent
  }
}

export async function setSiteEnabled(host: string, enabled: boolean): Promise<void> {
  await chrome.storage.local.set({ [KEY]: withSite(await loadDisabled(), host, enabled) });
}

/** Calls back with the new list whenever it changes, from any part of the extension. */
export function onDisabledChange(listener: (disabled: string[]) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && KEY in changes) listener(parseDisabled(changes[KEY].newValue));
  });
}

/** Back to every site on. */
export async function resetSites(): Promise<void> {
  await chrome.storage.local.set({ [KEY]: [] });
}
