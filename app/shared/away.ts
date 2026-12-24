// Away from home's words for both apps: the relay's monthly meter and its pause (relay-wire rev 3), and Settings › Connections's.
import { macWord, thisMac } from "./files";

/** How a phone reaches a computer now: the order it tries them in, the relay last [D11, D71]. */
export type Via = "wifi" | "tailscale" | "direct" | "relay";

/**
 * The relay's last `usage` for this computer: bytes this month (UTC), its ceiling (0: none), when the month ends (unix s),
 * why phones are paused, and until when Brigadier Unlimited is paid for it (unix s; absent: it isn't).
 */
export type Usage = { month: string; used: number; ceiling: number; until: number; paused: "ceiling" | "budget" | null; paid?: number };

const day = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", timeZone: "UTC" });
export const mb = (bytes: number) => (bytes < 10e6 ? (bytes / 1e6).toFixed(1) : String(Math.round(bytes / 1e6)));

/** "Used 112 of 150 MB this month"; paid, "Unlimited · Used 112 MB this month". */
export const used = (u: Usage) => `${u.paid ? "Unlimited · " : ""}${usedOf(u)}`;
const usedOf = (u: Usage) => (u.ceiling ? `Used ${mb(u.used)} of ${mb(u.ceiling)} MB this month` : `Used ${mb(u.used)} MB this month`);

/** From 80% of the ceiling until it is reached. */
export const nearly = (u: Usage) => u.ceiling > 0 && !u.paused && u.used >= 0.8 * u.ceiling;

/** The usage as it stands now: one from an earlier UTC month has reset, and its pause (ceiling or budget) with it. */
export function current(u: Usage, now = Date.now()): Usage {
  const d = new Date(now);
  const month = d.toISOString().slice(0, 7);
  if (u.month === month) return u;
  return { ...u, month, used: 0, paused: null, until: Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 };
}

export const nearlyLine = (u: Usage) => `Away-from-home connections pause at ${mb(u.ceiling)} MB until ${day.format(u.until * 1000)}.`;

/**
 * The pause in the computer's words, or the phone's with the computer's `name`. `until`: unix s, 0 when the
 * relay's budget is spent for everyone.
 */
export function pausedLine(until: number, name?: string) {
  const when = until ? `until ${day.format(until * 1000)}` : "for everyone";
  const who = name ? `Away from home, ${name}'s connection is` : "Away-from-home connections are";
  return `${who} paused ${when}. On the same Wi-Fi it still works.`;
}

/**
 * A notification's words on the phone (relay-wire rev 4): its body by the sealed kind under the session's title, and
 * `fallback`, all Apple and the relay see and what iOS 16 shows. It names the Mac: macOS's wording, the default.
 */
export const pushWords = (mac = true) => ({ needs: "Needs your attention", done: "Finished working", failed: "Stopped with an error", fallback: `Your ${macWord(mac)} needs you` }) as const;

const here = (mac: boolean) => thisMac(mac).replace("This", "this");

/**
 * Settings › Connections's words: how a phone reaches this computer, and its phones [beat-competitors D128]. `mac`:
 * this computer is a Mac (D131: "this computer" elsewhere).
 */
