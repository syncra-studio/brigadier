/*
 * The Library's Settings leaves as its place does: what goes to where the window already is (the same chat, Home) changes
 * no hash, so it closes the Library itself.
 */

/** No pane of the Library takes a page's opens, so its sheet always does. */
export const openInPlace = (_page: string, _to: unknown): boolean => false;

let close: (() => void) | null = null;
export function closesPlace(to: () => void): () => void {
  close = to;
  return () => void (close === to && (close = null));
}
export const leavePlace = () => close?.();
