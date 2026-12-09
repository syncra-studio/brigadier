// A mockup's tab on the phone (desktop mockup/mockup.tsx, live.tsx), driving the computer's [phone-polish D66, D79]: iOS's
// glass sheet [D103], Gallery · Single · Review as the desktop's switch, a line saying where you are, More like and Use
// in Single. The Gallery holds every round; Single is one variant's live page at the Mac's width, swiped across to
// the next, with Annotate (a tap pins a note) and Try (the page takes touches; after the build, the real screen,
// mockup-rebuild D63). Notes, Send, Use, Ask again, Dismiss and End go to the computer as the desktop's do (mockup/act.ts).
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { confirm } from "../ask";
import { drawingNow, drawn, isDirection, listed, type MockupNote, ready as allIn, reviewRuns, reviewWords, shown as stays, stateWord, statusOf, stopped, type Variant, wentOn } from "../../../app/shared/mockup";
import { Check, X } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { newId } from "../compose/state";
import { glass } from "../Glass";
import { Input, Segmented } from "../kit";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { NO_NOTES, noteCount, useMockupTab } from "../mockup/act";
import { Frame, Picture, ASPECT } from "../mockup/Frame";
import { Gallery, type Rules } from "../mockup/Gallery";
import { sheet } from "./open";
import { Native, useReduceTransparency } from "./Sheet";

type View_ = { kind: "gallery" } | { kind: "one"; round: number; letter: string } | { kind: "review" };
type Mode = "annotate" | "try" | "none";

