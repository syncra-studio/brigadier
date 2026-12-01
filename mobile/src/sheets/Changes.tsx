// The session's changes, as the desktop's Review tab draws them (review/review-tab.tsx, brief.tsx, file-section.tsx,
// hunks.tsx, engine.tsx) [D1035, D1036]: the scope menu over the brief and a scope's files with their counts, one
// opened to its diff. Rust sends each side whole and where its hunks sit; the lines of a hunk are matched here.
// A line tapped takes a comment to the agent (Comments.tsx). Phone-only: one file shows at a time, its header taking
// it back to the list; no Open in or diff options.
// And a file a reply names or Files opens, read whole (FileSheet, FileBody), as the desktop's preview tab.
import { Fragment, useEffect, useState, useSyncExternalStore } from "react";
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { type CommentRange, newComment } from "../../../app/shared/chips";
import { failure } from "../../../app/shared/session/run";
import { branchSince, couldntReadDiff, NO_TURN_WORDS, plural, REVIEW_SCOPES, REVIEW_WORDS } from "../../../app/shared/words";
import { ChevronDown, ChevronLeft, Dot, Spinner } from "../../../app/ui/src/icons";
import { FileIcon } from "../../../app/ui/src/icons/file-types";
import { Spin, usePulse } from "../compose/motion";
import { forMac } from "../compose/state";
import { baseName, IMAGE_FILE, macWord } from "../../../app/shared/files";
import { CodeBlock } from "../thread/Code";
import { forgetImage, ThreadImage } from "../thread/Image";
import { color, mono, radius, space, spacing, text, touch } from "../theme";
import { CommentBox, CommentNote } from "./Comments";
import { MenuSheet, Sheet, st as sheet } from "./Sheet";
import { Update } from "./Update";
import { isMac } from "../pair/pair";

type Scope = "last" | "uncommitted" | "branch";
export type File = { path: string; from: string | null; status: string; insertions: number; deletions: number; binary?: boolean };
type Review = { files: File[]; insertions: number; deletions: number; base?: string | null; none?: string; turn?: { before: string; after: string } };
type Hunk = { id: string; header: string };

const SCOPES: Scope[] = ["last", "uncommitted", "branch"];
// The scope menu's trigger, a finger's size round the desktop's h-control-xs.
const SLOP = (touch - spacing.controlXs) / 2;