export const REACH_WORDS = {
  // The page (D53, D57): the phones, then Away from home, then Other settings.
  lead: "Follow your agents and answer them from your iPhone.",
  allow: "Allow connections",
  phones: "iPhones that can control this Mac",
  // The phone's own steps say to click this [mobile/src/pair/Connect.tsx].
  add: "Add iPhone",
  refresh: "Refresh",
  revoke: "Revoke access",
  // The Allow line while all is well; home or away is the away card's to say (D57).
  reachable: (mac = true) => `Your iPhones can connect to ${here(mac)}`,
  offTitle: "Phones can't connect right now. Turn on to let them in again.",
  starting: "Starting phone connections…",
  noAnswer: "Brigadier's background service isn't answering. It comes back by itself.",
  unable: (mac = true) => `Phone connections couldn't start on ${here(mac)}. Try again, and if it keeps failing, reinstall Brigadier.`,
  noNetwork: (mac = true) => `Not on a network: phones can't reach ${here(mac)}`,
  relayOnly: "Reachable through Brigadier's relay only: Windows Firewall keeps this Wi-Fi out",
  firewallBlocked: "Windows Firewall keeps phones out. Allow it once; Brigadier's relay works without it.",
  // Off macOS only: no same-network announce (Linux without Avahi), and no telling whether the owner is at the computer.
  unannounced: "This Wi-Fi isn't told this computer is here: pair with the QR code, or a typed code works only through Brigadier's relay.",
  // Each problem's fix.
  retry: "Try again",
  reinstall: "Reinstall Brigadier",
  firewallAllow: "Allow",
  // Away from home: one switch, then the relay or Tailscale; a phone takes Wi-Fi, then Tailscale, then the relay [D2, D11, D57].
  relay: "Brigadier relay",
  awayTitle: "Use your iPhone away from home",
  awayWhat: (mac = true) => `Control ${here(mac)} from anywhere, not just on this Wi-Fi.`,
  worksAway: "Your iPhones work at home and away",
  homeOnly: "Your iPhones only work on this Wi-Fi",
  recommended: "Recommended",
  next: "Next",
  relayEasy: "Easiest. Nothing to set up.",
  tailscaleOwn: "Use your own Tailscale network.",
  tailscaleNotHere: (mac = true) => `Not installed on ${here(mac)}`,
  tailscaleIn: (address: string) => `Signed in as ${address}`,
  rowAway: "Works away from home",
  rowHome: "Home only",
  relayUse: "Relay use this month",
  // What lifts the limit: sold in the iPhone app only, for the computers paired with that iPhone.
  unlimited: "Brigadier Unlimited",
  unlimitedSold: "Need more? Get Brigadier Unlimited in the iPhone app, under Settings.",
  tailscale: "Tailscale",
  tailscaleSignIn: "Open Tailscale and sign in, here and on your phone, to the same tailnet.",
  getTailscale: "Get Tailscale",
  prefs: "Other settings",
  pushLabel: "Notifications on your phone",
  notificationsLine: "When an agent needs you or finishes",
  pushAlways: "This computer can't tell whether you're at it, so they come even while you are.",
  awakeLine: "While it's plugged in, so your phone can always reach it",
  // How a phone is connected now, on its row and on the phone [D11].
  routeNames: { wifi: "Wi-Fi", tailscale: "Tailscale", direct: "Direct", relay: "Brigadier relay" } satisfies Record<Via, string>,
  via: (route: Via) => `Connected ${route === "wifi" ? "on Wi-Fi" : route === "tailscale" ? "through Tailscale" : route === "direct" ? "directly" : "through Brigadier relay"}`,
  connectedNow: "Connected now",
  // Pairing, three steps in a dialog [phone-polish D105, D111]: the code, the six digits, connected.
  step: (n: number, of = 3) => `Pair iPhone · ${n} of ${of}`,
  pairTitle: "Connect your iPhone",
  addTitle: "Connect another iPhone",
  pairLine: "Scan the code with Brigadier on your iPhone.",
  onPhone: "On your iPhone",
  pairSteps: ["Get Brigadier on your iPhone.", "Open it and tap Scan code."],
  addSteps: ["Open Brigadier on the phone.", "Tap Add a computer in its drawer."],
  waiting: "Waiting for a scan",
  renewsIn: (left: string) => `Renews by itself in ${left}`,
  newCode: "New code",
  cantScan: "Can't scan? Enter a code",
  showQr: "Show QR code",
  /** On the phone: where the computer shows the characters it asks for. */
  codeWhere: "On your computer, click “Can't scan? Enter a code” under the QR code, and type the 16 characters it shows.",
  typeTitle: "Enter the pairing code",
  typeLine: "On your iPhone, tap Enter code and type this.",
  reused: "This code was already used, so a new one was made. Scan the new one.",
  checkTitle: "Check the six digits",
  checkLine: (phone: string) => `It just scanned your code. Allow “${phone}” only if your iPhone shows the same numbers.`,
  connectedTitle: "iPhone connected",
  connectedLine: "Pick up any chat on it, start new ones and answer your agents.",
  // After the first pairing, the relay is offered, not turned on [D18].
  awayAsk: "Use it away from home too?",
  awayOn: "Turn on away from home",
  onlyHome: "Only at home",
  // A phone's page.
  notLearnedTitle: "Open Brigadier once on this Wi-Fi",
  revokeLine: (phone: string) => `${phone} loses its access at once, and must pair again to connect.`,
  revokeAsk: (phone: string) => `Revoke ${phone}'s access?`,
} as const;