export function Mockup({ worker, onClose }: { worker: string; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const glassy = glass && !useReduceTransparency();
  const owner = sheet.get()?.id ?? "";
  const known = useSyncExternalStore(thread.subscribe, () => Boolean(thread.get()?.session?.mockups));
  const tab = useMockupTab(worker);
  const { mockup, notes } = tab;
  const [chosen, setChosen] = useState<View_ | null>(null);
  /** The direction round gone on from: its flow opens by itself once drawn, unless the user picked a view since. */
  const [going, setGoing] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("none");
  const [selected, setSelected] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const page = width - space(8);

  const rounds = (mockup?.rounds ?? []).map((r, i) => ({ ...r, variants: r.variants.map((v) => (dismissed.has(`${i}:${v.letter}`) ? { ...v, dismissed: true, closed: true } : v)) }));
  const newest = Math.max(0, rounds.length - 1);
  const lastDrawn = Math.max(0, rounds.findLastIndex((r) => r.variants.some(drawn)));
  const picked = mockup?.pick ?? null;
  const unsent = noteCount(notes);
  const noteRound = picked ? picked.round - 1 : notes.pins.length && notes.round ? Math.min(notes.round - 1, newest) : lastDrawn;
  const isStopped = stopped(mockup);
  const ended = mockup?.status.kind === "ended";
  const building = mockup?.status.kind === "building";
  const working = Boolean(mockup && !mockup.real && !picked && !ended);
  const canNote = Boolean(mockup) && !isStopped && !ended && tab.sending !== "sending";
  const changePins = (change: (pins: MockupNote[]) => MockupNote[]) => tab.onNotes({ ...notes, pins: change(notes.pins), round: noteRound + 1 });
  const rules: Rules = {
    picked: (r) => (picked ? { letter: r === picked.round - 1 ? picked.letter : "", built: Boolean(picked.built) || mockup?.status.kind === "built" } : null),
    stopped: isStopped,
    closable: (r, v) => working && r === newest && !v.dismissed,
    pins: (r) => (r === noteRound ? notes.pins : (rounds[r]?.sent ?? [])),
    asks: (r) => working && !isStopped && r === newest,
    fixing: (r) => Boolean(mockup && drawingNow(mockup, mockup.rounds[r])),
    onAgain: (r, letter) => tab.again(letter, r + 1),
    onAsk: mockup && !drawingNow(mockup, mockup.rounds[newest]) && tab.sending !== "sending" ? (r, letter) => void tab.send(r + 1, { draw: letter }) : undefined,
    onClose: (r, v) => close(r, v),
  };
  const takes = (r: number, v: Variant) => canNote && r === noteRound && drawn(v) && !v.dismissed && (!picked || v.letter === picked.letter);

  // One variant opens in Single, several in the Gallery, as the desktop's [mockup-rebuild D78].
  const settled = Math.max(0, rounds.findLastIndex((r) => r.variants.some((v) => drawn(v) || v.state === "failed")));
  const flowAt = going === null ? -1 : rounds.findLastIndex((r) => r.step === "flow" && r.from?.round === going + 1 && r.variants.some(drawn));
  const flowLetter = rounds[flowAt]?.variants.find(drawn)?.letter;
  const asked: View_ = chosen ?? (flowLetter ? { kind: "one", round: flowAt, letter: flowLetter } : mockup?.count === 1 ? { kind: "one", round: settled, letter: rounds[settled]?.variants.find(stays)?.letter ?? "A" } : { kind: "gallery" });
  const lost = (asked.kind === "review" && !mockup?.review) || (asked.kind === "one" && !rounds[asked.round]?.variants.some((v) => v.letter === asked.letter && stays(v)));
  const view: View_ = lost ? { kind: "gallery" } : asked;
  const single = (): Extract<View_, { kind: "one" }> => {
    const r = picked ? picked.round - 1 : lastDrawn;
    return { kind: "one", round: r, letter: picked?.letter ?? rounds[r]?.variants.find((v) => drawn(v) && !v.dismissed && stays(v))?.letter ?? rounds[r]?.variants.find(stays)?.letter ?? "A" };
  };
  const one = view.kind === "one" ? view : single();
  const open = rounds[one.round]?.variants.find((v) => v.letter === one.letter && stays(v));
  const canPick = Boolean(view.kind === "one" && open && working && !building && drawn(open) && !open.dismissed && one.round === lastDrawn && !wentOn(mockup, one.round));
  const more = canPick && Boolean(mockup && allIn(mockup)) && !isStopped && tab.sending !== "sending";
  const show = (next: View_) => {
    setChosen(next);
    setSelected(null);
    if (next.kind !== "one" && mode === "try") setMode("none");
  };

  /** A pin left empty goes as another is picked or the sheet moves on, as the desktop's note box closing. */
  const pick = (id: string | null) => {
    if (selected && selected !== id && !notes.pins.find((p) => p.id === selected)?.text.trim()) changePins((pins) => pins.filter((p) => p.id !== selected));
    setSelected(id);
  };
  const close = (r: number, v: Variant) => {
    const lastOne = rounds[r]!.variants.filter((each) => !each.dismissed).length === 1;
    const done = drawn(v) || v.state === "failed";
    void confirm({
      title: lastOne ? "End the mockup?" : done ? `Dismiss ${v.letter}?` : `Stop drawing ${v.letter}?`,
      body: lastOne ? `${v.letter} is its last variant. Its worker stops drawing.` : done ? "Its page and code are removed." : "Its worker stops drawing it, and what it made of it is removed.",
      confirm: lastOne ? "End mockup" : done ? "Dismiss" : "Stop drawing",
      destructive: true,
    }).then((ok) => {
      if (!ok) return;
      if (lastOne) return void tab.end().then((failed) => failed || onClose());
      const key = `${r}:${v.letter}`;
      setDismissed((now) => new Set(now).add(key));
      const next = rounds[r]?.variants.find((each) => each.letter !== v.letter && stays(each));
      if (view.kind === "one" && view.round === r && view.letter === v.letter && next) show({ kind: "one", round: r, letter: next.letter });
      void tab.dismiss(v.letter, r + 1).then((ok) => ok || setDismissed((now) => new Set([...now].filter((each) => each !== key))));
    });
  };
  const use = (letter: string, round: number) => {
    const others = (rounds[round]?.variants ?? []).filter((v) => v.letter !== letter && drawn(v) && !v.dismissed).map((v) => v.letter);
    // A direction draws its whole flow first, the others kept.
    const direction = isDirection(mockup, round);
    const words = [direction ? "Its worker draws the whole flow in it next; nothing is built yet." : others.length ? `${listed(others)} ${others.length === 1 ? "is" : "are"} dismissed.` : "", unsent ? `${unsent === 1 ? "1 unsent note goes" : `${unsent} unsent notes go`} with it.` : ""].filter(Boolean).join(" ");
    void confirm({ title: direction ? `Go with ${letter}'s direction?` : `Build ${letter} into the app?`, body: words || undefined, confirm: direction ? "Draw the flow" : `Build ${letter}` }).then((ok) => {
      if (!ok) return;
      // A direction's view goes on to its flow once drawn; a build's stays on the pick.
      if (direction) {
        setChosen(null);
        setSelected(null);
        setGoing(round);
      } else show({ kind: "one", round, letter });
      void tab.use(letter, round + 1);
    });
  };
  const end = () =>
    void confirm({ title: "End this mockup?", body: "Its worker stops drawing.", confirm: "End mockup", destructive: true }).then((ok) => ok && void tab.end().then((failed) => failed || onClose()));
  const discard = () =>
    void confirm({ title: unsent === 1 ? "Discard this note?" : `Discard ${unsent} notes?`, body: "They go without being sent.", confirm: "Discard", destructive: true }).then((ok) => ok && (setSelected(null), tab.onNotes({ ...NO_NOTES, round: noteRound + 1 })));

  const real = mode === "try" && open && picked && one.round === picked.round - 1 && open.letter === picked.letter && !building ? mockup?.real : null;
  const reviewing = mockup?.status.kind === "reviewing" && reviewRuns(mockup.review);
  const running = building || reviewing;
  // Ended (End, or a rewind to before it started, mockup-rebuild D107): its pictures stay to look back at, nothing more is asked.
  const where = !mockup
    ? null
    : running || ended
      ? statusOf(mockup)
      : view.kind === "one" && open
        ? [`${open.letter}${open.name ? ` · ${open.name}` : ""}`, `Round ${one.round + 1}`, stateWord(open, rules.picked(one.round), isStopped), real && `the real screen, ${URL.parse(real)?.host ?? real}`].filter(Boolean).join(" · ")
        : view.kind === "review" && mockup.review
          ? reviewWords(mockup.review)
          : statusOf(mockup);
  const pinned = notes.pins.find((p) => p.id === selected);
  const pins = rules.pins(one.round);
  const variants = (rounds[one.round]?.variants ?? []).filter(stays);
  const modes: Mode[] = view.kind === "review" || (view.kind === "one" && (!open || open.dismissed || ended)) ? [] : [...(canNote && (view.kind === "one" ? open && takes(one.round, open) : false) ? (["annotate"] as const) : []), ...(view.kind === "one" ? (["try"] as const) : [])];

  let body;
  if (!mockup) {
    body = <Middle words={known ? "No mockup here. Its worker was deleted, or hasn’t started drawing." : "Loading the mockup…"} />;
  } else if (mockup.older) {
    body = <Middle words="This mockup is from an older build. Ask Brigadier for a new one." />;
  } else if (isStopped && !rounds.some((r) => r.variants.some(drawn))) {
    body = <Middle words="The mockup worker stopped before drawing anything." action={<DialogButton title="Ask again" variant="secondary" size="sm" onPress={onClose} />} />;
  } else if (view.kind === "review" && mockup.review) {
    const review = mockup.review;
    body = (
      <View style={{ gap: space(3), paddingHorizontal: space(4) }}>
        <Text style={st.line}>{reviewWords(review)}</Text>
        {review.page?.id && mockup.lead === owner ? <DialogButton title="Open its page" variant="secondary" size="sm" onPress={() => sheet.set({ id: owner, kind: "screen", tab: review.page!.id! })} /> : <Text style={st.muted}>{!review.page ? "The reviewer hasn’t opened the screen yet." : mockup.lead !== owner ? "Its page is in the lead’s chat." : "Its page closed as the review ended."}</Text>}
        {review.items.map((item, i) => (
          <View key={i} style={st.finding}>
            {item.fixed ? <Check width={14} height={14} color={color.success} /> : <X width={14} height={14} color={color.mutedForeground} />}
            <Text style={[st.muted, { color: item.fixed ? color.success : color.mutedForeground }]}>{item.fixed ? "Fixed" : "Rejected"}</Text>
            <Text style={[st.line, { flex: 1 }]}>{item.text}{item.why ? ` · ${item.why}` : ""}</Text>
          </View>
        ))}
      </View>
    );
  } else if (view.kind === "one") {
    body = (
      <ScrollView
        key={one.round}
        horizontal
        pagingEnabled
        scrollEnabled={mode === "none"}
        showsHorizontalScrollIndicator={false}
        contentOffset={{ x: Math.max(0, variants.findIndex((v) => v.letter === one.letter)) * width, y: 0 }}
        onMomentumScrollEnd={(e) => {
          const next = variants[Math.round(e.nativeEvent.contentOffset.x / width)];
          if (next && next.letter !== one.letter) show({ kind: "one", round: one.round, letter: next.letter });
        }}
      >
        {variants.map((v) => (
          <View key={v.letter} style={{ width, paddingHorizontal: space(4) }}>
            {v.letter === open?.letter ? (
              <Frame
                worker={worker}
                url={v.dismissed || ended ? null : (real ?? v.url ?? null)}
                picture={v.state === "failed" ? null : (v.checked?.shot ?? v.shot ?? null)}
                label={v.name ? `${v.letter} · ${v.name}` : v.letter}
                pins={pins.filter((p) => p.variant === v.letter)}
                number={(p) => pins.indexOf(p) + 1}
                pointing={mode === "annotate" && takes(one.round, v)}
                trying={mode === "try"}
                selected={selected}
                onDrop={(at) => {
                  const id = newId();
                  changePins((all) => [...all.filter((p) => p.id !== selected || p.text.trim()), { id, variant: v.letter, x: at.x, y: at.y, text: "" }]);
                  setSelected(id);
                }}
                onSelect={pick}
                onRetry={() => tab.recheck(v.letter, one.round + 1)}
              />
            ) : (
              <Picture shot={v.checked?.shot ?? v.shot ?? null} label={v.letter} style={{ width: page, height: page * ASPECT, borderRadius: radius.control }} />
            )}
          </View>
        ))}
      </ScrollView>
    );
  } else {
    body = <Gallery rounds={rounds} rules={rules} onOpen={(round, letter) => show({ kind: "one", round, letter })} />;
  }

  return (
    <Native fade fill={glassy ? undefined : color.background} rest={height * 0.92} onClose={onClose}>
      <ScrollView contentContainerStyle={st.page} keyboardShouldPersistTaps="handled">
        <View style={st.head}>
          <Text accessibilityRole="header" style={st.title} numberOfLines={2}>{mockup?.title ?? "Mockup"}</Text>
          {where ? <Text accessibilityRole="text" style={st.muted} numberOfLines={2}>{where}</Text> : null}
          {mockup && !mockup.older ? (
            <Segmented
              label="View"
              value={view.kind}
              options={[{ value: "gallery", label: "Gallery" }, { value: "one", label: "Single" }, ...(mockup.review ? [{ value: "review" as const, label: "Review" }] : [])]}
              onChange={(kind) => show(kind === "one" ? single() : { kind })}
            />
          ) : null}
          <View style={st.actions}>
            {mockup?.status.kind === "built" ? <Text style={[st.muted, { color: color.success }]}>Built into the app</Text> : null}
            {isStopped ? <DialogButton title="Ask again" variant="secondary" size="sm" onPress={onClose} /> : null}
            {open && more ? <DialogButton title={`More like ${open.letter}`} variant="soft" size="sm" onPress={() => (void tab.send(one.round + 1, { from: open.letter }), show({ kind: "gallery" }))} /> : null}
            {open && canPick ? <DialogButton title={`${isDirection(mockup, one.round) ? "Go with" : "Build"} ${open.letter}`} size="sm" Icon={Check} onPress={() => use(open.letter, one.round)} /> : null}
            {building ? <DialogButton title={statusOf(mockup!) ?? "Building…"} size="sm" busy /> : null}
          </View>
        </View>
        {body}
        {tab.error ? <View style={{ paddingHorizontal: space(4) }}><ErrorLine error={tab.error} /></View> : null}
        {mockup && !mockup.older && view.kind !== "review" ? (
          <View style={st.bar}>
            {modes.length ? (
              <Segmented label="Mode" value={mode} options={[{ value: "none", label: "View" }, ...modes.map((m) => ({ value: m, label: m === "annotate" ? "Annotate" : "Try" }))]} onChange={(m) => (pick(null), setMode(m))} />
            ) : null}
            {pinned ? (
              <View style={{ gap: space(2) }}>
                <Input label={`Note ${notes.pins.indexOf(pinned) + 1} on ${pinned.variant}`} placeholder="Add a comment…" value={pinned.text} autoFocus onChange={(t) => changePins((all) => all.map((p) => (p.id === pinned.id ? { ...p, text: t } : p)))} />
                <View style={st.actions}>
                  <DialogButton title="Done" variant="secondary" size="sm" onPress={() => pick(null)} />
                  <DialogButton title="Delete note" variant="secondary-destructive" size="sm" onPress={() => (changePins((all) => all.filter((p) => p.id !== pinned.id)), setSelected(null))} />
                </View>
              </View>
            ) : null}
            {canNote ? <Input label="Note for all variants" value={notes.all} multiline onChange={(t) => tab.onNotes({ ...notes, all: t, round: noteRound + 1 })} /> : null}
            {!isStopped && !ended && (unsent || tab.sending !== "idle") ? (
              <View style={st.actions}>
                <DialogButton
                  title={tab.sending === "sending" ? "Sending…" : tab.sending === "failed" ? "Couldn’t send · Retry" : `Send ${unsent === 1 ? "1 note" : `${unsent} notes`}`}
                  busy={tab.sending === "sending"}
                  onPress={() => (pick(null), void tab.send(noteRound + 1))}
                />
                {unsent && tab.sending !== "sending" ? <DialogButton title="Discard" variant="ghost" size="sm" onPress={discard} /> : null}
              </View>
            ) : null}
            {view.kind === "gallery" && !ended ? <DialogButton title="End mockup" variant="secondary-destructive" size="sm" onPress={end} /> : null}
          </View>
        ) : null}
      </ScrollView>
    </Native>
  );
}

const Middle = ({ words, action }: { words: string; action?: ReactNode }) => (
  <View style={st.middle}>
    <Text style={[st.muted, { textAlign: "center" }]}>{words}</Text>
    {action}
  </View>
);

const st = StyleSheet.create({
  page: { gap: space(4), paddingTop: space(5), paddingBottom: space(10) },
  head: { gap: space(2.5), paddingHorizontal: space(4) },
  title: { ...text.lg, fontWeight: fontWeight.semibold, color: color.foreground },
  line: { ...text.sm, color: color.foreground },
  muted: { ...text.sm, color: color.mutedForeground },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  bar: { gap: space(3), paddingHorizontal: space(4) },
  finding: { flexDirection: "row", alignItems: "baseline", gap: space(2) },
  middle: { alignItems: "center", gap: space(3), padding: space(6) },
});
