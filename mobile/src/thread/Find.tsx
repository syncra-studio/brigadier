// Find in the conversation [D470], the desktop's thread/find.tsx in touch form: from the ⋯ menu, a bar where the
// composer was (as Safari's find on page), the field, "2 / 7 results", ‹ › and Done. It finds, case aside, in the rows
// the list draws, as the desktop does (app/shared/find.ts `findInLines`), and, through Rust's count, in the rows not
// loaded; typing goes to the first match from the view's top, never opening anything; a step goes to one in a closed
// fold or group by opening it, and to one not loaded by loading the turns around it, an island (mac.ts `jump`).
// shortcut: no wash over the matched words in a row, only the row brought into view; add marks when the rows' text can take them.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Line } from "../../../app/shared/lines";
import type { Session } from "../../../app/shared/thread";
import { store } from "../../../app/shared/store";
import { ChevronLeft, ChevronRight } from "../../../app/ui/src/icons";
import { Search } from "../../../app/ui/src/icons/tab";
import { countOf, findInLines, findLabel, type Found, keptAt, lower, MAX_RESULTS, NOTHING, type OlderFound, sameAway, unloadedAt, withOlder } from "../../../app/shared/find";
import { DialogButton } from "../Button";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { Input } from "../kit";
import { ask } from "../link";
import { jump } from "../mac/mac";
import { color, space, touch } from "../theme";

/** The session whose find bar is open. */
export const finding = store<string | null>(null);
/** What each thread's list draws, by session (Thread.tsx): the session as drawn, its rows, and the row at the view's top. */
export const findRows = store<ReadonlyMap<string, { session: Session; lines: readonly Line[]; top: () => string | undefined }>>(new Map());
/** A row find goes to: the thread's list opens what holds it and brings it into view. */
export const findGoTo = store<{ id: string; item: string; turn?: string; at: number } | null>(null);

export function FindBar({ id }: { id: string }) {
  const rows = useSyncExternalStore(findRows.subscribe, () => findRows.get().get(id) ?? null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [older$, setOlder] = useState<OlderFound | null>(null);
  const [olderState, setOlderState] = useState<"searching" | "failed" | null>(null);
  // A match not loaded being gone to: its row's `n` and which of its matches, from its last.
  const [loading, setLoading] = useState<{ n: number; back: number } | null>(null);
  const needle = lower(query);
  const [before, after] = [rows?.session.before ?? null, rows?.session.after ?? null];
  const unloaded = before !== null || after !== null;
  // Asked again once the rows change after an answer that couldn't come (a reconnect's snapshot, say).
  const [retry, setRetry] = useState(0);
  useEffect(() => void (olderState === "failed" && setRetry((n) => n + 1)), [rows?.session.items]);
  // Rust counts every row's, so its answer stays whole while the rows held move (a page, an island): the bar counts its own.
  useEffect(() => {
    if (!needle || !unloaded) return (setOlder(null), setOlderState(null));
    let live = true;
    // A text already counted refreshes quietly.
    if (older$?.needle !== needle) setOlderState("searching");
    const failed = () => live && setOlderState("failed");
    const wait = setTimeout(() => {
      try {
        ask({ op: "thread_find", session: id, before: Number.MAX_SAFE_INTEGER, query: needle, limit: MAX_RESULTS }).then((reply) => {
          if (!live) return;
          if (!reply.ok) return failed();
          setOlder({ needle, matches: reply.matches ?? [], more: Boolean(reply.more) });
          setOlderState(null);
        }, failed);
      } catch {
        failed();
      }
    }, 150);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [id, needle, unloaded, retry]);
  const found = useMemo<Found>(() => {
    if (!rows || !needle) return NOTHING;
    return withOlder<never>(findInLines<never>(rows.lines, rows.session.items, needle), older$, needle, before, after);
  }, [rows, needle, older$, before, after]);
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
      load(target);
      jump(target.n, (ok) => !ok && state.current.loading === target && (load(null), setOlderState("failed")));
      // A row that never comes (not drawn when it does) clears the line after a while.
      setTimeout(() => state.current.loading === target && load(null), 10_000);
      return;
    }
    const hit = at.ranges[index - at.before]!;
    if (hit.folded && !opens) return;
    const item = hit.item ?? hit.row;
    findGoTo.set({ id, item, turn: rows?.session.items.find((each) => each.id === item)?.turnId, at: Date.now() });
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
  const label = needle ? findLabel(Math.max(0, active), count, found.more, true) : null;
  const note = olderState === "searching" ? "Searching older…" : olderState === "failed" ? "Older not searched" : loading !== null ? "Loading…" : null;
  const none = count === 0;
  return (
    // The composer's bottom: the home indicator's inset, which the keyboard's lift takes back, so 8 over the keyboard.
    <SafeAreaView edges={{ bottom: "maximum" }} style={st.wrap}>
      <Glass style={st.bar}>
        <Input
          bare
          icon={<Search width={17} height={17} color={color.mutedForeground} />}
          autoFocus
          onChange={setQuery}
          placeholder="Search chat…"
          label="Find in chat"
          autoCorrect={false}
          autoCapitalize="none"
          spellCheck={false}
          returnKeyType="search"
          submitBehavior="submit"
          onSubmitEditing={() => step(1)}
          style={st.field}
        />
        {label !== null && (
          <Text accessibilityLiveRegion="polite" style={st.count} numberOfLines={1}>
            {label}
            {note ? ` · ${note}` : ""}
          </Text>
        )}
        <Pressable accessibilityRole="button" accessibilityLabel="Previous result" disabled={none} onPress={() => step(-1)} hitSlop={4} style={st.icon}>
          <ChevronLeft width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next result" disabled={none} onPress={() => step(1)} hitSlop={4} style={st.icon}>
          <ChevronRight width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
      </Glass>
      <Glass style={st.done}>
        <DialogButton title="Done" variant="link-blue" size="lg" onPress={() => finding.set(null)} />
      </Glass>
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingTop: space(2), paddingBottom: space(2) },
  bar: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1), minHeight: touch, borderRadius: 999, paddingStart: space(3), paddingEnd: space(1), overflow: "hidden" },
  field: { flex: 1, minWidth: 0 },
  done: { minHeight: touch, borderRadius: 999, paddingHorizontal: space(1), justifyContent: "center", overflow: "hidden" },
  count: { flexShrink: 0, maxWidth: "38%", fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  icon: { width: 28, height: touch, alignItems: "center", justifyContent: "center" },
});
