import { peek } from "../browser/peek";
import { addSheet } from "../projects/store";

/** The sheets and Peek over the app closed: they leave only as the hash changes, and a pick may be the place under them. */
export function closeSheets(): void {
  const over = peek.get();
  if (over && !over.closing) peek.set({ ...over, closing: true });
  addSheet.set({ ...addSheet.get(), open: false });
}

const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not(:empty)';
/** Whether something open now keeps Back and Forward from stepping: any dialog or menu but a page's own, and those under Peek. */
export function trailBlocked(): boolean {
  return document.querySelector(`:is(${LAYERS}):not([data-page], [data-closed], #brigadier-peek, #brigadier-peek *, [data-under-peek] *)`) !== null;
}