/** `file`: one opened from the start (a sample screen). */
export function Changes({ id, file: opened, onClose }: { id: string; file?: File; onClose: () => void }) {
  const { run, chips } = forMac();
  const [scope, setScope] = useState<Scope>("last");
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [branch, setBranch] = useState<string | null>(null);
  const [file, setFile] = useState<File | null>(opened ?? null);
  const [picking, setPicking] = useState(false);
  // Bumped once Update ran: the review and an opened file are read again, the checkout may have moved.
  const [reads, setReads] = useState(0);
  useEffect(() => void run(["source", id, "status"]).then((reply) => reply.ok && setBranch(reply.git?.head?.branch ?? null)), [id]);
  // Its comments, as Rust has them now.
  useEffect(() => chips.load(id), [id]);
  useEffect(() => {
    let live = true;
    setReview(null);
    setError(null);
    void run(["source", id, "review", scope]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setError(failure(reply));
      setReview(reply.review);
      // After Update, an opened file as the new read has it, or the list if it's gone from it.
      if (reads > 0) setFile((now) => now && ((reply.review as Review).files.find((each) => each.path === now.path) ?? null));
    });
    return () => void (live = false);
  }, [id, scope, reads]);
  const label = (value: Scope) => (value === "branch" ? branchSince((scope === "branch" && review?.base) || null) : REVIEW_SCOPES[value]);
  const open = file && review;
  const brief = review && !review.none && (
    <View style={st.brief}>
      <Text style={st.briefText}>{plural(review.files.length, "file")} · <Counts {...review} /></Text>
    </View>
  );
  return (
    // One sheet throughout, its file's diff in place of the list: a sheet can't give way to another as it goes.
    <Sheet title="Changes" description={branch ? `On ${branch}` : undefined} onClose={onClose}>
      <Update id={id} onAsked={onClose} onUpdated={() => setReads((n) => n + 1)} />
      <View style={st.tab}>
        <View style={st.bar}>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: open ? undefined : picking }} hitSlop={SLOP} onPress={() => (open ? setFile(null) : setPicking(true))} style={({ pressed }) => [st.trigger, pressed && { backgroundColor: color.fill }]}>
            {open ? <ChevronLeft className="size-icon-xs text-muted-foreground" /> : null}
            <Text style={st.triggerText}>{open ? "All files" : label(scope)}</Text>
            {open ? null : <ChevronDown className="size-icon-xs text-muted-foreground" />}
          </Pressable>
        </View>
        {error ? <Text accessibilityRole="alert" style={[st.error, st.listError]}>{error}</Text> : null}
        {open ? (
          <>
            {brief}
            <FileView key={reads} id={id} scope={scope} review={review} file={file} onBack={() => setFile(null)} />
          </>
        ) : !review ? (
          !error && <ListLoading />
        ) : review.none ? (
          <Text accessibilityRole="summary" style={st.empty}>{NO_TURN_WORDS[review.none as keyof typeof NO_TURN_WORDS] ?? review.none}</Text>
        ) : (
          <>
            {brief}
            {review.files.length === 0 ? <Text style={st.none}>{REVIEW_WORDS.noChanges}</Text> : review.files.map((each) => <FileHeader key={each.path} file={each} open={false} onPress={() => setFile(each)} />)}
          </>
        )}
      </View>
      {picking ? (
        <MenuSheet onClose={() => setPicking(false)}>
          {SCOPES.map((value) => (
            <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: scope === value }} onPress={() => (setPicking(false), setScope(value))} style={({ pressed }) => [sheet.item, pressed && { backgroundColor: color.fill }]}>
              <Text style={sheet.itemText} numberOfLines={1}>{label(value)}</Text>
              {scope === value ? <Dot className="size-icon-md text-foreground" /> : null}
            </Pressable>
          ))}
        </MenuSheet>
      ) : null}
    </Sheet>
  );
}

/** "+3 −1", the desktop's Counts: mono, tabular, green and red, a zero dim. */
function Counts({ insertions, deletions }: { insertions: number; deletions: number }) {
  return (
    <Text style={st.counts}>
      <Text style={{ color: insertions === 0 ? color.mutedForeground : color.success }}>+{insertions}</Text>{" "}
      <Text style={{ color: deletions === 0 ? color.mutedForeground : color.destructive }}>−{deletions}</Text>
    </Text>
  );
}

/** A file's header, as FileSection's: its icon, path and counts; the click opens or folds its diff. */
function FileHeader({ file, open, onPress }: { file: File; open: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={onPress} style={({ pressed }) => [st.file, pressed && { backgroundColor: color.fill }]}>
      <FileIcon name={file.path} />
      <Text style={st.path} numberOfLines={1}>{file.from ? `${file.from} → ${file.path}` : file.path}</Text>
      {file.binary ? <Text style={st.binary}>{REVIEW_WORDS.binary}</Text> : <Counts {...file} />}
    </Pressable>
  );
}

/** Before the first list arrives: three file headers' worth of grey, pulsing. */
function ListLoading() {
  const pulse = usePulse();
  return (
    <View style={st.loading}>
      {[0, 1, 2].map((at) => <Animated.View key={at} style={[st.skeleton, { opacity: pulse }]} />)}
    </View>
  );
}

