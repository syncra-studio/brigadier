import { openLink, swapped } from "../browser/links";
import { store } from "../onboarding/api";
import type { ReviewScope } from "../review/types";
import { openTab } from "../shell/tab-store";

/** What card rows, sidebar chips and thread rows open [D1013, D1022]. */

/** A scope Review was opened on, a morning's night, an answer's turn or Compare branch, till anything else opens or picks a scope there: the tab's own stays as it was. */
const nights = store<Record<string, ReviewScope | undefined>>({});
export const useNight = (owner: string) => nights.use()[owner];
export const leaveNight = (owner: string) => void (nights.get()[owner] && nights.set({ ...nights.get(), [owner]: undefined }));

/** A file's diff in `owner`'s Review tab, or every file's with no path [D1032, D1038]; on `night` (a night, a turn, or Compare's branch), else the scope it has. */
export function openReview(owner: string, path?: string, night?: ReviewScope): void {
  if (night) nights.set({ ...nights.get(), [owner]: night });
  else leaveNight(owner);
  openTab(owner, "review", path);
}

/** A PR's page on its host, in `owner`'s browser tab by default (Shift to Peek, ⌘/Ctrl to system browser). */
export const openPr = (owner: string, pr: { url?: string | null }) =>
  void (pr.url && openLink(pr.url, { session: owner, inApp: true, swap: window.event instanceof MouseEvent && swapped(window.event) }));

/** `owner`'s Background history: everything that ran in its background [D200]. */
export const openBackgroundHistory = (owner: string) => openTab(owner, "background");
