// Away from home's words for both apps: the relay's monthly meter and its pause (relay-wire rev 3), and Settings › Connections's.
import { macWord, thisMac } from "./files";

/** The relay's last `usage` for this computer: bytes this month (UTC), its ceiling (0: none), when the month ends (unix s), why phones are paused. */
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
  connect: "Connect a phone",
  control: (mac = true) => `Control ${here(mac)}`,
  phones: "Phones",
  emptyTitle: (mac = true) => `Control ${here(mac)} from your phone`,
  emptyLine: "Pick up sessions, start new ones and answer your agents from anywhere.",
  // The status card's headline while a phone can reach it, by the way chosen.
  reachable: (mode: "off" | "hosted" | "tailscale", mac = true) => `Your phones can reach ${here(mac)} ${mode === "hosted" ? "from anywhere" : mode === "tailscale" ? "on your tailnet" : "on this Wi-Fi"}`,
  offTitle: "Phones can't connect right now",
  offHint: "Turn on to let your phones in again",
  counted: (live: number, all: number) => `${live} connected now · ${all} allowed`,
  connectedNow: "Connected now",
  allow: "Allow phones to connect",
  remove: "Remove phone",
  powers: "Also allow, with Face ID each time",
  relayUse: "Relay use this month",
  notificationsLine: "When an agent needs you or finishes",
  scan: "Scan with your phone",
  scanLine: "Open Brigadier on your iPhone and point it at this code.",
  isConnected: (phone: string) => `${phone} is connected`,
  connectedLine: "Pick up any session on it, start new ones and answer your agents.",
  off: (mac = true) => `Off. Phones can't reach ${here(mac)}.`,
  noNetwork: (mac = true) => `Not on a network: phones can't reach ${here(mac)}`,
  wifiOnly: "Reachable on this Wi-Fi only",
  viaRelay: "Reachable on this Wi-Fi and through Brigadier's relay",
  relayConnecting: "Reachable on this Wi-Fi, connecting to Brigadier's relay",
  relayPaused: "Reachable on this Wi-Fi only: Brigadier's relay is paused",
  relayDown: "Reachable on this Wi-Fi only: Brigadier's relay can't be reached",
  viaTailnet: "Reachable on this Wi-Fi and on your tailnet",
  tailscaleMissing: (mac = true) => `Reachable on this Wi-Fi only: Tailscale isn't on ${here(mac)}`,
  tailscaleOff: "Reachable on this Wi-Fi only: Tailscale isn't connected",
  route: "Reach",
  routes: {
    hosted: { label: "Anywhere", shown: "Anywhere", hint: "Through Brigadier's relay, encrypted end to end" },
    tailscale: { label: "Anywhere, with Tailscale", shown: "Tailscale", hint: "Through your own tailnet" },
    off: { label: "This Wi-Fi only", shown: "This Wi-Fi", hint: "Your phone on the same network" },
  },
  offLine: (mac = true) => `Your phone reaches ${here(mac)} only on the same Wi-Fi`,
  tailnetAt: (address: string) => `On your tailnet as ${address}. Pair with the QR code: a typed code works only on the same Wi-Fi or through the relay.`,
  noTailscale: (mac = true) => `Tailscale isn't on ${here(mac)}. Install it here and on your phone, and sign in to the same tailnet on both.`,
  tailscaleSignIn: "Open Tailscale and sign in, here and on your phone, to the same tailnet.",
  getTailscale: "Get Tailscale",
  notLearned: (phone: string) => `Open Brigadier on ${phone} once on this Wi-Fi so it learns the way in from away.`,
  firewall: "Windows Firewall",
  firewallLine: "Phones on this Wi-Fi and on your tailnet can't reach this computer until you allow it once. Brigadier's relay works without it.",
  firewallAllow: "Allow",
  relayOnly: "Reachable through Brigadier's relay only: Windows Firewall keeps this Wi-Fi out",
  firewallBlocked: "Windows Firewall keeps phones out: allow it below",
  // Off macOS only: no same-network announce (Linux without Avahi), and no telling whether the owner is at the computer.
  unannounced: "This Wi-Fi isn't told this computer is here: pair with the QR code, or a typed code works only through Brigadier's relay.",
  pushAlways: "This computer can't tell whether you're at it, so they come even while you are.",
  can: (powers: readonly string[]) => (powers.length ? `Can also: ${powers.join(", ")}` : "Sessions only"),
} as const;
