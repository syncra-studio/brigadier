// Unified diff renderer shared by the phone's local Changes and hosted PR files.
import { Fragment, type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { type CommentRange, newComment } from "../../../app/shared/chips";
import { failure } from "../../../app/shared/session/run";
import { plural } from "../../../app/shared/words";
import { forMac } from "../compose/state";
import { CommentBox, CommentNote } from "../sheets/Comments";
import { color, mono, space } from "../theme";
type Hunk = { id: string; header: string; lines?: string[] };

type Line = { mark: " " | "-" | "+"; number: number; line: string } | { gap: number };
type Side = "additions" | "deletions";

/** The engine's unified look: numbered lines, a changed one tinted with a bar at its start, and the unchanged lines
 * between hunks as "N unmodified lines", as its line-info separators. Under a line, its comments and the box. */
/** `notes`: what else shows under a line, by `side:line`, as a hosted PR's review threads. */
export function Diff({ id, path, before, after, hunks, patch, notes, onComment }: { id: string; path: string; before: string; after: string; hunks: Hunk[]; patch?: string; notes?: Map<string, ReactNode[]>; onComment?: (range: CommentRange, text: string) => Promise<string | null> }) {
  const { chips } = forMac();
  const waiting = useSyncExternalStore(chips.chips.subscribe, () => chips.of(id));
  const comments = (onComment ? [] : waiting).flatMap((chip) => (chip.kind === "comment" && chip.on === "review" && chip.comment.path === path ? [chip.comment] : []));
  const kept = onComment ? undefined : chips.writing.get(id);
  const [box, setRange] = useState<CommentRange | null>(kept?.path === path ? kept.range : null);
  const setBox = (range: CommentRange | null) => {
    setRange(range);
    if (onComment) return;
    if (range) chips.writing.set(id, { path, range, text: chips.writing.get(id)?.text ?? "" });
    else chips.writing.delete(id);
  };
  // A second tap on the box's side takes in the lines between; one on the other side starts there.
  const pick = (side: Side, number: number) => setBox(box && box.side === side ? { start: box.start, end: number, side } : { start: number, end: number, side });
  const [low, high] = box ? [Math.min(box.start, box.end), Math.max(box.start, box.end)] : [0, 0];
  const submit = async (text: string) => {
    const sent = box!;
    if (onComment) {
      const error = await onComment(sent, text);
      if (!error) setRange((now) => now === sent ? null : now);
      return error;
    }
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
  const { lines, digits } = useMemo(() => {
    const old = before.split("\n");
    const now = after.split("\n");
    const built: Line[] = [];
    let shown = 0; // the new side's last line drawn
    // Render patch lines directly when available instead of running O(N*M) LCS DP.
    if (patch) {
      let [o, n] = [0, 0];
      let inHunk = false;
      for (const raw of patch.split("\n")) {
        const hdr = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
        if (hdr) {
          const [, a = "1", , c = "1", d = "1"] = hdr;
          const start = +d === 0 ? +c : +c - 1;
          if (start > shown) built.push({ gap: start - shown });
          [o, n] = [+a, +c];
          shown = start + +d;
          inHunk = true;
          continue;
        }
        if (!inHunk || raw.startsWith("\\")) continue;
        const ch = raw[0];
        if (ch === "+" || ch === "-" || ch === " ") {
          built.push({ mark: ch, line: raw.slice(1), number: ch === "-" ? o : n });
          if (ch !== "+") o++;
          if (ch !== "-") n++;
        }
      }
    } else {
      for (const hunk of hunks) {
        const [, a = "1", b = "1", c = "1", d = "1"] = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.header) ?? [];
        // A hunk with no new lines sits after its start line, not on it.
        const start = +d === 0 ? +c : +c - 1;
        if (start > shown) built.push({ gap: start - shown });
        let [o, n] = [+a, +c];
        if (hunk.lines) {
          for (const raw of hunk.lines) {
            if (raw.startsWith("\\")) continue;
            const ch = raw[0];
            if (ch === "+" || ch === "-" || ch === " ") {
              built.push({ mark: ch, line: raw.slice(1), number: ch === "-" ? o : n });
              if (ch !== "+") o++;
              if (ch !== "-") n++;
            }
          }
        } else {
          for (const [mark, line] of lineDiff(old.slice(+a - 1, +a - 1 + +b), now.slice(+c - 1, +c - 1 + +d))) {
            // Unified shows one number: a removed line's old one, any other's new one.
            built.push({ mark, line, number: mark === "-" ? o : n });
            if (mark !== "+") o++;
            if (mark !== "-") n++;
          }
        }
        shown = start + +d;
      }
    }
    const total = after === "" ? 0 : after.endsWith("\n") ? now.length - 1 : now.length;
    if (total > shown) built.push({ gap: total - shown });
    return { lines: built, digits: String(Math.max(old.length, now.length)).length };
  }, [before, after, hunks, patch]);
  const commentsByLine = useMemo(() => {
    const map = new Map<string, (typeof comments)[number][]>();
    for (const c of comments) {
      const k = `${c.side}:${c.end}`;
      const list = map.get(k);
      if (list) list.push(c);
      else map.set(k, [c]);
    }
    return map;
  }, [comments]);
  const [limit, setLimit] = useState(1200);
  const shownLines = lines.length > limit ? lines.slice(0, limit) : lines;
  return (
    <ScrollView horizontal style={st.surface} contentContainerStyle={st.diffScroll} keyboardShouldPersistTaps="handled">
      <View style={st.diff}>
        {shownLines.map((each, at) => {
          if ("gap" in each) {
            return (
              <View key={at} style={[st.separator, at === 0 && { marginTop: 0 }, at === lines.length - 1 && { marginBottom: 0 }]}>
                <Text style={st.separatorText}>{plural(each.gap, "unmodified line")}</Text>
              </View>
            );
          }
          const side: Side = each.mark === "-" ? "deletions" : "additions";
          const picked = box?.side === side && each.number >= low && each.number <= high;
          const lineComments = commentsByLine.get(`${side}:${each.number}`);
          return (
            <Fragment key={at}>
              <Pressable accessibilityRole="button" accessibilityHint={COMMENT_HINT} onPress={() => pick(side, each.number)} style={[st.line, each.mark !== " " && { backgroundColor: each.mark === "+" ? color.diffAdded : color.diffRemoved }, picked && { backgroundColor: color.fillActive }]}>
                {each.mark !== " " ? <View style={[st.indicator, { backgroundColor: each.mark === "+" ? color.success : color.destructive }]} /> : null}
                <Text style={[st.code, st.number]}>{String(each.number).padStart(digits)}</Text>
                <Text style={[st.code, st.content]}>{each.line}</Text>
              </Pressable>
              {lineComments?.map((comment) => <CommentNote key={comment.id} comment={comment} onRemove={() => chips.drop(id, [comment.id])} />)}
              {notes?.get(`${side}:${each.number}`)}
              {box && box.side === side && high === each.number ? (
                <CommentBox key={`${low}-${high}`} start={low} end={high} initial={kept?.path === path ? kept.text : ""} onText={(text) => !onComment && box && chips.writing.set(id, { path, range: box, text })} onCancel={() => setBox(null)} onSubmit={submit} />
              ) : null}
            </Fragment>
          );
        })}
        {lines.length > limit ? (
          <Pressable accessibilityRole="button" onPress={() => setLimit((n) => n + 1200)} style={st.separator}>
            <Text style={[st.separatorText, { color: color.link }]}>Show {Math.min(1200, lines.length - limit)} more lines ({lines.length - limit} remaining)</Text>
          </Pressable>
        ) : null}
      </View>
    </ScrollView>
  );
}

const COMMENT_HINT = "Comment on this line, or take it into the comment open";

const st = StyleSheet.create({
  // The diff on a rounded dark card of its own.
  surface: { borderRadius: 12, backgroundColor: color.background },
  diffScroll: { flexGrow: 1 },
  diff: { flexGrow: 1, paddingVertical: space(2) },
  separator: { justifyContent: "center", height: space(8), marginVertical: space(2), paddingHorizontal: space(4), backgroundColor: color.fillSubtle },
  separatorText: { fontSize: 13, color: color.mutedForeground },
  line: { flexDirection: "row" },
  indicator: { position: "absolute", left: 0, top: 0, bottom: 0, width: space(1) },
  code: { fontSize: 13, lineHeight: 20, fontFamily: mono },
  number: { color: color.mutedForeground, paddingStart: space(4), paddingEnd: space(2) },
  content: { color: color.foreground, paddingEnd: space(4) },
});

/** A hunk's lines kept, removed or added: the longest run its two sides share, as git cut it from the same two. */
export function lineDiff(old: string[], now: string[]): [" " | "-" | "+", string][] {
  // Cap DP work so huge hunks never block the mobile JS thread past a frame.
  if (old.length * now.length > 250_000) return [...old.map((line): ["-", string] => ["-", line]), ...now.map((line): ["+", string] => ["+", line])];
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
