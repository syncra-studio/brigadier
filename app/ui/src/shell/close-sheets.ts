import { peek } from "../browser/peek";
import { addSheet } from "../projects/store";
import { sheet } from "../settings/plugins-nav";
import { closeSettings } from "../settings/shell";

/** The sheets and Peek over the app closed: they leave only as the hash changes, and a pick may be the place under them. */
export function closeSheets(): void {
  const over = peek.get();
  if (over && !over.closing) peek.set({ ...over, closing: true });
  closeSettings();
  addSheet.set({ ...addSheet.get(), open: false });
  sheet.set({ open: false, detail: null });
}
