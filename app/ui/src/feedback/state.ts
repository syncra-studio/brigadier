import { diagnostics, evidenceNames, prepare, publish, redact, type Evidence, type EvidenceName, type Mark, type Posted, type PublicDraft } from "../../../shared/feedback";
import { openLink } from "../browser/links";
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";
import { inSettingsWindow, toApp } from "../settings/shell";
import { pngOf } from "./markup";
import { locationNow, snapshot, type Action, type Snapshot } from "./snapshot";

/** Where a note is: written, on its way (`words` say which step), asking, or done. */
export type Phase =
  | { at: "write" }
  | { at: "busy"; words: string }
  | { at: "duplicate"; draft: PublicDraft }
  | { at: "signin"; code: string; url: string }
  | { at: "handoff"; posted: Posted; duplicate?: number | null }
  | { at: "sent"; url: string; title: string; added: boolean }
  | { at: "error"; why: string; withoutShot?: boolean }
  | { at: "offline" };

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
  /** A likely duplicate's choice: add to it, else post as new. */
  add: boolean;
  phase: Phase;
};
const WRITE: Phase = { at: "write" };
export const feedback = store<Feedback>({ open: false, note: "", shot: null, marks: [], where: "", actions: [], evidence: {}, loading: false, left: [], add: true, phase: WRITE });
const patch = (next: Partial<Feedback>) => feedback.set({ ...feedback.get(), ...next });
/** On its way: hiding the bar doesn't stop it, and opening it again shows where it is. */
const going = (phase: Phase) => phase.at === "busy" || phase.at === "signin" || phase.at === "offline";
const SENT_MS = 4000;
const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
const timeOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

let opening = false;
/** Opens the bar with the window's screenshot, taken first, and its diagnostics; `error` is one the user is reporting. */
export async function openFeedback(error = "") {
  // The bar is the main window's: Settings' and a device's windows ask it.
  if (inSettingsWindow || new URLSearchParams(location.search).has("device")) return toApp("feedback", error);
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
    patch({ open: true, shot, marks: [], where: context.where, actions: context.actions, evidence, loading: true, left: [], add: true, phase: WRITE });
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
  const where = [state.where, state.marks.filter((m) => m.tool === "Point").at(-1)?.label].filter(Boolean).join(" › ");
  return { ...state.evidence, Location: where, "Recent actions": state.actions.map((a) => timeOf(a.at) + "  " + a.name).join("\n") };
}
export const sentNames = (state: Feedback) => evidenceNames.filter((name) => name !== "Screenshot" && evidenceOf(state)[name]);

let stopped = false;
/** Enter: checks for the same report, asks GitHub's sign-in the first time, then posts. */
export async function sendFeedback(withoutShot = false) {
  const state = feedback.get();
  if (!state.note.trim() || going(state.phase)) return;
  if (!navigator.onLine) return waitOnline();
  const shot = withoutShot ? null : state.shot;
  if (withoutShot) patch({ shot: null });
  stopped = false;
  try {
    let draft: PublicDraft;
    if (state.phase.at === "duplicate") draft = { ...state.phase.draft, duplicate: state.add ? state.phase.draft.duplicate : null };
    else {
      patch({ phase: { at: "busy", words: "Checking GitHub for the same report…" } });
      const prepared = await prepare(run, "", state.note, !!shot);
      draft = prepared.drafts[0]!;
      if (shot && prepared.screenshotNotice) return patch({ open: true, phase: { at: "error", why: prepared.screenshotNotice, withoutShot: true } });
      if (draft.duplicate) return patch({ open: true, add: true, phase: { at: "duplicate", draft } });
    }
    const posting: Phase = { at: "busy", words: "Posting to GitHub…" };
    patch({ phase: posting });
    // The diagnostics as they are now: some may have come in while it checked.
    const latest = feedback.get();
    const png = shot ? (await pngOf(shot, latest.marks)).split(",")[1]! : null;
    picture = png;
    const included = evidenceNames.filter((name) => !latest.left.includes(name));
    let posted: Posted[] = [];
    await publish(run, {
      drafts: [draft],
      evidence: evidenceOf(latest),
      included,
      png,
      posted,
      onPosted: (done) => (posted = done),
      onCode: (code) => patch(code ? { open: true, phase: { at: "signin", ...code } } : { phase: posting }),
      onBrowser: (result) => copyFeedback(result.text, result.url),
    });
    const result = posted[0]!;
    if (result.browser) return patch({ open: true, phase: { at: "handoff", posted: result, duplicate: draft.duplicate } });
    sent(result.url, draft);
  } catch (cause) {
    if (stopped) return patch({ phase: WRITE });
    if (!navigator.onLine) return waitOnline();
    const why = redact(errorText(cause));
    patch({ phase: { at: "error", why, withoutShot: !!shot && /screenshot/i.test(why) } });
    if (!feedback.get().open) showToast("Your feedback didn't send. Your note is kept.", { tone: "error", report: false, actions: [{ label: "Open", run: () => void openFeedback() }] });
  }
}

/** Posted: the bar says so in one line and closes by itself; hidden, a toast says it. */
function sent(url: string, draft: PublicDraft) {
  const phase: Phase = { at: "sent", url, title: draft.duplicate_title || draft.title, added: !!draft.duplicate };
  if (!feedback.get().open) {
    showToast(`Feedback sent · #${issueOf(url)}`, { tone: "success", actions: [{ label: "Open", run: () => openLink(url) }] });
    return done();
  }
  patch({ phase });
  setTimeout(() => feedback.get().phase === phase && done(), SENT_MS);
}
/** Done with this note: the next one starts empty. */
export const done = () => patch({ open: false, note: "", shot: null, marks: [], left: [], phase: WRITE });
export const issueOf = (url: string) => /\/issues\/(\d+)/.exec(url)?.[1] ?? "";

/** Offline: the note waits, and goes once the computer is back online. */
function waitOnline() {
  const phase: Phase = { at: "offline" };
  patch({ phase });
  addEventListener("online", () => feedback.get().phase === phase && (patch({ phase: WRITE }), void sendFeedback()), { once: true });
}
/** Stops waiting: for GitHub's sign-in, or to be online again. */
export function stopFeedback() {
  if (feedback.get().phase.at === "signin") {
    stopped = true;
    void run(["feedback", "sign-in", "cancel"]).catch(() => {});
  } else patch({ phase: WRITE });
}

let picture: string | null = null;
/** Opens GitHub's page for the report in the browser, its text, else its screenshot, copied to paste there. */
export async function copyFeedback(text?: string | null, url?: string) {
  if (!window.brigadier?.copyFeedback) throw new Error("Send feedback from the desktop app.");
  if (text) await window.brigadier.copyFeedback({ text }, url);
  else if (picture) await window.brigadier.copyFeedback({ png: picture }, url);
  else if (url) window.brigadier.openLink(url);
}