function FileView({ id, scope, review, file, onBack }: { id: string; scope: Scope; review: Review; file: File; onBack: () => void }) {
  const { run } = forMac();
  const [contents, setContents] = useState<{ before: string; after: string; hunks: Hunk[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const where = scope === "last" ? ["last", review.turn?.before ?? "", review.turn?.after ?? ""] : [scope];
    void run(["source", id, "review-file", ...where, file.path, ...(file.from ? [file.from] : [])]).then((reply) => {
      if (!reply.ok) return setError(failure(reply));
      if (reply.contents.error) return setError(String(reply.contents.error));
      setContents(reply.contents);
    });
  }, []);
  return (
    <>
      <FileHeader file={file} open onPress={onBack} />
      {file.binary ? (
        <Text style={st.muted}>{REVIEW_WORDS.binaryFile}</Text>
      ) : error ? (
        <Text accessibilityRole="alert" style={[st.muted, st.error]}>{couldntReadDiff(error)}</Text>
      ) : !contents ? (
        <View style={[st.muted, st.row]}>
          <Spin><Spinner className="size-icon-sm text-muted-foreground" /></Spin>
          <Text style={st.mutedText}>{REVIEW_WORDS.loading}</Text>
        </View>
      ) : contents.hunks.length === 0 ? (
        <Text style={st.muted}>{REVIEW_WORDS.noContentChanges}</Text>
      ) : (
        <Diff id={id} path={file.path} {...contents} />
      )}
    </>
  );
}

/** A file an answer names, read whole (FileBody) in a sheet of its own. */
export function FileSheet({ id, path, shut, onClose }: { id: string; path: string; shut?: boolean; onClose: () => void }) {
  return (
    <Sheet title={baseName(path)} description={path} onClose={onClose}>
      <FileBody id={id} path={path} shut={shut} />
    </Sheet>
  );
}

/** A checkout file read only as the Mac has it now: an image as its viewer shows it (`attach … view`, its copy in the
 * session's `viewed/`), any other its uncommitted side, whole, in the reply's code block. One `review-file` wouldn't
 * read as that same file (`shut`: a plain folder, a worker's edit folder) only says so. */
export function FileBody({ id, path, shut }: { id: string; path: string; shut?: boolean }) {
  const { run } = forMac();
  const [got, setGot] = useState<{ code?: string; image?: string; error?: string } | null>(shut ? { error: `This file opens only on the ${macWord(isMac())}.` } : null);
  useEffect(() => {
    if (shut) return;
    let live = true;
    const read = IMAGE_FILE.test(path)
      ? run(["attach", id, "view", path]).then((reply) => (reply.ok ? (forgetImage(id, reply.id), { image: String(reply.id) }) : { error: failure(reply) }))
      : run(["source", id, "review-file", "uncommitted", path]).then((reply) => (!reply.ok ? { error: failure(reply) } : reply.contents.error ? { error: String(reply.contents.error) } : { code: String(reply.contents.after) }));
    void read.then((next) => live && setGot(next));
    return () => void (live = false);
  }, [id, path, shut]);
  const name = baseName(path);
  return got?.image ? (
    <ThreadImage owner={id} attachment={got.image} label={path} style={st.image} whole />
  ) : got?.code !== undefined ? (
    <CodeBlock code={got.code.replace(/\n$/, "")} language={name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""} keep={`file:${path}`} live={false} />
  ) : got ? (
    <Text accessibilityRole="alert" style={st.error}>{got.error}</Text>
  ) : (
    <Spin><Spinner className="size-icon-sm text-muted-foreground" /></Spin>
  );
}

type Line = { mark: " " | "-" | "+"; number: number; line: string } | { gap: number };
type Side = "additions" | "deletions";

/** The engine's unified look: numbered lines, a changed one tinted with a bar at its start, and the unchanged lines
 * between hunks as "N unmodified lines", as its line-info separators. Under a line, its comments and the box. */
