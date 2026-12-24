import { canSend, diagnostics, evidenceNames, going, issueOf, type Phase, redact, sendReport, stopSignIn, whereOf, WRITE, type Evidence, type EvidenceName, type Mark } from "../../../shared/feedback";

export { issueOf, type Phase };
import { openLink } from "../browser/links";
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";
import { closeSettings, toApp } from "../settings/shell";
import { pngOf } from "./markup";
import { locationNow, snapshot, type Action, type Snapshot } from "./snapshot";

type Feedback = {
  open: boolean;
  /** What the user wrote: kept through Esc, sign-in and errors, cleared once sent. */
  note: string;
  shot: Snapshot | null;
  marks: Mark[];
  where: string;
  actions: Action[];
  evidence: Evidence;
  loading: boolean;
  /** The diagnostics the user unticked. */
  left: EvidenceName[];
  phase: Phase;
};
export const feedback = store<Feedback>({ open: false, note: "", shot: null, marks: [], where: "", actions: [], evidence: {}, loading: false, left: [], phase: WRITE });
const patch = (next: Partial<Feedback>) => feedback.set({ ...feedback.get(), ...next });
const SENT_MS = 4000;
const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

let opening = false;
/** Opens the bar with the window's screenshot, taken first, and its diagnostics; `error` is one the user is reporting. */
export async function openFeedback(error = "") {
  // The bar is the main window's: a device's window asks it.
  if (new URLSearchParams(location.search).has("device")) return toApp("feedback", error);
  closeSettings();
  const now = feedback.get();
  if (opening || now.open) return;
  // On its way, failed or asking: it opens where it is, its screenshot and choices kept.
  if (going(now.phase) || (!error && now.phase.at !== "write")) return patch({ open: true });
  opening = true;
  try {
    // ⌘K, a menu or a toast closes first, so the screenshot is of the window.
    await frames();
    const context = locationNow();
    const shot = await snapshot().catch(() => null);
    const evidence = { "Error shown": redact([error, context.error].filter(Boolean).join("\n")) };
    patch({ open: true, shot, marks: [], where: context.where, actions: context.actions, evidence, loading: true, left: [], phase: WRITE });
    run(["feedback", "context", ...(context.session ? [context.session] : [])])
      .then((reply) => patch({ evidence: { ...feedback.get().evidence, ...diagnostics(reply) } }))
      .catch(() => {})
      .finally(() => patch({ loading: false }));
  } finally {
    opening = false;
  }
}
/** Esc: hides it, the words kept for next time; a note on its way goes on. */
export const hideFeedback = () => patch({ open: false });

/** Everything that goes with the note, by name, as it will be posted. */
export function evidenceOf(state: Feedback): Evidence {
  return { ...state.evidence, Location: whereOf(state.where, state.marks), "Recent actions": state.actions.map((a) => timeOf(a.at) + "  " + a.name).join("\n") };
}
export const sentNames = (state: Feedback) => evidenceNames.filter((name) => name !== "Screenshot" && evidenceOf(state)[name]);

/** Enter: sends the note; a failure while hidden is a toast. */
export function sendFeedback() {
  if (!navigator.onLine && canSend(feedback.get())) return waitOnline();
  void sendReport(run, {
    now: () => ({ ...feedback.get(), evidence: evidenceOf(feedback.get()) }),
    draw: async (drop) => {
      if (drop) patch({ shot: null });
      const { shot, marks } = feedback.get();
      return (picture = shot && (await pngOf(shot, marks)).split(",")[1]!);
    },
    show: (phase, open) => (phase.at === "sent" ? sent(phase) : patch({ phase, ...(open && { open }) })),
    failed: (phase) => {
      if (!navigator.onLine) return waitOnline();
      patch({ phase });
      if (!feedback.get().open) showToast("Your feedback didn't send. Your note is kept.", { tone: "error", report: false, actions: [{ label: "Open", run: () => void openFeedback() }] });
    },
    browser: (result) => copyFeedback(result.text, result.url),
  });
}

/** Posted: the bar says so in one line and closes by itself; hidden, a toast says it. */
function sent(phase: Extract<Phase, { at: "sent" }>) {
  const { url } = phase;
  if (!feedback.get().open) {
    showToast(`Feedback sent · #${issueOf(url)}`, { tone: "success", actions: [{ label: "Open", run: () => openLink(url, { among: [url] }) }] });
    return done();
  }
  patch({ phase });
  setTimeout(() => feedback.get().phase === phase && done(), SENT_MS);
}
/** Done with this note: the next one starts empty. */
export const done = () => patch({ open: false, note: "", shot: null, marks: [], left: [], phase: WRITE });

/** Offline: the note waits, and goes once the computer is back online. */
function waitOnline() {
  const phase: Phase = { at: "offline" };
  patch({ phase });
  addEventListener("online", () => feedback.get().phase === phase && (patch({ phase: WRITE }), sendFeedback()), { once: true });
}
/** Stops waiting: for GitHub's sign-in, or to be online again. */
export function stopFeedback() {
  if (feedback.get().phase.at === "signin") stopSignIn(run);
  else patch({ phase: WRITE });
}

let picture: string | null = null;
/** Opens GitHub's page for the report in the browser, its text, else its screenshot, copied to paste there. */
export async function copyFeedback(text?: string | null, url?: string) {
  if (!window.brigadier?.copyFeedback) throw new Error("Send feedback from the desktop app.");
  if (text) await window.brigadier.copyFeedback({ text }, url);
  else if (picture) await window.brigadier.copyFeedback({ png: picture }, url);
  else if (url) window.brigadier.openLink(url);
}
