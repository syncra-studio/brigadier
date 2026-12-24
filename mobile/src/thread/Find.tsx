// Find in the conversation [D470], the desktop's thread/find.tsx in touch form: from the ⋯ menu, a bar where the
// composer was (as Safari's find on page), the field, "2 / 7 results", ‹ › and Done. Rust counts what matches in every
// row, and the bar puts it in the order the list draws (app/shared/find.ts); typing goes to the first match from the
// view's top, never opening anything; a step goes to one in a closed fold or group by opening it, and to one not loaded
// by loading the turns around it, an island (mac.ts `jump`). The rows Rust finds matches in wash the words (`FindMarks`).
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Line } from "../../../app/shared/lines";
import type { Session } from "../../../app/shared/thread";
import { store } from "../../../app/shared/store";
import { ChevronLeft, ChevronRight } from "../../../app/ui/src/icons";
import { Search } from "../../../app/ui/src/icons/tab";
import { countOf, findInLines, FIND_NOTES, findLabel, type FindReply, type Found, keptAt, lower, NOTHING, positions, sameAway, unloadedAt, useThreadFind, withOlder } from "../../../app/shared/find";
import { DialogButton } from "../Button";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { Input, Reveal } from "../kit";
import { linkOf } from "../link";
import { Spinning } from "../Loader";
import { computers, jump, threadMacNow } from "../mac/mac";
import { color, space, touch } from "../theme";

/** The session whose find bar is open. */
export const finding = store<string | null>(null);
/** What each thread's list draws, by session (Thread.tsx): the session as drawn, its rows, and the row at the view's top. */
export const findRows = store<ReadonlyMap<string, { session: Session; lines: readonly Line[]; top: () => string | undefined }>>(new Map());
/** A row find goes to: the thread's list opens what holds it and brings it into view. */
export const findGoTo = store<{ id: string; item: string; turn?: string; at: number } | null>(null);

/** What the rows wash while the bar has a text: null with find off, so a row then does nothing for it. */
type Marks = {
  needle: string;
  /** The items Rust finds it in. */
  items: ReadonlySet<string>;
  /** The match gone to: its item, and which of that item's, from its last. */
  item?: string;
  back: number;
  /** Changes each time one is gone to; `opens`: by a step, which opens what hides it. */
  at: number;
  opens: boolean;
  /** The current one's colour, where not the chat's. */
  tint?: string;
};
export const FindMarks = createContext<Marks | null>(null);
const marking = store<{ id: string; marks: Marks } | null>(null);
/** Gives a thread's rows its find's marks. */
export function Marking({ id, children }: { id: string; children: ReactNode }) {
  const now = useSyncExternalStore(marking.subscribe, () => (marking.get()?.id === id ? marking.get()!.marks : null));
  return <FindMarks.Provider value={now}>{children}</FindMarks.Provider>;
}

/** What to wash in an item's words: `back`, the current match counted from the last (-1: none here). */
export type Wash = { needle: string; back: number; opens: boolean };
export function washOf(marks: Marks | null, item: string): Wash | null {
  return marks?.items.has(item) ? { needle: marks.needle, back: marks.item === item ? marks.back : -1, opens: marks.opens } : null;
}
export const useWash = (item: string) => washOf(useContext(FindMarks), item);
/** `wash` for each of an item's `texts`, in Rust's order, null for one with no match: the current one is in one of them. */
export function washEach(texts: readonly string[], wash: Wash | null): (Wash | null)[] {
  if (!wash) return texts.map(() => null);
  const counts = texts.map((text) => positions(lower(text), wash.needle).length);
  let [at, left] = [-1, wash.back];
  if (left >= 0) {
    for (at = texts.length - 1; at >= 0 && left >= counts[at]!; at--) left -= counts[at]!;
    // Rust counts words not drawn too (a link's target): the first drawn then stands for them.
    if (at < 0) [at, left] = [counts.findIndex((count) => count > 0), Infinity];
  }
  return counts.map((count, index) => (count ? { ...wash, back: index === at ? left : -1 } : null));
}