function Diff({ id, path, before, after, hunks }: { id: string; path: string; before: string; after: string; hunks: Hunk[] }) {
  const { chips } = forMac();
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id));
  const comments = waiting.flatMap((chip) => (chip.kind === "comment" && chip.on === "review" && chip.comment.path === path ? [chip.comment] : []));
  const kept = chips.writing.get(id);
  const [box, setRange] = useState<CommentRange | null>(kept?.path === path ? kept.range : null);
  const setBox = (range: CommentRange | null) => {
    setRange(range);
    if (range) chips.writing.set(id, { path, range, text: chips.writing.get(id)?.text ?? "" });
    else chips.writing.delete(id);
  };
  // A second tap on the box's side takes in the lines between; one on the other side starts there.
  const pick = (side: Side, number: number) => setBox(box && box.side === side ? { start: box.start, end: number, side } : { start: number, end: number, side });
  const [low, high] = box ? [Math.min(box.start, box.end), Math.max(box.start, box.end)] : [0, 0];
  const submit = async (text: string) => {
    const sent = box!;
    // The draft as sent: a box reopened and typed in meanwhile holds a newer one, which the reply leaves alone.
    const draft = chips.writing.get(id);
    const comment = newComment(path, sent, { before, after }, text);
    const reply = await chips.add(id, { kind: "comment", id: comment.id, on: "review", comment });
    if (!reply.ok) return failure(reply);
    // Only the box it came from closes: one picked since stays open.
    setRange((now) => (now === sent ? null : now));
    if (chips.writing.get(id) === draft) chips.writing.delete(id);
    return null;
  };
  const old = before.split("\n");
  const now = after.split("\n");
  const lines: Line[] = [];
  let shown = 0; // the new side's last line drawn
  for (const hunk of hunks) {
    const [, a = "1", b = "1", c = "1", d = "1"] = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header) ?? [];
    // A hunk with no new lines sits after its start line, not on it.
    const start = +d === 0 ? +c : +c - 1;
    if (start > shown) lines.push({ gap: start - shown });
    let [o, n] = [+a, +c];
    for (const [mark, line] of lineDiff(old.slice(+a - 1, +a - 1 + +b), now.slice(+c - 1, +c - 1 + +d))) {
      // Unified shows one number: a removed line's old one, any other's new one.
      lines.push({ mark, line, number: mark === "-" ? o : n });
      if (mark !== "+") o++;
      if (mark !== "-") n++;
    }
    shown = start + +d;
  }
  const total = after === "" ? 0 : after.endsWith("\n") ? now.length - 1 : now.length;
  if (total > shown) lines.push({ gap: total - shown });
  const digits = String(Math.max(old.length, now.length)).length;
  return (
    <ScrollView horizontal contentContainerStyle={st.diffScroll} keyboardShouldPersistTaps="handled">
      <View style={st.diff}>
        {lines.map((each, at) => {
          if ("gap" in each) {
            return (
              <View key={at} style={[st.separator, at === 0 && { marginTop: 0 }, at === lines.length - 1 && { marginBottom: 0 }]}>
                <Text style={st.separatorText}>{plural(each.gap, "unmodified line")}</Text>
              </View>
            );
          }
          const side: Side = each.mark === "-" ? "deletions" : "additions";
          const picked = box?.side === side && each.number >= low && each.number <= high;
          return (
            <Fragment key={at}>
              <Pressable accessibilityRole="button" accessibilityHint={COMMENT_HINT} onPress={() => pick(side, each.number)} style={[st.line, each.mark !== " " && { backgroundColor: each.mark === "+" ? color.diffAdded : color.diffRemoved }, picked && { backgroundColor: color.fillActive }]}>
                {each.mark !== " " ? <View style={[st.indicator, { backgroundColor: each.mark === "+" ? color.success : color.destructive }]} /> : null}
                <Text style={[st.code, st.number]}>{String(each.number).padStart(digits)}</Text>
                <Text style={[st.code, st.content]}>{each.line}</Text>
              </Pressable>
              {comments.filter((comment) => comment.side === side && comment.end === each.number).map((comment) => <CommentNote key={comment.id} comment={comment} onRemove={() => chips.drop(id, [comment.id])} />)}
              {box && box.side === side && high === each.number ? (
                <CommentBox key={`${low}-${high}`} start={low} end={high} initial={kept?.path === path ? kept.text : ""} onText={(text) => box && chips.writing.set(id, { path, range: box, text })} onCancel={() => setBox(null)} onSubmit={submit} />
              ) : null}
            </Fragment>
          );
        })}
      </View>
    </ScrollView>
  );
}

const COMMENT_HINT = "Comment on this line, or take it into the comment open";

