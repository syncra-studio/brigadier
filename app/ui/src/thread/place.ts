/** Sessions just started from Home, by session id, with their first message's id: placed once the thread opens. */
const toPlace = new Map<string, string>();
export const placeOnOpen = (id: string, cid: string) => void toPlace.set(id, cid);
export function takePlace(id: string): string | undefined {
  const cid = toPlace.get(id);
  toPlace.delete(id);
  return cid;
}

/** A row to bring into view, by session: its `n`. Show in chat sets it; the thread goes there and takes it. */
const toShow = new Map<string, number>();
const showListeners = new Set<() => void>();
export function showRow(id: string, n: number): void {
  toShow.set(id, n);
  showListeners.forEach((listener) => listener());
}
export const shownRow = (id: string | undefined): number | undefined => (id === undefined ? undefined : toShow.get(id));
export function takeShown(id: string): void {
  if (toShow.delete(id)) showListeners.forEach((listener) => listener());
}
export const onShow = (listener: () => void) => (showListeners.add(listener), () => void showListeners.delete(listener));
