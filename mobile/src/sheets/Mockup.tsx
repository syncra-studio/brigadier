// Full-screen native iOS Mockup workspace with landscape support, proper Close/Back/Reload top bar, mounted asks.Host
// (so Build/Dismiss/End confirms always appear in front), keyboard-aware note composer, interactive pinch-zoom by
// default, one-tap variant pill switching, and a single proxy lifetime (site_stop only when leaving Mockup).
import * as Haptics from "expo-haptics";
import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { confirm } from "../ask";
import { drawingNow, drawn, isDirection, listed, type MockupNote, ready as allIn, reviewRuns, reviewWords, shown as stays, stateWord, statusOf, stopped, type Variant, wentOn } from "../../../app/shared/mockup";
import { ArrowLeft, Check, Reload, X } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { newId } from "../compose/state";
import { Glass } from "../Glass";
import { Input, Segmented } from "../kit";
import { send } from "../link";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { NO_NOTES, noteCount, useMockupTab } from "../mockup/act";
import { Frame } from "../mockup/Frame";
import { Gallery, type Rules } from "../mockup/Gallery";
import { sheet } from "./open";
import { asks } from "./Sheet";

type View_ = { kind: "gallery" } | { kind: "one"; round: number; letter: string } | { kind: "review" };
type Mode = "try" | "annotate";

