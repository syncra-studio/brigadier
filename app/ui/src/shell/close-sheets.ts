import { peek } from "../browser/peek";
import { addSheet, closeProject } from "../projects/store";
import { sheet } from "../settings/plugins-nav";
import { closeSettings, dialog } from "../settings/shell";

/** The sheets and Peek over the app closed: they leave only as the hash changes, and a pick may be the place under them. */
export function closeSheets(): void {
  const over = peek.get();
  if (over && !over.closing) peek.set({ ...over, closing: true });
  closeSettings();
  closeProject();
  addSheet.set({ ...addSheet.get(), open: false });
  sheet.set({ open: false, detail: null });
}

const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]:not(:empty)';
/** Whether something open now keeps Back and Forward from stepping: any dialog or menu but the trail's own, and those under Peek. */
export function trailBlocked(): boolean {
  const own = dialog.get().open || sheet.get().open ? "[data-sheet]" : "[data-page]";
  return document.querySelector(`:is(${LAYERS}):not(${own}, [data-closed], #brigadier-peek, #brigadier-peek *, [data-under-peek] *)`) !== null;
}