/** A match in a text. */
export type Hit = { from: number; to: number; current: boolean };
export function hitsIn(text: string, { needle, back }: Pick<Wash, "needle" | "back">): Hit[] {
  const found = positions(lower(text), needle);
  const at = back < 0 ? -1 : Math.max(0, found.length - 1 - back);
  return found.map((from, index) => ({ from, to: from + needle.length, current: index === at }));
}
/** `text`, which starts at `start` of what `hits` are in, with them washed. */
export function washHits(text: string, hits: readonly Hit[] | undefined, start = 0): ReactNode {
  const out: ReactNode[] = [];
  let at = 0;
  for (const { from, to, current } of hits ?? []) {
    if (from >= start + text.length) break;
    const [first, last] = [Math.max(at, from - start), Math.min(text.length, to - start)];
    if (first >= last) continue;
    if (first > at) out.push(text.slice(at, first));
    out.push(<Mark key={first} current={current}>{text.slice(first, last)}</Mark>);
    at = last;
  }
  return out.length ? [...out, text.slice(at)] : text;
}
export const washed = (text: string, wash: Wash | null | undefined) => (wash ? washHits(text, hitsIn(text, wash)) : text);

/** A found word; the current one brings itself into view, which its row alone may not in a long answer. */
export function Mark({ current, children }: { current: boolean; children: ReactNode }) {
  const tint = useContext(FindMarks)?.tint ?? color.findMatchActive;
  return <Text style={{ backgroundColor: current ? tint : color.findMatch }}>{current && <Here />}{children}</Text>;
}
// The last gone to: a row scrolled away and back draws its mark again, which must not pull the list to it.
let shown = 0;
/** A text inside a text can't be measured; a view in it can. */
function Here() {
  const reveal = useContext(Reveal);
  const at = useContext(FindMarks)?.at;
  const here = useRef<React.ComponentRef<typeof View>>(null);
  useEffect(() => {
    if (!at || at === shown || !here.current) return;
    shown = at;
    reveal?.(here.current);
  }, [at, reveal]);
  return <View ref={here} collapsable={false} style={st.here} />;
}

/** Counts up each time computer `pk` signs in again, so what was read before is read afresh; or by hand, its second. */
export type Again = readonly [number, () => void];
export function useAgain(pk: string): Again {
  const ready = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.ready ?? false);
  const [tick, setTick] = useState(0);
  const was = useRef(ready);
  useEffect(() => {
    if (ready && !was.current) setTick((n) => n + 1);
    was.current = ready;
  }, [ready]);
  return [tick, () => setTick((n) => n + 1)];
}