export function Mockup({ worker, onBack, onClose }: { worker: string; onBack?: () => void; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const landscape = width > height;
  const owner = sheet.get()?.id ?? "";
  const known = useSyncExternalStore(thread.subscribe, () => Boolean(thread.get()?.session?.mockups));
  const tab = useMockupTab(worker);
  const { mockup, notes } = tab;
  const [chosen, setChosen] = useState<View_ | null>(null);
  const [going, setGoing] = useState<number | null>(null);
  const [mode, setMode] = useState<Mode>("try");
  const [selected, setSelected] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const [reloadKey, setReloadKey] = useState(0);

  // Release site proxy grants once when exiting the Mockup workspace, never on variant switches.
  useEffect(() => () => {
    try { send({ op: "site_stop" }); } catch {}
  }, []);

  const rounds = (mockup?.rounds ?? []).map((r, i) => ({
    ...r,
    variants: r.variants.map((v) => (dismissed.has(`${i}:${v.letter}`) ? { ...v, dismissed: true, closed: true } : v)),
  }));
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
  };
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
    const direction = isDirection(mockup, round);
    const words = [direction ? "Its worker draws the whole flow in it next; nothing is built yet." : others.length ? `${listed(others)} ${others.length === 1 ? "is" : "are"} dismissed.` : "", unsent ? `${unsent === 1 ? "1 unsent note goes" : `${unsent} unsent notes go`} with it.` : ""].filter(Boolean).join(" ");
    void confirm({ title: direction ? `Go with ${letter}'s direction?` : `Build ${letter} into the app?`, body: words || undefined, confirm: direction ? "Draw the flow" : `Build ${letter}` }).then((ok) => {
      if (!ok) return;
      if (direction) { setChosen(null); setSelected(null); setGoing(round); } else show({ kind: "one", round, letter });
      void tab.use(letter, round + 1);
    });
  };
  const end = () => void confirm({ title: "End this mockup?", body: "Its worker stops drawing.", confirm: "End mockup", destructive: true }).then((ok) => ok && void tab.end().then((failed) => failed || onClose()));
  const discard = () => void confirm({ title: unsent === 1 ? "Discard this note?" : `Discard ${unsent} notes?`, body: "They go without being sent.", confirm: "Discard", destructive: true }).then((ok) => ok && (setSelected(null), tab.onNotes({ ...NO_NOTES, round: noteRound + 1 })));

  const real = mode === "try" && open && picked && one.round === picked.round - 1 && open.letter === picked.letter && !building ? mockup?.real : null;
  const reviewing = mockup?.status.kind === "reviewing" && reviewRuns(mockup.review);
  const running = building || reviewing;
  const where = !mockup ? null : running || ended ? statusOf(mockup) : view.kind === "one" && open ? [`${open.letter}${open.name ? ` · ${open.name}` : ""}`, `Round ${one.round + 1}`, stateWord(open, rules.picked(one.round), isStopped)].filter(Boolean).join(" · ") : view.kind === "review" && mockup.review ? reviewWords(mockup.review) : statusOf(mockup);
  const pinned = notes.pins.find((p) => p.id === selected);
  const pins = rules.pins(one.round);
  const variants = (rounds[one.round]?.variants ?? []).filter(stays);
  const canAnnotate = Boolean(view.kind === "one" && open && takes(one.round, open));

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
  } else if (view.kind === "one" && open) {
    body = (
      <View style={st.singleWrap}>
        {/* One-tap variant pills + Interact / Pin Note toggle right over the canvas */}
        <View style={st.controlRow}>
          {variants.length > 1 ? (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={st.variantPills}>
              {variants.map((v) => {
                const active = v.letter === open.letter;
                const pinCount = pins.filter((p) => p.variant === v.letter).length;
                return (
                  <Pressable key={v.letter} accessibilityRole="button" onPress={() => { void Haptics.selectionAsync(); show({ kind: "one", round: one.round, letter: v.letter }); }} style={[st.vPill, active && st.vPillActive]}>
                    <Text style={[st.vPillText, active && st.vPillTextActive]}>{pinCount ? `${v.letter} · ${pinCount}` : v.letter}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : <View style={{ flex: 1 }} />}
          {canAnnotate ? (
            <View style={st.modeWrap}>
              <Segmented label="Mode" value={mode} options={[{ value: "try", label: "Interact" }, { value: "annotate", label: "Pin note" }]} onChange={(m) => (pick(null), setMode(m))} />
            </View>
          ) : null}
        </View>
        <View style={{ paddingHorizontal: space(3) }}>
          <Frame
            worker={worker}
            url={open.dismissed || ended ? null : (real ?? open.url ?? null)}
            picture={open.state === "failed" ? null : (open.checked?.shot ?? open.shot ?? null)}
            label={open.name ? `${open.letter} · ${open.name}` : open.letter}
            pins={pins.filter((p) => p.variant === open.letter)}
            number={(p) => pins.indexOf(p) + 1}
            pointing={mode === "annotate" && canAnnotate}
            trying={mode === "try"}
            selected={selected}
            reloadKey={reloadKey}
            maxHeight={landscape ? height * 0.68 : undefined}
            onDrop={(at) => {
              const id = newId();
              void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
              changePins((all) => [...all.filter((p) => p.id !== selected || p.text.trim()), { id, variant: open.letter, x: at.x, y: at.y, text: "" }]);
              setSelected(id);
            }}
            onSelect={pick}
            onRetry={() => tab.recheck(open.letter, one.round + 1)}
          />
        </View>
      </View>
    );
  } else {
    body = <Gallery rounds={rounds} rules={rules} onOpen={(round, letter) => show({ kind: "one", round, letter })} />;
  }

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={onBack ?? onClose}>
      <SafeAreaView style={st.modal} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={st.modal} behavior="padding">
          {/* Native Liquid Glass Top Bar */}
          <View style={st.topBar}>
            {onBack ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to Tabs" onPressIn={Keyboard.dismiss} onPress={onBack}>
                <Glass interactive style={st.round}><ArrowLeft width={17} height={17} color={color.foreground} /></Glass>
              </Pressable>
            ) : <View style={st.spacer} />}
            <View style={st.titleBox}>
              <Text accessibilityRole="header" style={st.title} numberOfLines={1}>{mockup?.title ?? "Mockup"}</Text>
              {where ? <Text style={st.sub} numberOfLines={1}>{where}</Text> : null}
            </View>
            <View style={st.topRight}>
              {view.kind === "one" ? (
                <Pressable accessibilityRole="button" accessibilityLabel="Reload mockup" onPress={() => { void Haptics.selectionAsync(); setReloadKey((k) => k + 1); }}>
                  <Glass interactive style={st.round}><Reload width={16} height={16} color={color.foreground} /></Glass>
                </Pressable>
              ) : null}
              <Pressable accessibilityRole="button" accessibilityLabel="Close mockup" onPressIn={Keyboard.dismiss} onPress={onClose}>
                <Glass interactive style={st.round}><X width={17} height={17} color={color.foreground} /></Glass>
              </Pressable>
            </View>
          </View>

          {mockup && !mockup.older ? (
            <View style={st.segWrap}>
              <Segmented
                label="View"
                value={view.kind}
                options={[{ value: "gallery", label: "Gallery" }, { value: "one", label: "Single" }, ...(mockup.review ? [{ value: "review" as const, label: "Review" }] : [])]}
                onChange={(kind) => show(kind === "one" ? single() : { kind })}
              />
            </View>
          ) : null}

          <ScrollView style={st.fill} contentContainerStyle={st.page} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
            {body}
            {tab.error ? <View style={{ paddingHorizontal: space(4) }}><ErrorLine error={tab.error} /></View> : null}
            {mockup && !mockup.older && view.kind !== "review" ? (
              <View style={st.bar}>
                {pinned ? (
                  <View style={st.pinCard}>
                    <Input label={`Pin #${notes.pins.indexOf(pinned) + 1} on ${pinned.variant}`} placeholder="Add a comment…" value={pinned.text} autoFocus onChange={(t) => changePins((all) => all.map((p) => (p.id === pinned.id ? { ...p, text: t } : p)))} />
                    <View style={st.actions}>
                      <DialogButton title="Done" variant="secondary" size="sm" onPress={() => pick(null)} />
                      <DialogButton title="Delete pin" variant="secondary-destructive" size="sm" onPress={() => (changePins((all) => all.filter((p) => p.id !== pinned.id)), setSelected(null))} />
                    </View>
                  </View>
                ) : null}
                {canNote ? <Input label="Note for all variants" placeholder="Feedback across variants…" value={notes.all} multiline onChange={(t) => tab.onNotes({ ...notes, all: t, round: noteRound + 1 })} /> : null}
                {view.kind === "gallery" && !ended ? <DialogButton title="End mockup" variant="secondary-destructive" size="sm" onPress={end} /> : null}
              </View>
            ) : null}
          </ScrollView>

          {/* Sticky bottom one-thumb action dock */}
          {mockup && !mockup.older && (canPick || more || building || unsent > 0 || tab.sending !== "idle" || mockup.status.kind === "built") ? (
            <View style={st.dock}>
              {mockup.status.kind === "built" ? <Text style={[st.muted, { color: color.success }]}>Built into the app</Text> : null}
              {!isStopped && !ended && (unsent > 0 || tab.sending !== "idle") ? (
                <>
                  <DialogButton title={tab.sending === "sending" ? "Sending…" : tab.sending === "failed" ? "Retry notes" : `Send ${unsent === 1 ? "1 note" : `${unsent} notes`}`} size="sm" busy={tab.sending === "sending"} onPress={() => (pick(null), void tab.send(noteRound + 1))} />
                  {unsent > 0 && tab.sending !== "sending" ? <DialogButton title="Discard" variant="ghost" size="sm" onPress={discard} /> : null}
                </>
              ) : null}
              {open && more ? <DialogButton title={`More like ${open.letter}`} variant="soft" size="sm" onPress={() => (void tab.send(one.round + 1, { from: open.letter }), show({ kind: "gallery" }))} /> : null}
              {open && canPick ? <DialogButton title={`${isDirection(mockup, one.round) ? "Go with" : "Build"} ${open.letter}`} size="sm" Icon={Check} onPress={() => use(open.letter, one.round)} /> : null}
              {building ? <DialogButton title={statusOf(mockup) ?? "Building…"} size="sm" busy /> : null}
            </View>
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
      {/* Mount asks.Host inside the full-screen modal so confirm() dialogs always appear on top. */}
      {asks.Host ? <asks.Host /> : null}
    </Modal>
  );
}

const Middle = ({ words, action }: { words: string; action?: ReactNode }) => (
  <View style={st.middle}>
    <Text style={[st.muted, { textAlign: "center" }]}>{words}</Text>
    {action}
  </View>
);

const st = StyleSheet.create({
  modal: { flex: 1, backgroundColor: color.background },
  fill: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", paddingHorizontal: space(3), paddingVertical: space(1.5), gap: space(2) },
  topRight: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  spacer: { width: touch },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  titleBox: { flex: 1, alignItems: "center" },
  title: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground },
  sub: { fontSize: 12, color: color.mutedForeground },
  segWrap: { paddingHorizontal: space(4), paddingBottom: space(2) },
  page: { gap: space(4), paddingBottom: space(8) },
  singleWrap: { gap: space(2.5) },
  controlRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3), gap: space(2) },
  variantPills: { flexDirection: "row", gap: space(1.5) },
  vPill: { minWidth: 38, height: 34, paddingHorizontal: 12, borderRadius: radius.capsule, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  vPillActive: { backgroundColor: color.primary },
  vPillText: { fontSize: 14, fontWeight: fontWeight.semibold, color: color.foreground },
  vPillTextActive: { color: color.primaryFg },
  modeWrap: { minWidth: 164 },
  line: { ...text.sm, color: color.foreground },
  muted: { ...text.sm, color: color.mutedForeground },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  bar: { gap: space(3), paddingHorizontal: space(4) },
  pinCard: { padding: space(3), borderRadius: 14, backgroundColor: color.card, borderWidth: 1, borderColor: color.border, gap: space(2) },
  dock: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2.5), borderTopWidth: 1, borderTopColor: color.border, backgroundColor: color.background },
  finding: { flexDirection: "row", alignItems: "baseline", gap: space(2) },
  middle: { alignItems: "center", gap: space(3), padding: space(6) },
});
