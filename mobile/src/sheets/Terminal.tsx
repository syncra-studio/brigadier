// Pro mobile terminal workspace: full-screen modal with landscape support, 1000-line scrollback, 33 ms throttled
// rendering (never freezes during fast output), full 256-color + rich ANSI attributes, dynamic PTY resize,
// tap-to-focus keyboard, and an iOS accessory keybar pinned above the keyboard.
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { type ComponentRef, memo, useCallback, useEffect, useRef, useState } from "react";
import { Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, type NativeScrollEvent, type NativeSyntheticEvent, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { confirm } from "../ask";
import type { Frame } from "../../../app/shared/client";
import { ANSI, TERMINAL_WORDS, terminalStream } from "../../../app/shared/terminal";
import { ArrowLeft, Copy, Dock, Trash, X } from "../../../app/ui/src/icons";
import { DialogButton } from "../Button";
import { forMac, newId } from "../compose/state";
import { Glass } from "../Glass";
import { Skeleton, Spinning } from "../Loader";
import { macNow } from "../link";
import { signed } from "../act/act";
import { readView } from "../site/read";
import { useLiveStream } from "../site/stream";
import { termHandlers } from "../mac/mac";
import { refusal, terminalStart } from "../powers/powers";
import { color, colorOf, fontWeight, mono, radius, space, touch } from "../theme";
import { ErrorLine, ErrorState } from "../thread/rows/parts";
import { chevron, Card, icon } from "./group";
import { Line, Sheet, st as sheet } from "./Sheet";
import { useSheetHold } from "./hold";
import { control, KEYS, keysOf } from "./terminal-keys";
import type { IBufferCell, Terminal as Term } from "@xterm/headless";

// xterm reads the browser's name as it loads; React Native has none.
const nav = globalThis.navigator as { userAgent?: string; platform?: string };
nav.userAgent ??= "";
nav.platform ??= "";
const { Terminal } = require("@xterm/headless") as typeof import("@xterm/headless");

const FONT = 13;
const LINE = Math.round(FONT * 1.25);
const CELL = FONT * 0.6;
const MAX_LINES = 400;

/** The terminal columns and rows that fit the current window in full-screen mobile view. */
export function phoneSize({ width, height }: { width: number; height: number }) {
  return { cols: Math.max(24, Math.floor((width - space(8)) / CELL)), rows: Math.max(12, Math.floor((height * 0.52) / LINE)) };
}

type Tab = { id: string; name: string; fresh?: boolean };

/** The session's terminal tabs, in the Mac's order; New terminal creates one once signed for. */
export function Terminals({ id, onOpen, onClose }: { id: string; onOpen: (tab: Tab) => void; onClose: () => void }) {
  const [tabs, setTabs] = useState<Tab[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const named = (n: number, of: number) => (of > 1 ? `${TERMINAL_WORDS.name} ${n + 1}` : TERMINAL_WORDS.name);
  useEffect(() => {
    let live = true;
    void readView(["tabs", id]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setError(refusal(reply));
      const ids = ((Array.isArray(reply.tabs) ? reply.tabs : []) as { id: string; kind: string }[]).filter((tab) => tab.kind === "terminal").map((tab) => tab.id);
      setTabs(ids.map((tab, n) => ({ id: tab, name: named(n, ids.length) })));
    });
    return () => void (live = false);
  }, [id, tries]);
  const add = () => onOpen({ id: `t-${newId()}`, name: named((tabs ?? []).length, (tabs ?? []).length + 1), fresh: true });
  return (
    <Sheet title={TERMINAL_WORDS.name} start="large" onClose={onClose} footer={error ? undefined : <DialogButton title={TERMINAL_WORDS.new} size="lg" disabled={!tabs} onPress={add} />}>
      {!tabs && !error ? <Skeleton words="Reading terminals…" /> : null}
      {tabs?.length === 0 ? <Text style={sheet.muted}>{TERMINAL_WORDS.none}</Text> : null}
      {tabs?.length ? (
        <Card>
          {tabs.map((tab) => (
            <Line key={tab.id} icon={icon(Dock)} end={chevron} onPress={() => onOpen(tab)} label={tab.name}>
              <Text style={sheet.lineText}>{tab.name}</Text>
            </Line>
          ))}
        </Card>
      ) : null}
      {error ? <ErrorState summary={error} onRetry={() => (setError(null), setTries((n) => n + 1))} /> : null}
    </Sheet>
  );
}

type Run = { text: string; color?: string; background?: string; bold: boolean; italic: boolean; underline: boolean; dim: boolean };

// Full 256-colour ANSI table: theme's 16, then 6x6x6 colour cube (16..231), then 24-step grey ramp (232..255).
const CUBE = [0, 95, 135, 175, 215, 255];
const rgbHex = (r: number, g: number, b: number) => `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, "0")}`;
const PALETTE: (string | undefined)[] = [
  ...ANSI.map((name) => colorOf(name)),
  ...ANSI.map((name) => colorOf(name.replace("ansi-", "ansi-bright-"))),
  ...Array.from({ length: 216 }, (_, i) => rgbHex(CUBE[Math.floor(i / 36)]!, CUBE[Math.floor(i / 6) % 6]!, CUBE[i % 6]!)),
  ...Array.from({ length: 24 }, (_, i) => {
    const v = 8 + i * 10;
    return rgbHex(v, v, v);
  }),
];

function paint(cell: IBufferCell, fg: boolean): string | undefined {
  if (fg ? cell.isFgDefault() : cell.isBgDefault()) return undefined;
  const value = fg ? cell.getFgColor() : cell.getBgColor();
  if (fg ? cell.isFgRGB() : cell.isBgRGB()) return `#${value.toString(16).padStart(6, "0")}`;
  return PALETTE[value];
}

/** Extracts visible screen + recent scrollback as styled runs, with inverse cursor on the active line. */
function screenOf(t: Term, cursor: boolean): Run[][] {
  const buffer = t.buffer.active;
  const cell = buffer.getNullCell();
  const total = buffer.baseY + t.rows;
  const from = Math.max(0, total - MAX_LINES);
  const lines: Run[][] = [];
  for (let row = from; row < total; row++) {
    const line = buffer.getLine(row);
    const runs: Run[] = [];
    const onCursorRow = cursor && row === buffer.baseY + buffer.cursorY;
    for (let x = 0; line && x < t.cols; x++) {
      if (!line.getCell(x, cell) || cell.getWidth() === 0) continue;
      let [fg, bg] = [paint(cell, true), paint(cell, false)];
      if (Boolean(cell.isInverse()) !== (onCursorRow && x === buffer.cursorX)) [fg, bg] = [bg ?? color.background, fg ?? color.foreground];
      const bold = Boolean(cell.isBold());
      const italic = Boolean(cell.isItalic());
      const underline = Boolean(cell.isUnderline());
      const dim = Boolean(cell.isDim());
      const last = runs.at(-1);
      if (last && last.color === fg && last.background === bg && last.bold === bold && last.italic === italic && last.underline === underline && last.dim === dim) {
        last.text += cell.getChars() || " ";
      } else {
        runs.push({ text: cell.getChars() || " ", color: fg, background: bg, bold, italic, underline, dim });
      }
    }
    lines.push(runs);
  }
  return lines;
}

const TermRow = memo(function TermRow({ runs, onFocus }: { runs: Run[]; onFocus: () => void }) {
  return (
    <Pressable onPress={onFocus} style={st.row}>
      <Text style={st.line} selectable numberOfLines={1}>
        {runs.length === 0 ? " " : runs.map((run, n) => (
          <Text key={n} style={{ color: run.color, backgroundColor: run.background, fontWeight: run.bold ? fontWeight.semibold : undefined, fontStyle: run.italic ? "italic" : undefined, textDecorationLine: run.underline ? "underline" : undefined, opacity: run.dim ? 0.6 : undefined }}>{run.text}</Text>
        ))}
      </Text>
    </Pressable>
  );
});

export function TerminalScreen({ id, tab, name, start, onBack, onClose, onClosed }: { id: string; tab: string; name: string; start?: string[]; onBack?: () => void; onClose: () => void; onClosed: () => void }) {
  useSheetHold();
  const term = `term-${tab}`;
  const dims = useWindowDimensions();
  const size = phoneSize(dims);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const { link, stream } = useLiveStream(false);
  const { ask, request, send } = link;
  const opened = useRef(start);
  const connected = () => stream >= 0 && stream === link.streamNow() && link.pk === macNow();
  const [xterm] = useState<Term>(() => new Terminal({ cols: size.cols, rows: size.rows, allowProposedApi: true, scrollback: 1000 }));
  const spawn = useRef<number>(undefined);
  const [screen, setScreen] = useState<Run[][]>([]);
  const [state, setState] = useState<"loading" | "closed" | "live" | "exited">("loading");
  const [error, setError] = useState<string | null>(null);
  const [ctrl, showCtrl] = useState(false);
  const ctrlOn = useRef(false);
  const setCtrl = (on: boolean) => showCtrl((ctrlOn.current = on));
  // The keyboard stays up through a cut. A key that may not have arrived sets `lost`: no more go until Continue, so a
  // line with a gap in it never runs.
  const [open, setOpen] = useState(false);
  const [lost, showLost] = useState(false);
  const isLost = useRef(false);
  const setLost = (on: boolean) => showLost((isLost.current = on));
  const held = useRef({ text: "", caret: 0, spaceGone: false });
  const [closing, setClosing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const vList = useRef<FlatList<Run[]>>(null);
  const [sticky, height] = [useRef(true), useRef(0)];
  // The last written row at the bottom, or higher when the cursor would be above the view. The number of
  // rows is fixed, so the end of the list can be blank.
  const restingAt = () => {
    const last = screen.findLastIndex((runs) => runs.some((run) => run.background || run.text.trim()));
    const cursor = screen.length - xterm.rows + xterm.buffer.active.cursorY;
    return Math.max(0, Math.min(LINE * (last + 1) + space(6) - height.current, LINE * cursor));
  };
  const follow = () => { if (sticky.current && height.current) vList.current?.scrollToOffset({ offset: restingAt(), animated: false }); };
  const scrolled = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => { sticky.current = e.contentOffset.y > restingAt() - 48; };
  useEffect(follow, [screen]);

  useEffect(() => () => { clearTimeout(copyTimer.current); xterm.dispose(); }, [xterm]);

  useEffect(() => {
    if (spawn.current === undefined) return;
    const t = setTimeout(() => {
      if (!connected() || spawn.current === undefined) return;
      void ask({ op: "resize", session: term, spawn: spawn.current, cols: size.cols, rows: size.rows }).catch(() => {});
    }, 200);
    return () => clearTimeout(t);
  }, [term, stream, size.cols, size.rows]);

  useEffect(() => {
    setState("loading");
    setError(null);
    if (!connected()) return;
    const t = xterm;
    let gone = false;
    const current = () => !gone && connected();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (current()) setScreen(screenOf(t, spawn.current !== undefined));
      }, 33);
    };
    // A host killed without an exit record still replays its last start. A restart follows on this watch.
    let replayEnded = false;
    const exited = () => {
      replayEnded = false;
      spawn.current = undefined;
      setState("exited");
      setOpen(false);
      setLost(false);
    };
    const watch = () => {
      try {
        return request({ op: "terminal", session: term }, (reply) => {
          if (!current()) return;
          if (!reply.ok) setError(reply.error === "not_found" ? TERMINAL_WORDS.gone : refusal(reply));
          else if (!reply.found) replayEnded ? exited() : setState("closed");
        });
      } catch {
        setError(refusal({ error: "closed" }));
        return 0;
      }
    };
    const frames = terminalStream(t, {
      current,
      watch,
      ack: (bytes) => { try { send({ op: "term_ack", term, bytes }); } catch {} },
      error: (frame) => {
        spawn.current = undefined;
        setState("loading");
        setOpen(false);
        setError(frame.error === "not_found" ? TERMINAL_WORDS.gone : refusal(frame));
      },
      start: (started, cols, rows) => {
        if (replayEnded) return exited();
        spawn.current = started;
        setState("live");
        setOpen(true);
        const want = sizeRef.current;
        if (cols !== want.cols || rows !== want.rows) {
          void ask({ op: "resize", session: term, spawn: started, cols: want.cols, rows: want.rows }).catch(() => {});
        }
      },
      exited,
      drawn: draw,
    });
    const take = (frame: Frame) => frame.term === term && frames.take(frame);
    termHandlers.add(take);
    // Only a newly created tab has a grant already. On another stream, sign for
    // that same tab. "start" attaches to a shell even if it has since exited.
    const attach = async () => {
      const fresh = opened.current;
      opened.current = undefined;
      const answer = fresh && await forMac(link.pk).run(fresh);
      if (!current()) return;
      const reply = !answer || answer.error === "Needs Face ID"
        ? await signed(terminalStart(id, tab, sizeRef.current), undefined, link.pk)
        : answer;
      if (!current()) return;
      if (!reply.ok) return setOpen(false), setError(refusal(reply));
      replayEnded = reply.live === false;
      frames.open();
    };
    void attach();
    return () => {
      gone = true;
      spawn.current = undefined;
      clearTimeout(timer);
      termHandlers.delete(take);
      if (link.streamNow() === stream) try { send({ op: "terminal", session: term, stop: true }); } catch {}
    };
  }, [id, term, xterm, stream, attempt]);

  const type = (bytes: string) => {
    if (!bytes || isLost.current) return;
    if (!connected() || spawn.current === undefined) return setLost(true);
    void ask({ op: "keys", session: term, spawn: spawn.current, bytes }).then((reply) => {
      if (reply.error === "closed" || reply.error === "timeout") setLost(true);
      else if (connected()) setError(reply.ok ? null : refusal(reply));
    }, () => setLost(true));
  };
  const typed = (text: string, caret: number) => {
    let { gone, came, spaceGone } = keysOf(held.current.text, text, caret, held.current.spaceGone);
    held.current = { text, caret, spaceGone };
    if (ctrlOn.current && came) {
      setCtrl(false);
      came = control(came[0]!) + came.slice(1);
    }
    type("\x7f".repeat(gone) + came);
  };
  const paste = async () => {
    const to = spawn.current;
    const text = await Clipboard.getStringAsync();
    if (!text) return;
    void Haptics.selectionAsync();
    if (to !== spawn.current) return setLost(true);
    type(text);
  };
  const copyAll = () => {
    const plain = screen.map((runs) => runs.map((r) => r.text).join("").trimEnd()).join("\n").trim();
    if (!plain) return;
    void Clipboard.setStringAsync(plain);
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(true);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(false), 1400);
  };
  const closeTerm = () =>
    void confirm({ title: `${TERMINAL_WORDS.close}?`, body: "Its shell stops on your computer, with what is running in it.", confirm: "Close", destructive: true }).then((ok) => {
      if (!ok || !connected()) return;
      setClosing(true);
      void forMac(link.pk)
        .run(["tabs", id, "close", tab])
        .then((reply) => (reply.ok ? onClosed() : (setClosing(false), Alert.alert("Couldn't close terminal", refusal(reply)))));
    });
  const restart = () => connected() && void forMac(link.pk).run(["terminal", id, "restart", tab, String(size.cols), String(size.rows)]).then((reply) => setError(reply.ok ? null : refusal(reply)));
  const live = state === "live" && stream >= 0;
  const focusInput = useCallback(() => { if (live) input.current?.focus(); }, [live]);
  const renderLine = useCallback(({ item }: { item: Run[] }) => <TermRow runs={item} onFocus={focusInput} />, [focusInput]);
  const lineKey = useCallback((_: Run[], index: number) => String(index), []);
  const lineLayout = useCallback((_: ArrayLike<Run[]> | null | undefined, index: number) => ({ length: LINE, offset: space(3) + LINE * index, index }), []);

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={onBack ?? onClose}>
      <SafeAreaView style={st.page} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={st.page} behavior="padding">
          {/* Native-style top workspace bar: Back, Title, Copy, Close shell, Done */}
          <View style={st.bar}>
            {onBack ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to Tabs" onPressIn={Keyboard.dismiss} onPress={onBack}>
                <Glass interactive style={st.round}><ArrowLeft width={17} height={17} color={color.foreground} /></Glass>
              </Pressable>
            ) : <View style={st.spacer} />}
            <View style={st.titleWrap}>
              <Text style={st.title} numberOfLines={1}>{name}</Text>
              <View style={[st.dot, { backgroundColor: live ? color.success : state === "exited" ? color.mutedForeground : color.warning }]} />
            </View>
            <View style={st.barRight}>
              <Pressable accessibilityRole="button" accessibilityLabel={copied ? "Copied" : "Copy output"} onPress={copyAll}>
                <Glass interactive style={st.round}><Copy width={16} height={16} color={copied ? color.success : color.foreground} /></Glass>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={TERMINAL_WORDS.close} disabled={closing} onPress={closeTerm}>
                <Glass interactive style={st.round}><Trash width={16} height={16} color={color.destructive} /></Glass>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Done" onPressIn={Keyboard.dismiss} onPress={onClose}>
                <Glass interactive style={st.round}><X width={17} height={17} color={color.foreground} /></Glass>
              </Pressable>
            </View>
          </View>

          <View style={st.viewport}>
            <ScrollView horizontal bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.hContent}>
              <FlatList
                ref={vList}
                data={screen}
                keyExtractor={lineKey}
                renderItem={renderLine}
                getItemLayout={lineLayout}
                windowSize={9}
                maxToRenderPerBatch={24}
                initialNumToRender={36}
                style={[st.fill, { minWidth: dims.width }]}
                contentContainerStyle={st.lines}
                keyboardShouldPersistTaps="handled"
                onScrollBeginDrag={() => { sticky.current = false; }}
                onScrollEndDrag={scrolled}
                onMomentumScrollEnd={scrolled}
                onLayout={({ nativeEvent }) => { height.current = nativeEvent.layout.height; follow(); }}
                onContentSizeChange={follow}
              />
            </ScrollView>
            {!error && (state === "closed" || state === "loading") ? <Spinning style={[st.over, screen.length > 0 && st.overText]} words={stream < 0 ? "Connecting to your computer…" : "Opening the terminal…"} /> : null}
          </View>

          {error ? <View style={st.padH}>{state === "loading" ? <ErrorState summary={error} onRetry={() => setAttempt((n) => n + 1)} /> : <ErrorLine error={error} />}</View> : null}
          {state === "exited" ? (
            <View style={st.exitedBar}>
              <Text style={sheet.muted}>{TERMINAL_WORDS.ended}</Text>
              <DialogButton title={TERMINAL_WORDS.restart} size="sm" onPress={restart} />
            </View>
          ) : null}

          {lost ? (
            <View style={st.exitedBar}>
              <Text style={[sheet.muted, st.fill]}>The connection dropped. Your last keys may not have arrived, so check the line.</Text>
              <DialogButton title="Continue" size="sm" disabled={!live} onPress={() => setLost(false)} />
            </View>
          ) : null}

          {/* Pinned iOS accessory keybar + direct input line */}
          <View style={st.dock}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={st.keys}>
              <Pressable accessibilityRole="button" disabled={!live} onPress={() => { void Haptics.selectionAsync(); setCtrl(!ctrlOn.current); }} style={[st.key, ctrl && st.keyActive, !live && st.keyOff]}>
                <Text style={[st.keyText, ctrl && st.keyTextActive]}>Ctrl</Text>
              </Pressable>
              {KEYS.map((spec) => (
                <Pressable
                  key={spec.label}
                  accessibilityRole="button"
                  disabled={!live}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    const raw = spec.send(xterm);
                    if (ctrl && !spec.raw) {
                      setCtrl(false);
                      type(control(raw));
                    } else {
                      if (ctrl) setCtrl(false);
                      type(raw);
                    }
                  }}
                  style={({ pressed }) => [st.key, pressed && st.keyPressed, !live && st.keyOff]}
                >
                  <Text style={st.keyText}>{spec.label}</Text>
                </Pressable>
              ))}
              <Pressable accessibilityRole="button" disabled={!live} onPress={() => void paste()} style={({ pressed }) => [st.key, pressed && st.keyPressed, !live && st.keyOff]}>
                <Text style={st.keyText}>Paste</Text>
              </Pressable>
            </ScrollView>
            <View style={st.inputRow}>
              {/* Never cleared from here: a clear meets the next key on its way, and a letter goes twice or not at all.
                  So its text is kept, unseen, and the words over it are ours.
                  shortcut: it holds all typed until this screen closes; empty it on blur if that ever grows slow. */}
              <TextInput
                ref={input}
                style={st.input}
                accessibilityLabel={`Type into ${name}`}
                keyboardAppearance="dark"
                selectionColor="transparent"
                caretHidden
                editable={open}
                onChange={({ nativeEvent: { text, selection } }) => typed(text, selection?.end ?? text.length)}
                onSelectionChange={({ nativeEvent: { selection } }) => (held.current.caret = selection.end)}
                // With nothing before the caret no change follows.
                onKeyPress={({ nativeEvent }) => nativeEvent.key === "Backspace" && held.current.caret === 0 && type("\x7f")}
                onSubmitEditing={() => type("\r")}
                submitBehavior="submit"
                autoCapitalize="none" autoCorrect={false} spellCheck={false}
                keyboardType="ascii-capable"
                returnKeyType="send"
                smartInsertDelete={false}
              />
              <Text style={st.hint} numberOfLines={1} pointerEvents="none" accessible={false}>{`Type into ${name}…`}</Text>
              {/* Takes every touch, so a double tap or a hold never selects the text kept unseen. */}
              <Pressable accessible={false} disabled={!open} onPress={() => input.current?.focus()} style={StyleSheet.absoluteFill} />
            </View>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  fill: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3), paddingVertical: space(2), gap: space(2) },
  barRight: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  spacer: { width: touch },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  titleWrap: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  title: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground, flexShrink: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  viewport: { flex: 1, backgroundColor: color.background },
  hContent: { flexGrow: 1 },
  lines: { padding: space(3), minHeight: 200 },
  // A line of text measures a little over LINE, and the list counts rows by LINE.
  row: { height: LINE },
  line: { fontFamily: mono, fontSize: FONT, lineHeight: LINE, color: color.foreground },
  over: { position: "absolute", top: space(6), alignSelf: "center" },
  overText: { paddingHorizontal: space(3), paddingVertical: space(1.5), borderRadius: radius.control, backgroundColor: color.card },
  padH: { paddingHorizontal: space(3), paddingBottom: space(1) },
  exitedBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(4), paddingVertical: space(2), borderTopWidth: 1, borderTopColor: color.border },
  dock: { borderTopWidth: 1, borderTopColor: color.border, backgroundColor: color.background, paddingTop: space(1.5), paddingBottom: space(1.5), gap: space(1.5) },
  keys: { paddingHorizontal: space(3), gap: space(1.5) },
  key: { minWidth: 38, height: 34, paddingHorizontal: 10, borderRadius: 8, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  keyActive: { backgroundColor: color.primary },
  keyPressed: { backgroundColor: color.fillHover },
  keyOff: { opacity: 0.4 },
  keyText: { fontFamily: mono, fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
  keyTextActive: { color: color.primaryFg },
  inputRow: { paddingHorizontal: space(3) },
  input: { height: 38, paddingHorizontal: space(3), borderRadius: radius.control, backgroundColor: color.composer, color: "transparent", fontFamily: mono, fontSize: 14 },
  hint: { position: "absolute", left: space(6), right: space(6), lineHeight: 38, color: color.placeholder, fontFamily: mono, fontSize: 14 },
});
