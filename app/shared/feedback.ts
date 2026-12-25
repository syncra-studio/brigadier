// Both clients review the same redacted text and send exactly the selected sections.
export const evidenceNames = ["Screenshot", "Location", "Recent actions", "System details", "App log", "Daemon log", "Agent log", "Error shown"] as const;
export type EvidenceName = (typeof evidenceNames)[number];
/** A section's name as the user reads it; the report keeps `Daemon log`, which Rust trims by name. */
export const evidenceLabel = (name: EvidenceName) => (name === "Daemon log" ? "Background log" : name);
export type Evidence = Partial<Record<EvidenceName, string>>;
type PublicDraft = { title: string; body: string; duplicate?: number | null; duplicate_title?: string | null; duplicate_url?: string | null };
export type Posted = { url: string; warning?: string | null; browser?: boolean; text?: string | null };
type Runner = (args: string[]) => Promise<Record<string, any>>;
export function redact(text: string): string {
  return text
    .replace(/-----BEGIN [^\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^\n]*PRIVATE KEY-----|$)/gi, "[hidden key]")
    .replace(
      /(?:authorization|cookie|set-cookie|api[_-]?key|access[_-]?key|secret|password|passwd|token)["']?\s*(?::|=)[^\r\n]+|bearer\s+[^\s]+/gi,
      "[hidden credential]",
    )
    .replace(/(?:github_pat_|gh[pousr]_|sk-|xox[baprs]-|AKIA)[\w-]+|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[hidden token]")
    .replace(/[\w.+-]+@\w[\w.-]*\.[a-z]{2,}/gi, "[hidden email]")
    .replace(/\/(?:Users|home)\/[^/\s]+|[a-z]:\\Users\\[^\\\s]+/gi, "~");
}
export function diagnostics(reply: Record<string, any>): Evidence {
  return { "System details": reply.system, "App log": reply.app, "Daemon log": reply.daemon, "Agent log": reply.agent };
}
/** Why it didn't go, ended as a sentence, and that the note is still there. */
export const notSent = (why: string) => `${why.trim().replace(/[^.!?…]$/, "$&.")} Your note is kept.`;
/** Where a note is: written, on its way (`words` say which step), asking, or done. Both apps' feedback flow. */
export type Phase =
  | { at: "write" }
  | { at: "busy"; words: string }
  | { at: "duplicate"; draft: PublicDraft; /** The choice: add to it, else post as new. */ add: boolean }
  | { at: "signin"; code: string; url: string }
  | { at: "handoff"; posted: Posted; duplicate?: number | null }
  | { at: "sent"; url: string; title: string; added: boolean }
  | { at: "error"; why: string; withoutShot?: boolean }
  | { at: "offline" };
export const WRITE: Phase = { at: "write" };
/** On its way: hiding the form doesn't stop it, and opening it again shows where it is. */
export const going = (phase: Phase) => phase.at === "busy" || phase.at === "signin" || phase.at === "offline";
/** The primary button's words: a likely duplicate's choice, a retry (without the screenshot when it was the trouble), else Send. */
export const sendWords = (phase: Phase) =>
  phase.at === "duplicate" ? (phase.add ? `Add to #${phase.draft.duplicate}` : "Post as new") : phase.at === "error" ? (phase.withoutShot ? "Send without screenshot" : "Try again") : "Send";
export const issueOf = (url: string) => /\/issues\/(\d+)/.exec(url)?.[1] ?? "";
/** Where the report is: the screen, then the last Point mark's element. */
export const whereOf = (where: string, marks: readonly Mark[]) => [where, marks.filter((m) => m.tool === "Point").at(-1)?.label].filter(Boolean).join(" › ");

export function handoffMessage(result: Posted, duplicate?: number | null, picture = true) {
  if (!picture) return !result.text ? "Check the issue on GitHub, then submit it." : duplicate ? "Comment copied. Paste it on GitHub, then submit the comment." : "The report was too long for a link. Its text is copied. Paste it into the issue, then submit it.";
  if (!result.text) return "Picture copied. Paste it into the issue on GitHub, then submit it.";
  if (duplicate) return "Comment copied. Paste it on GitHub, then return here to copy the picture. Paste the picture and submit the comment.";
  return "The report was too long for a link. Its text is copied. Paste it into the issue, then copy and paste the picture before submitting.";
}

type Note = { phase: Phase; note: string; evidence: Evidence; /** The diagnostics the user left out. */ left: readonly EvidenceName[] };
export const canSend = ({ phase, note }: Pick<Note, "phase" | "note">) => !!note.trim() && !going(phase);
type Form = {
  now: () => Note;
  /** The marked screenshot in base64, or null without one; `drop` takes it off the note first. */
  draw: (drop: boolean) => Promise<string | null>;
  /** Keeps the phase at once, so a second send finds it; `open` brings a hidden form back. */
  show: (phase: Phase, open?: boolean) => void;
  failed: (phase: Phase) => void;
  /** Opens GitHub's page for a report it can't post itself, with what to paste copied. */
  browser: (result: Posted) => Promise<void>;
};
let stopped = false;
/** Send: checks for the same report, asks GitHub's sign-in the first time, then posts. One at a time. */
export async function sendReport(run: Runner, { now, draw, show, failed, browser }: Form) {
  const { phase, note } = now();
  if (!canSend({ phase, note })) return;
  stopped = false;
  const posting: Phase = { at: "busy", words: "Posting to GitHub…" };
  show(phase.at === "duplicate" ? posting : { at: "busy", words: "Checking GitHub for the same report…" });
  let png: string | null | undefined; // Undefined: it couldn't be drawn.
  try {
    png = await draw(phase.at === "error" && !!phase.withoutShot);
    let draft: PublicDraft;
    if (phase.at === "duplicate") draft = { ...phase.draft, duplicate: phase.add ? phase.draft.duplicate : null };
    else {
      const reply = await run(["feedback", "prepare", JSON.stringify({ title: "", body: redact(note), screenshot: !!png })]);
      const first: PublicDraft = reply.drafts[0];
      draft = { ...first, title: redact(first.title), body: redact(first.body) };
      if (png && reply.screenshot_notice) return show({ at: "error", why: String(reply.screenshot_notice), withoutShot: true }, true);
      if (draft.duplicate) return show({ at: "duplicate", draft, add: true }, true);
      show(posting);
    }
    if (!(await run(["feedback", "account"])).signed_in) {
      const auth = await run(["feedback", "sign-in"]);
      // With no GitHub CLI, posting opens GitHub with the report filled in.
      if (auth.state === "code") {
        show({ at: "signin", code: auth.code, url: auth.url }, true);
        await run(["feedback", "sign-in", "wait"]).finally(() => show(posting));
      }
    }
    // The diagnostics as they are now: some may have come in while it checked.
    const { evidence, left } = now();
    const parts = [draft.body];
    for (const name of evidenceNames) {
      if (name === "Screenshot" || left.includes(name) || !evidence[name]) continue;
      const text = redact(evidence[name]);
      const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
      parts.push(`### ${name}\n\n${fence}\n${text}\n${fence}`);
    }
    const result = (await run(["feedback", "post", JSON.stringify({ ...draft, body: parts.join("\n\n"), parts, image: png })])) as Posted;
    if (!result.browser) return show({ at: "sent", url: result.url, title: draft.duplicate_title || draft.title, added: !!draft.duplicate });
    if (!/^https:\/\/github\.com\/syncra-studio\/brigadier\/issues\/(?:new\?|[1-9]\d*(?:#|$))/.test(result.url)) throw new Error("GitHub returned an unexpected issue link.");
    await browser(result);
    show({ at: "handoff", posted: result, duplicate: draft.duplicate }, true);
  } catch (cause) {
    // Sign-in cancelled: back to the note, quietly.
    if (stopped) return show(WRITE);
    const why = redact(cause instanceof Error ? cause.message : String(cause));
    failed({ at: "error", why, withoutShot: png !== null && /screenshot/i.test(why) });
  }
}
/** Stops waiting for GitHub's sign-in. */
export function stopSignIn(run: Runner) {
  stopped = true;
  void run(["feedback", "sign-in", "cancel"]).catch(() => {});
}

export const markTools = ["Point", "Arrow", "Box", "Note", "Hide"] as const;
export type Tool = (typeof markTools)[number];
export type Point = { x: number; y: number };
export type Mark = { tool: Tool; start: Point; end: Point; label?: string };
/** Marks are drawn in the screenshot's pixels: on a Retina picture strokes, heads and labels grow to read as on a screen 800 wide. */
export const markScale = (width: number) => Math.max(1, width / 800);
/** A Note's pill: its box at `r`, kept inside the picture, as wide as its words (`textWidth`, measured or guessed). */
export function notePill(r: Point, textWidth: number, picture: { width: number; height: number }, scale: number) {
  const width = Math.min(picture.width, textWidth + 20 * scale);
  const height = 30 * scale;
  return { x: Math.min(r.x, picture.width - width), y: Math.min(r.y, picture.height - height), width, height, radius: 6 * scale, font: 14 * scale, pad: 10 * scale, base: 20 * scale };
}

export function boxOf(mark: Mark) {
  return {
    x: Math.min(mark.start.x, mark.end.x),
    y: Math.min(mark.start.y, mark.end.y),
    width: Math.max(1, Math.abs(mark.end.x - mark.start.x)),
    height: Math.max(1, Math.abs(mark.end.y - mark.start.y)),
  };
}
export function arrowHead({ start, end }: Mark, size: number) {
  const angle = Math.atan2(end.y - start.y, end.x - start.x);
  return [-0.5, 0.5].map((a) => ({ x: end.x - size * Math.cos(angle + a), y: end.y - size * Math.sin(angle + a) }));
}

export type FrameRect = Point & { width: number; height: number };
type Target = FrameRect & { name: string };
export type Snapshot = { image: string; width: number; height: number; targets: Target[] };
export function finishMark(draft: Mark, end: Point, targets: Target[]): Mark | null {
  const { tool, start } = draft;
  if (Math.hypot(end.x - start.x, end.y - start.y) >= 6) return { ...draft, end, label: tool === "Point" ? "Selected area" : undefined };
  if (tool !== "Point") return null;
  const target = targets
    .filter((r) => end.x >= r.x && end.y >= r.y && end.x <= r.x + r.width && end.y <= r.y + r.height)
    .sort((a, b) => a.width * a.height - b.width * b.height)[0];
  if (target)
    return { tool, start: { x: target.x, y: target.y }, end: { x: target.x + target.width, y: target.y + target.height }, label: redact(target.name) };
  return { tool, start: { x: end.x - 5, y: end.y - 5 }, end: { x: end.x + 5, y: end.y + 5 }, label: "Selected point" };
}
