// Away from home's words for both apps: the relay's monthly meter and its pause (relay-wire rev 3), and Settings › Connections's.
import { macWord, thisMac } from "./files";

/** The relay's last `usage` for this computer: bytes this month (UTC), its ceiling (0: none), when the month ends (unix s), why phones are paused. */
/** How a phone reaches a computer now: the order it tries them in, the relay last [D11, D71]. */
export type Via = "wifi" | "tailscale" | "direct" | "relay";

export type Usage = { month: string; used: number; ceiling: number; until: number; paused: "ceiling" | "budget" | null };

const day = new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", timeZone: "UTC" });
const mb = (bytes: number) => (bytes < 10e6 ? (bytes / 1e6).toFixed(1) : String(Math.round(bytes / 1e6)));

/** "Used 112 of 150 MB this month". */
export const used = (u: Usage) => (u.ceiling ? `Used ${mb(u.used)} of ${mb(u.ceiling)} MB this month` : `Used ${mb(u.used)} MB this month`);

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
export const pushWords = (mac = true) => ({ needs: "Needs you", done: "Done", failed: "Stopped with an error", fallback: `Your ${macWord(mac)} needs you` }) as const;

const here = (mac: boolean) => thisMac(mac).replace("This", "this");

/**
 * Settings › Connections's words: how a phone reaches this computer, and its phones [beat-competitors D128]. `mac`:
 * this computer is a Mac (D131: "this computer" elsewhere).
 */
export const REACH_WORDS = {
  // The page, the designer's layout (D46): phone access, the phones beside Away from home, then Preferences.
  lead: "Follow your agents and answer them from your iPhone.",
  allow: "Allow phone connections",
  phones: "Paired iPhones",
  // The phone's own steps say to click this [mobile/src/pair/Connect.tsx].
  add: "Connect iPhone",
  firstTitle: "Connect your first iPhone",
  firstLine: (mac = true) => `Pair once, and your phone finds ${here(mac)} by itself after that.`,
  counted: (live: number, all: number) => `${live} connected now · ${all} allowed`,
  // The status line while on: from anywhere once the relay or Tailscale is on [D11].
  reachable: (anywhere: boolean, mac = true) => (anywhere ? `Your phones can reach ${here(mac)} anywhere` : `Your phones reach ${here(mac)} on the same Wi-Fi`),
  offTitle: "Phones can't connect right now. Turn on to let them in again.",
  starting: "Starting phone connections…",
  noAnswer: "Brigadier's background service isn't answering. It comes back by itself.",
  unable: (mac = true) => `Phone connections couldn't start on ${here(mac)}. Try again, and if it keeps failing, reinstall Brigadier.`,
  noNetwork: (mac = true) => `Not on a network: phones can't reach ${here(mac)}`,
  relayPaused: "Reachable on this Wi-Fi only: Brigadier's relay is paused",
  relayDown: "Reachable on this Wi-Fi only: Brigadier's relay can't be reached",
  tailscaleMissing: (mac = true) => `Reachable on this Wi-Fi only: Tailscale isn't on ${here(mac)}`,
  tailscaleOff: "Reachable on this Wi-Fi only: Tailscale isn't connected",
  relayOnly: "Reachable through Brigadier's relay only: Windows Firewall keeps this Wi-Fi out",
  firewallBlocked: "Windows Firewall keeps phones out. Allow it once; Brigadier's relay works without it.",
  // Off macOS only: no same-network announce (Linux without Avahi), and no telling whether the owner is at the computer.
  unannounced: "This Wi-Fi isn't told this computer is here: pair with the QR code, or a typed code works only through Brigadier's relay.",
  // The way between this computer and a phone, as the status card draws it.
  route: { home: "Home Wi-Fi", internet: "Internet", offline: "Off", unavailable: "Unavailable", starting: "Starting" },
  iphone: "iPhone",
  // Each problem's fix.
  retry: "Try again",
  reinstall: "Reinstall Brigadier",
  firewallAllow: "Allow",
  setUpTailscale: "Set up Tailscale",
  // Away from home: two switches, both off the same Wi-Fi only; a phone takes Wi-Fi, then Tailscale, then the relay [D2, D11].
  away: "Away from home",
  awayLine: "Wi-Fi when you're home, the rest only when you're away. It switches by itself.",
  relay: "Brigadier relay",
  relayLine: "Free, 150 MB a month, encrypted end to end. Used only when your phone can't reach this computer directly.",
  relayUse: "Relay use this month",
  tailscale: "Tailscale",
  tailscaleLine: "Your own private network, no limit. Used before the relay when your phone is on it too.",
  tailnetAt: (address: string) => `On your tailnet as ${address}. Used before the relay when your phone is on it too.`,
  noTailscale: (mac = true) => `Tailscale isn't on ${here(mac)}. Install it here and on your phone, and sign in to the same tailnet on both.`,
  tailscaleSignIn: "Open Tailscale and sign in, here and on your phone, to the same tailnet.",
  getTailscale: "Get Tailscale",
  prefs: "Preferences",
  pushLabel: "Notifications on your phone",
  notificationsLine: "When an agent needs you or finishes",
  pushAlways: "This computer can't tell whether you're at it, so they come even while you are.",
  awakeLine: "While it's plugged in, so your phone can always reach it",
  // How a phone is connected now, on its row and on the phone [D11].
  routeNames: { wifi: "Wi-Fi", tailscale: "Tailscale", direct: "Direct", relay: "Brigadier relay" } satisfies Record<Via, string>,
  via: (route: Via) => `Connected ${route === "wifi" ? "on Wi-Fi" : route === "tailscale" ? "through Tailscale" : route === "direct" ? "directly" : "through Brigadier relay"}`,
  connectedNow: "Connected now",
  // Pairing, three steps in a dialog [phone-polish D105, D111]: the code, the six digits, connected.
  step: (n: number) => `Pair iPhone · ${n} of 3`,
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
  typeTitle: "Enter the pairing code",
  typeLine: "On your iPhone, tap Enter code and type this.",
  reused: "This code was already used, so a new one was made. Scan the new one.",
  checkTitle: "Check the six digits",
  checkLine: (phone: string) => `It just scanned your code. Allow “${phone}” only if your iPhone shows the same numbers.`,
  connectedTitle: "iPhone connected",
  isConnected: (phone: string) => `${phone} is connected`,
  connectedLine: "Pick up any session on it, start new ones and answer your agents.",
  // After the first pairing, the relay is offered, not turned on [D18].
  awayAsk: "Use it away from home too?",
  awayAskLine: (mac = true) => `At home it always uses Wi-Fi. Away, it connects straight to ${here(mac)}, or through Brigadier's free relay (150 MB a month) when it can't.`,
  awayOn: "Turn on away from home",
  onlyHome: "Only at home",
  // A phone's page.
  notLearnedTitle: "Open Brigadier once on this Wi-Fi",
  notLearned: (phone: string) => `So ${phone} learns the way in from away.`,
  permissions: "Permissions",
  activity: "Activity log",
  powersLine: (mac = true) => `What this iPhone may also do on ${here(mac)}. Each use is signed by the phone.`,
  activityEmpty: "Nothing yet. Signed Git actions and each use of a power from this device show here.",
  remove: "Remove phone",
  removeLine: (phone: string) => `${phone} loses its access at once, and must pair again to connect.`,
  removeAsk: (phone: string) => `Remove ${phone}?`,
} as const;
