// Both clients review the same redacted text and send exactly the selected sections.
export const evidenceNames = ["Screenshot", "Location", "Recent actions", "System details", "App log", "Daemon log", "Agent log", "Error shown"] as const;
export type EvidenceName = (typeof evidenceNames)[number];
export type Evidence = Partial<Record<EvidenceName, string>>;
export type PublicDraft = { title: string; body: string; duplicate?: number | null; duplicate_title?: string | null; duplicate_url?: string | null };
export type Posted = { url: string; warning?: string | null; browser?: boolean; text?: string | null };
export type Runner = (args: string[]) => Promise<Record<string, any>>;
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
export async function prepare(run: Runner, title: string, body: string, screenshot: boolean) {
  const reply = await run(["feedback", "prepare", JSON.stringify({ title: redact(title), body: redact(body), screenshot })]);
  const drafts: PublicDraft[] = reply.drafts.map((d: PublicDraft) => ({ ...d, title: redact(d.title), body: redact(d.body) }));
  return { drafts, browserAttachment: reply.browser_attachment === true, screenshotNotice: String(reply.screenshot_notice ?? "") };
}
export function publicSections(evidence: Evidence, included: readonly EvidenceName[]) {
  return evidenceNames.flatMap((name) => (name !== "Screenshot" && included.includes(name) && evidence[name] ? [{ name, text: redact(evidence[name]!) }] : []));
}
function postReport(run: Runner, draft: PublicDraft, evidence: Evidence, included: readonly EvidenceName[], png: string | null) {
  const parts = publicSections(evidence, included).map(({ name, text }) => {
    const fence = "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
    return `### ${name}\n\n${fence}\n${text}\n${fence}`;
  });
  const image = included.includes("Screenshot") ? png : null;
  const reviewed = [draft.body, ...parts];
  return run(["feedback", "post", JSON.stringify({ ...draft, body: reviewed.join("\n\n"), parts: reviewed, image })]) as Promise<Posted>;
}

/** Where a note is: written, on its way (`words` say which step), asking, or done. Both apps' feedback flow. */
export type Phase =
  | { at: "write" }
  | { at: "busy"; words: string }
  | { at: "duplicate"; draft: PublicDraft }
  | { at: "signin"; code: string; url: string }
  | { at: "handoff"; posted: Posted; duplicate?: number | null }
  | { at: "sent"; url: string; title: string; added: boolean }
  | { at: "error"; why: string; withoutShot?: boolean }
  | { at: "offline" };
export const WRITE: Phase = { at: "write" };
/** On its way: hiding the form doesn't stop it, and opening it again shows where it is. */
export const going = (phase: Phase) => phase.at === "busy" || phase.at === "signin" || phase.at === "offline";
/** The primary button's words: a likely duplicate's choice, a retry (without the screenshot when it was the trouble), else Send. */
export const sendWords = (phase: Phase, add: boolean) =>
  phase.at === "duplicate" ? (add ? `Add to #${phase.draft.duplicate}` : "Post as new") : phase.at === "error" ? (phase.withoutShot ? "Send without screenshot" : "Try again") : "Send";
/** A failed send: whether leaving the screenshot out may get it through. */
export const shotFailed = (why: string, shot: boolean) => shot && /screenshot/i.test(why);
/** The draft to post once its duplicate is chosen: added to it, or posted as new. */
export const chosenDraft = (draft: PublicDraft, add: boolean): PublicDraft => ({ ...draft, duplicate: add ? draft.duplicate : null });
/** The words of a posted note. */
export const sentPhase = (url: string, draft: PublicDraft): Phase => ({ at: "sent", url, title: draft.duplicate_title || draft.title, added: !!draft.duplicate });
export const issueOf = (url: string) => /\/issues\/(\d+)/.exec(url)?.[1] ?? "";
/** Where the report is: the screen, then the last Point mark's element. */
export const whereOf = (where: string, marks: readonly Mark[]) => [where, marks.filter((m) => m.tool === "Point").at(-1)?.label].filter(Boolean).join(" › ");

export function browserNotice(drafts: PublicDraft[]) {
  if (drafts.every((d) => d.duplicate)) return "Post opens the existing issue and copies your comment. Then copy the picture here.";
  if (drafts.some((d) => d.duplicate)) return "Post opens each report on GitHub and helps you paste its text and picture.";
  return "Post opens a filled-in issue on GitHub and copies your picture to paste.";
}

export function handoffMessage(result: Posted, duplicate?: number | null, picture = true) {
  if (!picture) return !result.text ? "Check the issue on GitHub, then submit it." : duplicate ? "Comment copied. Paste it on GitHub, then submit the comment." : "The report was too long for a link. Its text is copied. Paste it into the issue, then submit it.";
  if (!result.text) return "Picture copied. Paste it into the issue on GitHub, then submit it.";
  if (duplicate) return "Comment copied. Paste it on GitHub, then return here to copy the picture. Paste the picture and submit the comment.";
  return "The report was too long for a link. Its text is copied. Paste it into the issue, then copy and paste the picture before submitting.";
}

type Code = { code: string; url: string };
type Publication = {
  drafts: PublicDraft[];
  evidence: Evidence;
  included: EvidenceName[];
  png: string | null;
  posted: Posted[];
  onPosted: (posted: Posted[]) => void;
  onBrowser: (result: Posted) => Promise<void>;
  onCode: (code: Code | null) => void;
};
export async function publish(run: Runner, { drafts, evidence, included, png, posted, onPosted, onCode, onBrowser }: Publication) {
  if (!(await run(["feedback", "account"])).signed_in) {
    const auth = await run(["feedback", "sign-in"]);
    // With no GitHub CLI, posting opens GitHub with the report filled in.
    if (auth.state === "code") {
      onCode({ code: auth.code, url: auth.url });
      try {
        await run(["feedback", "sign-in", "wait"]);
      } finally {
        onCode(null);
      }
    }
  }
  let done = posted;
  for (const draft of drafts.slice(posted.length)) {
    const result = await postReport(run, draft, evidence, included, png);
    if (result.browser) {
      if (!/^https:\/\/github\.com\/syncra-studio\/brigadier\/issues\/(?:new\?|[1-9]\d*(?:#|$))/.test(result.url))
        throw new Error("GitHub returned an unexpected issue link.");
      await onBrowser(result);
    }
    done = [...done, result];
    onPosted(done);
    if (result.browser) break; // Finish pasting this report before changing the clipboard for the next one.
  }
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
