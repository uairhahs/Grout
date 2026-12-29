// What the toolbar popup says. A pure function of the worker's status and the current tab, so it is tested without a
// browser; popup.ts only puts the result on the page.

export type Tone = "good" | "wait" | "attention";

export type View = {
  tone: Tone;
  heading: string;
  body: string;
  /** The pairing code to compare with MosaicShell's. */
  code?: string;
  /** What the person can press, the main one first. */
  actions?: Action[];
  /** When the pairing in use was made. */
  pairedAt?: number;
  /** What the current tab is reporting to MosaicShell. Only shown while connected. */
  track?: { title: string; artist: string; playing: boolean };
  /** The ID MosaicShell has to allow, for support and for a copy it does not trust. */
  extensionId?: string;
};

export type Action = {
  /** The message the worker gets. */
  kind: "pair" | "pair-confirm" | "pair-cancel";
  label: string;
  main: boolean;
  disabled?: boolean;
};

type Link =
  | "starting"
  | "waiting"
  | "connected"
  | "unavailable"
  | "refused"
  | "unpaired"
  | "lost";
const LINKS = new Set<string>([
  "starting",
  "waiting",
  "connected",
  "unavailable",
  "refused",
  "unpaired",
  "lost",
]);

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const SUPPORTED = "Grout reads YouTube Music, YouTube, Spotify and SoundCloud.";

const CANCEL: Action = { kind: "pair-cancel", label: "Cancel", main: false };
const OPEN_PAIRING =
  "In MosaicShell, open Settings, Browser media and choose Pair Grout.";

/** Pairing, which goes before whatever the link is doing. Undefined when there is nothing to pair. */
function describePairing(
  state: Link,
  pairing: Record<string, unknown>,
): Omit<View, "extensionId"> | undefined {
  const code =
    typeof pairing.code === "string" && /^\d{6}$/.test(pairing.code)
      ? `${pairing.code.slice(0, 3)} ${pairing.code.slice(3)}`
      : undefined;
  if (pairing.step === "compare" && code)
    return {
      tone: "wait",
      heading: "Do the codes match?",
      body: "MosaicShell must show this same code. If it shows another code, or none, choose Cancel.",
      code,
      actions: [
        { kind: "pair-confirm", label: "Codes match", main: true },
        CANCEL,
      ],
    };
  if (pairing.step === "confirmed" && code)
    return {
      tone: "wait",
      heading: "Waiting for MosaicShell",
      body: "Choose Codes match in MosaicShell too.",
      code,
      actions: [CANCEL],
    };
  if (state === "connected") return undefined;
  if (pairing.step === "stopped")
    return {
      tone: "attention",
      heading: "Pairing stopped",
      body: "Nothing was paired. Choose Pair Grout in MosaicShell to start again.",
      actions: [{ kind: "pair", label: "Try again", main: true }],
    };
  if (state !== "unpaired" && state !== "lost") return undefined;

  const again = state === "lost";
  const pair: Action = {
    kind: "pair",
    label: again ? "Pair again" : "Pair with MosaicShell",
    main: true,
  };
  if (pairing.open === true)
    return {
      tone: "wait",
      heading: "Ready to pair",
      body: "MosaicShell is waiting for this copy of Grout.",
      actions: [pair],
    };
  return {
    tone: "attention",
    heading: again ? "Pair again" : "Not paired with MosaicShell",
    body: again
      ? `MosaicShell no longer knows this copy of Grout. ${OPEN_PAIRING}`
      : `${OPEN_PAIRING} Then pair here.`,
    actions: [{ ...pair, disabled: true }],
  };
}

const COPY: Record<
  Exclude<Link, "connected" | "unpaired" | "lost">,
  { tone: Tone; heading: string; body: string }
> = {
  starting: {
    tone: "wait",
    heading: "Starting",
    body: "Grout is connecting to MosaicShell.",
  },
  waiting: {
    tone: "wait",
    heading: "Waiting for MosaicShell",
    body: "Start MosaicShell. Grout connects by itself and keeps trying.",
  },
  unavailable: {
    tone: "attention",
    heading: "MosaicShell has not set Grout up",
    body: "Start MosaicShell once. It registers Grout's connection for your account, and Grout retries by itself.",
  },
  refused: {
    tone: "attention",
    heading: "MosaicShell does not trust this copy of Grout",
    body: "MosaicShell only accepts the Grout it was built for. Install Grout from the Chrome Web Store, or update MosaicShell.",
  },
};

/** The popup's view of a status, which is untrusted input: a worker that has just woken has said nothing, so anything odd reads as starting. */
export function describeStatus(
  status: unknown,
  tabId: number | undefined,
): View {
  const known =
    record(status) &&
    typeof status.state === "string" &&
    LINKS.has(status.state);
  const state: Link = known
    ? ((status as Record<string, unknown>).state as Link)
    : "starting";
  const extensionId =
    record(status) && typeof status.extensionId === "string"
      ? status.extensionId
      : undefined;

  const pairing =
    record(status) && record(status.pairing) ? status.pairing : {};
  const pairingView = describePairing(state, pairing);
  if (pairingView) return { ...pairingView, extensionId };

  if (state !== "connected" && state !== "unpaired" && state !== "lost")
    return { ...COPY[state], extensionId };

  const pairedAt =
    record(status) && typeof status.pairedAt === "number"
      ? status.pairedAt
      : undefined;
  const sessions =
    record(status) && Array.isArray(status.sessions) ? status.sessions : [];
  const mine = sessions.find(
    (s): s is Record<string, unknown> =>
      record(s) && tabId !== undefined && s.tabId === tabId,
  );
  if (!mine)
    return {
      tone: "good",
      heading: "Connected to MosaicShell",
      body: `Nothing is playing on this tab. ${SUPPORTED}`,
      pairedAt,
      extensionId,
    };

  return {
    tone: "good",
    heading: "Connected to MosaicShell",
    body: "Reporting this tab to MosaicShell.",
    track: {
      title: typeof mine.title === "string" ? mine.title : "",
      artist: typeof mine.artist === "string" ? mine.artist : "",
      playing: mine.playbackState === "playing",
    },
    pairedAt,
    extensionId,
  };
}
