/*
 * A page the Library's pane shows takes that page's opens while it shows (library-pages.tsx): its own rows, New schedule's
 * save, a pin or the commander land in the pane, not on a sheet behind the Library. With its sheet in front, the sheet's.
 */

type Page = "pulls" | "scheduled" | "notes" | "extensions";
const takers = new Map<Page, (to: never) => void>();

export function takeOpens<T>(page: Page, take: (to: T) => void): () => void {
  takers.set(page, take);
  return () => void (takers.get(page) === take && takers.delete(page));
}

/** True when the Library's pane took the open. */
export function openInPlace<T>(page: Page, to: T): boolean {
  const take = takers.get(page) as ((to: T) => void) | undefined;
  take?.(to);
  return Boolean(take);
}

// The Library's close while it shows a page: what leaves the page for where the window already is (the same chat, Home)
// changes no hash, so it closes the Library itself.
let close: (() => void) | null = null;
export function closesPlace(to: () => void): () => void {
  close = to;
  return () => void (close === to && (close = null));
}
export const leavePlace = () => close?.();
