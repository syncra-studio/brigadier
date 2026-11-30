import { view } from "../daemon";
import { store } from "../onboarding/api";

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

/** A PR as the page's rows show it: `host @ search`'s row. */
export type PrRow = {
  ref: string;
  number: number;
  title: string;
  url: string;
  state: "open" | "closed" | "merged";
  draft?: boolean;
  author?: string | null;
  createdAtMs?: number | null;
  updatedAtMs?: number | null;
  head?: string | null;
  base?: string | null;
  additions?: number | null;
  deletions?: number | null;
  /** The head commit's checks, as GitHub rolls them up: "success", "failure", "error", "pending", "expected". */
  checks?: string | null;
};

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
  return value;
}

export const pinned = kept<PrRow[]>("pullRequests.pinned", []);
/** The PRs open as the page's tabs, in their order; a pasted link's is its bare ref until its row is known. */
export const prTabs = kept<(Partial<PrRow> & { ref: string })[]>("pullRequests.tabs", []);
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
  window.location.hash = prPageHash(tab.ref);
}

/** Closes PR `ref`'s tab; the one in front shows its left neighbour, else the list, as the session tab bar does. */
export function closePrTab(ref: string, front: string): void {
  const now = prTabs.get();
  const at = now.findIndex((each) => each.ref === ref);
  prTabs.set(now.filter((each) => each.ref !== ref));
  if (ref === front) window.location.hash = prPageHash(at > 0 ? now[at - 1]!.ref : "");
}

export function togglePin(row: PrRow): void {
  const now = pinned.get();
  pinned.set(now.some((each) => each.ref === row.ref) ? now.filter((each) => each.ref !== row.ref) : [...now, row]);
}