const st = StyleSheet.create({
  // The tab's own background, out to the sheet's edges.
  tab: { marginHorizontal: -space(5), backgroundColor: color.background },
  bar: { flexDirection: "row", alignItems: "center", height: spacing.panelHeader, gap: space(1), paddingHorizontal: space(2), borderBottomWidth: 1, borderBottomColor: color.border },
  trigger: { flexDirection: "row", alignItems: "center", height: spacing.controlXs, gap: space(1), paddingHorizontal: space(1.5), borderRadius: radius.control },
  triggerText: { ...text.sm, color: color.mutedForeground },
  error: { ...text.sm, lineHeight: space(5.25), color: color.destructive },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.surface },
  listError: { paddingHorizontal: space(4), paddingVertical: space(3) },
  empty: { ...text.sm, color: color.quietForeground, paddingVertical: space(8), textAlign: "center" },
  brief: { gap: space(1), paddingHorizontal: space(3), paddingVertical: space(2.5), borderBottomWidth: 1, borderBottomColor: color.divider, backgroundColor: color.fillFaint },
  briefText: { ...text.xs, color: color.mutedForeground },
  none: { ...text.sm, color: color.mutedForeground, padding: space(4) },
  counts: { ...text.xs, fontFamily: mono, fontVariant: ["tabular-nums"], flexShrink: 0 },
  // A finger's height, past the desktop's h-control-lg.
  file: { flexDirection: "row", alignItems: "center", minHeight: touch, gap: space(2), paddingHorizontal: space(3), borderBottomWidth: 1, borderBottomColor: color.border, backgroundColor: color.background },
  path: { ...text.sm, color: color.foreground, flexShrink: 1 },
  binary: { ...text.xs, color: color.mutedForeground },
  loading: { gap: space(3), padding: space(3) },
  skeleton: { height: spacing.controlXs, width: "50%", borderRadius: radius.control, backgroundColor: color.muted },
  muted: { ...text.sm, color: color.mutedForeground, paddingHorizontal: space(3), paddingVertical: space(2) },
  row: { flexDirection: "row", alignItems: "center", gap: space(2) },
  mutedText: { ...text.sm, color: color.mutedForeground },
  diffScroll: { flexGrow: 1 },
  diff: { flexGrow: 1, paddingVertical: space(2) },
  separator: { justifyContent: "center", height: space(8), marginVertical: space(2), paddingHorizontal: space(2), backgroundColor: color.fillSubtle },
  separatorText: { ...text.xs, color: color.mutedForeground },
  line: { flexDirection: "row" },
  indicator: { position: "absolute", left: 0, top: 0, bottom: 0, width: space(1) },
  code: { ...text.diff, fontFamily: mono },
  number: { color: color.mutedForeground, paddingStart: space(4), paddingEnd: space(2) },
  content: { color: color.foreground, paddingEnd: space(3) },
});

/** A hunk's lines kept, removed or added: the longest run its two sides share, as git cut it from the same two. */
export function lineDiff(old: string[], now: string[]): [" " | "-" | "+", string][] {
  // shortcut: a hunk past a million line pairs shows its old lines, then its new ones; match them if one shows up.
  if (old.length * now.length > 1e6) return [...old.map((line): ["-", string] => ["-", line]), ...now.map((line): ["+", string] => ["+", line])];
  const n = old.length;
  const m = now.length;
  const longest = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) longest[i]![j] = old[i] === now[j] ? longest[i + 1]![j + 1]! + 1 : Math.max(longest[i + 1]![j]!, longest[i]![j + 1]!);
  const out: [" " | "-" | "+", string][] = [];
  let [i, j] = [0, 0];
  while (i < n && j < m) {
    if (old[i] === now[j]) out.push([" ", old[i++]!]), j++;
    else if (longest[i + 1]![j]! >= longest[i]![j + 1]!) out.push(["-", old[i++]!]);
    else out.push(["+", now[j++]!]);
  }
  while (i < n) out.push(["-", old[i++]!]);
  while (j < m) out.push(["+", now[j++]!]);
  return out;
}