export function FindBar({ id, pk }: { id: string; pk: string }) {
  const rows = useSyncExternalStore(findRows.subscribe, () => findRows.get().get(id) ?? null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [went, setWent] = useState({ at: 0, opens: false });
  // A match not loaded being gone to: its row's `n` and which of its matches, from its last; `missed`: it couldn't load.
  const [loading, setLoading] = useState<{ n: number; back: number } | null>(null);
  const [missed, setMissed] = useState(false);
  const needle = lower(query);
  const items = rows?.session.items;
  const [before, after] = [rows?.session.before ?? null, rows?.session.after ?? null];
  const [again] = useAgain(pk);
  const ask = useCallback(async function ask(words: string, limit: number): Promise<FindReply> {
    const link = linkOf(pk);
    if (!(await link.ready())) return { ok: false };
    const reply = await link.ask({ op: "thread_find", session: id, before: Number.MAX_SAFE_INTEGER, query: words, limit });
    // Cut while it was asked: a quiet reconnect never shows, so this waits for it.
    if (reply.error === "closed") return ask(words, limit);
    return reply.ok ? { ok: true, matches: reply.matches ?? [], more: Boolean(reply.more) } : { ok: false };
    // `again`: a new sign-in asks afresh.
  }, [id, pk, again]);
  const { answer, state: asked } = useThreadFind(needle, ask, items);
  useEffect(() => setMissed(false), [answer]);
  const found = useMemo<Found>(() => {
    if (!rows || !needle) return NOTHING;
    return withOlder<never>(findInLines<never>(rows.lines, rows.session.items, needle, answer), answer, needle, before, after);
  }, [rows, needle, answer, before, after]);
  const hit = found.ranges[active - found.before];
  const [item, back] = [hit && (hit.item ?? hit.row), hit?.back ?? -1];
  // As one word, so a thread that only grows redraws no row for its marks.
  const matched = useMemo(() => {
    const numbers = new Set(answer?.matches.map((match) => match.n));
    return items?.flatMap((each) => (each.n !== undefined && numbers.has(each.n) ? [each.id] : [])).join("\n") ?? "";
  }, [answer, items]);
  useEffect(() => marking.set(needle && matched ? { id, marks: { needle, items: new Set(matched.split("\n")), item, back, ...went } } : null), [id, needle, matched, item, back, went]);
  useEffect(() => () => marking.set(null), []);
  const state = useRef({ found: NOTHING as Found, active: -1, needle: "", loading: null as { n: number; back: number } | null });
  const choose = (index: number) => {
    state.current.active = index;
    setActive(index);
  };
  const load = (next: { n: number; back: number } | null) => {
    state.current.loading = next;
    setLoading(next);
  };

  /** Match `index` is the one gone to; `opens` (a step) goes there, opening and loading what it must. */
  const goTo = (index: number, at: Found, opens: boolean) => {
    choose(index);
    if (index < at.before || index >= at.before + at.ranges.length) {
      const target = opens ? unloadedAt(at, index) : null;
      if (!target) return;
      if (threadMacNow() !== pk) return setMissed(true);
      load(target);
      jump(target.n, (ok) => !ok && state.current.loading === target && (load(null), setMissed(true)));
      // A row that never comes (not drawn when it does) clears the line after a while.
      setTimeout(() => state.current.loading === target && load(null), 10_000);
      return;
    }
    const hit = at.ranges[index - at.before]!;
    if (hit.folded && !opens) return;
    const item = hit.item ?? hit.row;
    const now = Date.now();
    setWent({ at: now, opens });
    findGoTo.set({ id, item, turn: rows?.session.items.find((each) => each.id === item)?.turnId, at: now });
  };

  // The thread changed under the bar, or the words did: new words go to the first match from the view's top; else the
  // match gone to stays, where it still is; one being loaded is gone to once its row is held.
  useEffect(() => {
    const { found: last, active: at, needle: was, loading: target } = state.current;
    state.current.found = found;
    state.current.needle = needle;
    const count = countOf(found);
    if (needle !== was) load(null);
    else if (target) {
      const item = rows?.session.items.find((each) => each.n === target.n)?.id;
      if (!item) return;
      load(null);
      const theirs = found.ranges.filter((hit) => hit.item === item);
      const hit = theirs[theirs.length - 1 - target.back] ?? theirs[0];
      return goTo(found.before + (hit ? found.ranges.indexOf(hit) : 0), found, true);
    }
    if (count === 0) return choose(-1);
    if (needle !== was || at < 0) {
      if (found.ranges.length === 0) return choose(found.after > 0 ? found.before : found.before - 1);
      const lines = rows?.lines ?? [];
      const top = Math.max(0, lines.findIndex((line) => line.id === rows?.top()));
      const place = new Map(lines.map((line, index) => [line.id, index]));
      const first = found.ranges.findIndex((hit) => (place.get(hit.row) ?? 0) >= top);
      return goTo(found.before + Math.max(0, first), found, false);
    }
    const kept = last.ranges[at - last.before];
    choose(keptAt(last, found, at, kept ? found.ranges.findIndex((hit) => sameAway(hit, kept)) : -1));
  }, [found]);

  /** The match after (`1`) or before (`-1`), round from the last to the first. */
  const step = (by: 1 | -1) => {
    const { found: at, active: index } = state.current;
    const count = countOf(at);
    if (count === 0) return;
    haptic.select();
    // The match typing went to is in the rows not loaded or a closed fold: this step goes there first.
    const current = at.ranges[index - at.before];
    const away = index >= 0 && (index < at.before || index >= at.before + at.ranges.length);
    if (away || current?.folded) goTo(index, at, true);
    else goTo((index + by + count) % count, at, true);
  };
  const count = countOf(found);
  const none = count === 0;
  // With every row held there is nothing older to speak of while Rust counts.
  const quiet = asked === "searching" && before === null && after === null;
  const older = missed ? "failed" : quiet ? null : asked;
  const label = needle && !(none && (quiet || older)) ? findLabel(Math.max(0, active), count, found.more, null, true) : null;
  return (
    // The composer's bottom: the home indicator's inset, which the keyboard's lift takes back, so 8 over the keyboard.
    <SafeAreaView edges={{ bottom: "maximum" }} style={st.wrap}>
      <FindField
        placeholder="Search chat…"
        label="Find in chat"
        previous="Previous result"
        next="Next result"
        count={label}
        busy={older === "searching" ? FIND_NOTES.searching : loading !== null ? "Loading…" : undefined}
        note={older === "failed" ? FIND_NOTES.failed : undefined}
        none={none}
        onChange={setQuery}
        onStep={step}
        onDone={() => finding.set(null)}
      />
    </SafeAreaView>
  );
}

/** A find bar's field with its count, ‹ › and Done: the chat's, and a file's in its sheet's foot. `busy`: what a spinner stands for, `note`: a line under the field, so neither takes the typed words' room. */
export function FindField({ placeholder, label, previous, next, count, busy, note, none, onChange, onStep, onDone }: { placeholder: string; label: string; previous: string; next: string; count: string | null; busy?: string; note?: string; none: boolean; onChange: (text: string) => void; onStep: (by: 1 | -1) => void; onDone: () => void }) {
  return (
    <>
      <Glass style={st.bar}>
        <View style={st.field}>
          <Input
            bare
            icon={<Search width={17} height={17} color={color.mutedForeground} />}
            autoFocus
            onChange={onChange}
            placeholder={placeholder}
            label={label}
            autoCorrect={false}
            autoCapitalize="none"
            spellCheck={false}
            returnKeyType="search"
            submitBehavior="submit"
            onSubmitEditing={() => onStep(1)}
          />
          {note ? <Text accessibilityLiveRegion="polite" style={st.note} numberOfLines={1}>{note}</Text> : null}
        </View>
        {busy ? <Spinning accessibilityLabel={busy} /> : null}
        {count !== null && <Text accessibilityLiveRegion="polite" style={st.count} numberOfLines={1}>{count}</Text>}
        <Pressable accessibilityRole="button" accessibilityLabel={previous} disabled={none} onPress={() => onStep(-1)} hitSlop={4} style={st.icon}>
          <ChevronLeft width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={next} disabled={none} onPress={() => onStep(1)} hitSlop={4} style={st.icon}>
          <ChevronRight width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
      </Glass>
      <Glass style={st.done}>
        <DialogButton title="Done" variant="link-blue" size="lg" onPress={onDone} />
      </Glass>
    </>
  );
}

const st = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingTop: space(2), paddingBottom: space(2) },
  bar: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1), minHeight: touch, borderRadius: 999, paddingStart: space(3), paddingEnd: space(1), overflow: "hidden" },
  field: { flex: 1, minWidth: 0 },
  done: { minHeight: touch, borderRadius: 999, paddingHorizontal: space(1), justifyContent: "center", overflow: "hidden" },
  count: { flexShrink: 0, maxWidth: "38%", fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  note: { fontSize: 13, color: color.mutedForeground, paddingBottom: space(2) },
  here: { width: StyleSheet.hairlineWidth, height: StyleSheet.hairlineWidth },
  icon: { width: 28, height: touch, alignItems: "center", justifyContent: "center" },
});
