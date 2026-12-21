import { store } from "../onboarding/api";
import type { PrRow } from "../../../shared/pull-requests";
export type { PrRow } from "../../../shared/pull-requests";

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

export function togglePin(row: PrRow): void {
  const now = pinned.get();
  pinned.set(now.some((each) => each.ref === row.ref) ? now.filter((each) => each.ref !== row.ref) : [...now, row]);
}
