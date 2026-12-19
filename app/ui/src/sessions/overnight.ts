import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { newId } from "../session/store";
import type { SlashCommand } from "../components/composer/menus";

export type { Overnight } from "../../../shared/rows";
import { nightActs as asked, type NightAct as Act, OVERNIGHT_WORDS, putNightAct as put } from "../../../shared/session/composer";
export { useOvernight } from "../../../shared/session/composer";

export const OVERNIGHT: SlashCommand = { id: "overnight", kind: "command", ...OVERNIGHT_WORDS, instant: true };

/** Turns it on or off; shown at once, Rust's refusal in a toast [D30]. */
export function overnight(id: string, act: Act): void {
  const op = newId();
  put(id, { op, act, at: Date.now() });
  run(["overnight", id, act, "--op", op]).catch((cause) => {
    // Another act took its place meanwhile.
    if (asked.get().get(id)?.op !== op) return;
    put(id, null);
    showToast(errorText(cause), { tone: "error" });
  });
}
