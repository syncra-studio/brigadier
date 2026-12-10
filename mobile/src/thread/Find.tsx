// Find in the conversation [D470], the desktop's thread/find.tsx in touch form: from the ⋯ menu, a bar where the
// composer was (as Safari's find on page), the field, "2 / 7 results", ‹ › and Done. It finds, case aside, in the
// words of each row the thread holds (find-text.ts `words`, the fields Rust's `thread/find.rs` searches) and, through
// Rust's count, in the older rows not loaded yet; going to one loads older pages until it is in, opens the fold or
// group that holds it, and brings its row to the middle.
// shortcut: no wash over the matched words in a row, only the row brought into view; add marks when the rows' text can take them.
import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Session } from "../../../app/shared/thread";
import { store } from "../../../app/shared/store";
import { ChevronLeft, ChevronRight } from "../../../app/ui/src/icons";
import { Search } from "../../../app/ui/src/icons/tab";
import { findLabel, lower, MAX_RESULTS, positions, words } from "../../../app/ui/src/thread/find-text";
import { DialogButton } from "../Button";
import { Glass } from "../Glass";
import { haptic } from "../haptics";
import { Input } from "../kit";
import { ask } from "../link";
import { older } from "../mac/mac";
import { color, space, touch } from "../theme";

/** The session whose find bar is open. */
export const finding = store<string | null>(null);
/** A row find goes to: the thread's list opens what holds it and brings it into view. */
export const findGoTo = store<{ id: string; item: string; turn?: string; at: number } | null>(null);

/** A match: in a row held (`item`), or one of `n`'s in the rows not loaded. */
type Hit = { item: string; turn?: string } | { n: number; item?: undefined };

export function FindBar({ id, session }: { id: string; session: Session }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(-1);
  const [older$, setOlder] = useState<{ needle: string; matches: { n: number; count: number }[]; more: boolean } | "searching" | "failed" | null>(null);
  // An older match being loaded, by its row's `n`.
  const [loading, setLoading] = useState<number | null>(null);
  const needle = lower(query.trim());
  const before = session.before ?? null;
  // Rust counts the rows older than those held: a page that came in since is counted here instead.
  useEffect(() => {
    setOlder(null);
    if (!needle || before === null) return;
    let live = true;
    const wait = setTimeout(() => {
      setOlder("searching");
      try {
        ask({ op: "thread_find", session: id, before, query: needle, limit: MAX_RESULTS }).then(
          (reply) => live && setOlder(reply.ok ? { needle, matches: reply.matches ?? [], more: Boolean(reply.more) } : "failed"),
          () => live && setOlder("failed"),
        );
      } catch {
        setOlder("failed");
      }
    }, 150);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [id, needle]);
  const hits = useMemo(() => {
    if (!needle) return { all: [] as Hit[], more: false };
    const held: Hit[] = [];
    for (const item of session.items) for (const _ of positions(words(item), needle)) held.push({ item: item.id, turn: item.turnId });
    const away: Hit[] = typeof older$ === "object" && older$?.needle === needle ? older$.matches.filter((each) => before === null || each.n < before).flatMap((each) => Array.from({ length: each.count }, () => ({ n: each.n }))) : [];
    const all = [...away, ...held];
    return { all: all.slice(-MAX_RESULTS), more: all.length > MAX_RESULTS || (typeof older$ === "object" && Boolean(older$?.more)) };
  }, [session.items, needle, older$, before]);
  // New words go to the newest match.
  useEffect(() => setActive(hits.all.length - 1), [needle, hits.all.length]);
  const go = (hit: Hit | undefined) => {
    if (!hit) return;
    if (hit.item !== undefined) return findGoTo.set({ id, item: hit.item, turn: hit.turn, at: Date.now() });
    setLoading(hit.n);
  };
  // An older match: pages load till its row is held, then it is gone to.
  useEffect(() => {
    if (loading === null) return;
    const item = session.items.find((each) => each.n === loading);
    if (item) {
      setLoading(null);
      return findGoTo.set({ id, item: item.id, turn: item.turnId, at: Date.now() });
    }
    if (before === null) return setLoading(null);
    // Each page in asks the next. Nothing sent (offline) clears the line now; a page refused or never answered, after a while.
    if (!older()) return setLoading(null);
    const stop = setTimeout(() => setLoading(null), 10_000);
    return () => clearTimeout(stop);
  }, [loading, before]);
  const step = (by: 1 | -1) => {
    const count = hits.all.length;
    if (count === 0) return;
    haptic.select();
    const next = (active + by + count) % count;
    setActive(next);
    go(hits.all[next]);
  };
  const label = needle ? findLabel(Math.max(0, active), hits.all.length, hits.more) : null;
  const note = older$ === "searching" ? "Searching older…" : older$ === "failed" ? "Older not searched" : loading !== null ? "Loading…" : null;
  const none = hits.all.length === 0;
  return (
    // The composer's bottom: the home indicator's inset, which the keyboard's lift takes back, so 8 over the keyboard.
    <SafeAreaView edges={{ bottom: "maximum" }} style={st.wrap}>
      <Glass style={st.bar}>
        <Input
          bare
          icon={<Search width={17} height={17} color={color.mutedForeground} />}
          autoFocus
          value={query}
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
        <Pressable accessibilityRole="button" accessibilityLabel="Previous result" disabled={none} onPress={() => step(-1)} style={st.icon}>
          <ChevronLeft width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="Next result" disabled={none} onPress={() => step(1)} style={st.icon}>
          <ChevronRight width={17} height={17} color={none ? color.placeholder : color.foreground} />
        </Pressable>
      </Glass>
      <DialogButton title="Done" variant="link-blue" size="lg" onPress={() => finding.set(null)} />
    </SafeAreaView>
  );
}

const st = StyleSheet.create({
  wrap: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingTop: space(2), paddingBottom: space(2) },
  bar: { flex: 1, flexDirection: "row", alignItems: "center", gap: space(1.5), minHeight: touch, borderRadius: 999, paddingStart: space(3.5), paddingEnd: space(1), overflow: "hidden" },
  field: { flex: 1, minWidth: 0 },
  count: { flexShrink: 0, maxWidth: "45%", fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  icon: { width: 36, height: touch, alignItems: "center", justifyContent: "center" },
});
