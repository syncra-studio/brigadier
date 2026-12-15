import { view } from "../daemon";
import { store } from "../onboarding/api";
import { openInPlace } from "../sidebar/in-place";

/*
 * The Pull Requests page [D159 D194]: `#pull-requests`, and `#pull-requests/<ref>` with a PR open, its
 * ref `host/owner/name#n` as every PR write names it. The page is a tab bar: the list first, each PR opened a tab. Pinned,
 * the open tabs, the display options and each PR's review chat are the app's own, kept across launches.
 */

const PREFIX = "#pull-requests";

/** null off the page; "" on it with no PR open; else the open PR's ref. */
export function prPageOf(hash: string): string | null {
  if (hash === PREFIX) return "";
  return hash.startsWith(`${PREFIX}/`) ? decodeURIComponent(hash.slice(PREFIX.length + 1)) : null;
}

export const prPageHash = (ref = "") => (ref ? `${PREFIX}/${encodeURIComponent(ref)}` : PREFIX);

import type { PrRow } from "../../../shared/pull-requests";
export type { PrRow } from "../../../shared/pull-requests";

/** The PR open in the Library's pane, "" with none; null while that page isn't showing there. */
export const prInPane = store<string | null>(null);
/** The same of the page wherever it's in front: its sheet, else the Library's pane. */
export const prInFront = (): string | null => prPageOf(window.location.hash) ?? prInPane.get();

/** Shows PR `ref`, or the list alone: in the Library's pane where it shows, else on the sheet. */
export function showPr(ref = ""): void {
  if (prPageOf(window.location.hash) === null && openInPlace("pulls", ref)) return;
  window.location.hash = prPageHash(ref);
}

/** `owner/name #n` from a ref. */
export function prName(ref: string): string {
  const [repo, n] = ref.split("#");
  return `${repo!.split("/").slice(1).join("/")} #${n}`;
}

export { pastedRef } from "../../../shared/prs";

function kept<T>(key: string, initial: T) {
  const saved = localStorage.getItem(key);
  const value = store<T>(saved === null ? initial : (JSON.parse(saved) as T));
  const set = value.set;
  value.set = (next) => {
    localStorage.setItem(key, JSON.stringify(next));
    set(next);
  };
  // Another window's change is this one's too, so its next write doesn't undo it.
  addEventListener("storage", (event) => event.key === key && event.newValue !== null && set(JSON.parse(event.newValue) as T));
  return value;
}

export const pinned = kept<PrRow[]>("pullRequests.pinned", []);
/** The PRs open as the page's tabs, in their order; a pasted link's is its bare ref until its row is known. */
const prTabs = kept<(Partial<PrRow> & { ref: string })[]>("pullRequests.tabs", []);
/** Each PR's review chat, by ref: the session its first message started [D162]. */
export const reviewChats = kept<Record<string, string>>("pullRequests.chats", {});

/** PR `ref`'s review chat unless it's archived: the page then shows the review draft, whose send starts a new one. */
export function liveReviewChat(ref: string): string | undefined {
  const chat = reviewChats.get()[ref];
  return chat && !view.rows?.find((row) => row.id === chat)?.archived ? chat : undefined;
}

/** PR `ref`'s open tab, its owner and name in any case as GitHub takes them. */
export const prTabOf = (ref: string) => prTabs.get().find((each) => each.ref.toLowerCase() === ref.toLowerCase());

/** Opens a PR on the page, in its tab: one already open comes to the front, else its tab opens after the last. */
export function openPrPage(row: PrRow | string): void {
  const open = prTabOf(typeof row === "string" ? row : row.ref);
  const tab = typeof row === "string" ? (open ?? { ref: row }) : row;
  const now = prTabs.get();
  if (!open) prTabs.set([...now, tab]);
  else if (typeof row !== "string") prTabs.set(now.with(now.indexOf(open), tab));
  showPr(tab.ref);
}

export function togglePin(row: PrRow): void {
  const now = pinned.get();
  pinned.set(now.some((each) => each.ref === row.ref) ? now.filter((each) => each.ref !== row.ref) : [...now, row]);
}
