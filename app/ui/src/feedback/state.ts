import { diagnostics, type Evidence } from "../../../shared/feedback";
import { run, store } from "../onboarding/api";
import { locationNow, snapshot, type Snapshot, type Action } from "./snapshot";

export type Capture = { shot: Snapshot | null; where: string; actions: Action[]; evidence: Evidence; time: number; notice: string; loading?: boolean };
export const feedback = store<{ open: boolean; capture: Capture | null }>({ open: false, capture: null });
let opening = false;
export async function openFeedback() {
  if (opening || feedback.get().open) return;
  opening = true;
  try {
    const at = Date.now(),
      context = locationNow();
    let shot: Snapshot | null = null,
      notice = "";
    try {
      shot = await snapshot();
    } catch (e) {
      notice = e instanceof Error ? e.message : "Window capture failed.";
    }
    const capture = { shot, where: context.where, actions: context.actions, evidence: { "Error shown": context.error }, time: at, notice, loading: true };
    feedback.set({ open: true, capture });
    void loadDiagnostics(capture, context.session);
  } finally {
    opening = false;
  }
}
async function loadDiagnostics(capture: Capture, session?: string) {
  try {
    const reply = await run(["feedback", "context", ...(session ? [session] : [])]);
    if (feedback.get().capture === capture)
      feedback.set({ open: true, capture: { ...capture, loading: false, evidence: { ...capture.evidence, ...diagnostics(reply) } } });
  } catch {
    if (feedback.get().capture === capture)
      feedback.set({
        open: true,
        capture: { ...capture, loading: false, notice: [capture.notice, "Diagnostics could not be loaded."].filter(Boolean).join(" ") },
      });
  }
}
export const closeFeedback = () => feedback.set({ open: false, capture: null });
