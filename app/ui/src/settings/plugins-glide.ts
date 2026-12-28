import { flushSync } from "react-dom";

const root = document.documentElement;
let running = 0;

/** Names the rows seen whole, so only those glide: one cut by the sheet's edge or its search would be drawn over them. */
function name() {
  for (const row of document.querySelectorAll<HTMLElement>("[data-row]")) {
    const page = row.closest("[data-rows]");
    const at = row.getBoundingClientRect();
    const top = page?.querySelector("[data-search]")?.getBoundingClientRect().bottom ?? 0;
    if (page && at.top >= top && at.bottom <= page.getBoundingClientRect().bottom) row.dataset.glides = `row-${row.dataset.row!.replace(/[^\w-]/g, "-")}`;
    else delete row.dataset.glides;
  }
}

/** Makes a change so that the rows it moves glide to their new place (theme.css's `data-glide`). */
export async function glide(change: () => void): Promise<void> {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !document.querySelector("[data-row]")) return flushSync(change);
  const mine = ++running;
  root.dataset.glide = "";
  name();
  const moving = document.startViewTransition(() => (flushSync(change), name()));
  // A window out of sight skips the motion and still makes the change.
  moving.ready.catch(() => {});
  void moving.finished.catch(() => {}).then(() => mine === running && delete root.dataset.glide);
  await moving.updateCallbackDone;
}

/** Whether a row stands where the user sees it. */
export const inSight = (id: string) => document.querySelector(`[data-row="${CSS.escape(id)}"]`)?.hasAttribute("data-glides") ?? false;
