// Both clients review the same redacted text and send exactly the selected sections.
export const evidenceNames = ["Screenshot", "Location", "Recent actions", "System details", "App log", "Daemon log", "Agent log", "Error shown"] as const;
export type EvidenceName = (typeof evidenceNames)[number];
export type Evidence = Partial<Record<EvidenceName, string>>;
export type PublicDraft = { title: string; body: string; duplicate?: number | null };
export type Posted = { url: string; warning?: string | null };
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
  return { drafts, screenshotNotice: String(reply.screenshot_notice ?? "") };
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
  const body = [draft.body, ...parts].join("\n\n");
  return run(["feedback", "post", JSON.stringify({ ...draft, body, image })]) as Promise<Posted>;
}

type Code = { code: string; url: string };
type Publication = {
  drafts: PublicDraft[];
  evidence: Evidence;
  included: EvidenceName[];
  png: string | null;
  posted: Posted[];
  onPosted: (posted: Posted[]) => void;
  onCode: (code: Code | null) => void;
};
export async function publish(run: Runner, { drafts, evidence, included, png, posted, onPosted, onCode }: Publication) {
  if (!(await run(["feedback", "account"])).signed_in) {
    const auth = await run(["feedback", "sign-in"]);
    if (auth.state === "no-gh") throw new Error("Install the GitHub CLI on your computer, then try again.");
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
    done = [...done, result];
    onPosted(done);
  }
}

export const markTools = ["Point", "Arrow", "Box", "Note", "Hide"] as const;
export type Tool = (typeof markTools)[number];
export type Point = { x: number; y: number };
export type Mark = { tool: Tool; start: Point; end: Point; label?: string };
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
