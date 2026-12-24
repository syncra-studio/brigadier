// Pro mobile terminal workspace: full-screen modal with landscape support, 1000-line scrollback, 33 ms throttled
// rendering (never freezes during fast output), full 256-color + rich ANSI attributes, dynamic PTY resize,
// tap-to-focus keyboard, and an iOS accessory keybar pinned above the keyboard.
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { type ComponentRef, memo, useCallback, useEffect, useRef, useState } from "react";
import { Alert, FlatList, Keyboard, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { confirm } from "../ask";
import type { Frame } from "../../../app/shared/client";
import { ANSI, bytesOf, TERMINAL_WORDS } from "../../../app/shared/terminal";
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
      if (Boolean(cell.isInverse()) !== (onCursorRow && x === buffer.cursorX)) [fg, bg] = [bg ?? color.terminalBackground, fg ?? color.terminalForeground];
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

const arrow = (t: Term, key: string) => (t.modes.applicationCursorKeysMode ? `\x1bO${key}` : `\x1b[${key}`);
type KeySpec = { label: string; send: (t: Term) => string; raw?: boolean };
const KEYS: KeySpec[] = [
  { label: "Esc", send: () => "\x1b", raw: true },
  { label: "Tab", send: () => "\t", raw: true },
  { label: "^C", send: () => "\x03", raw: true },
  { label: "^D", send: () => "\x04", raw: true },
  { label: "^Z", send: () => "\x1a", raw: true },
  { label: "←", send: (t) => arrow(t, "D"), raw: true },
  { label: "↑", send: (t) => arrow(t, "A"), raw: true },
  { label: "↓", send: (t) => arrow(t, "B"), raw: true },
  { label: "→", send: (t) => arrow(t, "C"), raw: true },
  { label: "/", send: () => "/" },
  { label: "|", send: () => "|" },
  { label: "~", send: () => "~" },
  { label: "-", send: () => "-" },
];

const control = (typed: string) => (/^[@-_a-z]$/i.test(typed) ? String.fromCharCode(typed.toUpperCase().charCodeAt(0) & 0x1f) : typed);

const TermRow = memo(function TermRow({ runs, onFocus }: { runs: Run[]; onFocus: () => void }) {
  return (
    <Pressable onPress={onFocus}>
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
  const [ctrl, setCtrl] = useState(false);
  const [closing, setClosing] = useState(false);
  const [copied, setCopied] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const input = useRef<ComponentRef<typeof TextInput>>(null);
  const vList = useRef<FlatList<Run[]>>(null);
  const sticky = useRef(true);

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
    let mine = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (current()) setScreen(screenOf(t, spawn.current !== undefined));
      }, 33);
    };
    const inOrder = (apply: () => void) => t.write("", () => current() && (apply(), draw()));
    const handler = (frame: Frame) => {
      if (!current() || frame.term !== term || frame.watch !== mine) return;
      if (frame.reset) return void (mine = watch());
      if (frame.error) {
        spawn.current = undefined;
        setState("loading");
        return setError(frame.error === "not_found" ? TERMINAL_WORDS.gone : refusal(frame));
      }
      if (frame.start) {
        const { spawn: started, cols, rows } = frame.start;
        inOrder(() => {
          spawn.current = started;
          t.reset();
          t.resize(cols, rows);
          setState("live");
          const want = sizeRef.current;
          if (cols !== want.cols || rows !== want.rows) {
            void ask({ op: "resize", session: term, spawn: started, cols: want.cols, rows: want.rows }).catch(() => {});
          }
        });
      } else if (frame.resize) inOrder(() => t.resize(frame.resize.cols, frame.resize.rows));
      else if (frame.exited) inOrder(() => ((spawn.current = undefined), setState("exited")));
      else if (frame.data) {
        const bytes = bytesOf(frame.data);
        t.write(bytes, () => {
          if (!current() || frame.watch !== mine) return;
          try { send({ op: "term_ack", term, bytes: bytes.length }); } catch {}
          draw();
        });
      }
    };
    termHandlers.add(handler);
    const watch = () => {
      try {
        return request({ op: "terminal", session: term }, (reply) => {
          if (!current()) return;
          if (!reply.ok) setError(reply.error === "not_found" ? TERMINAL_WORDS.gone : refusal(reply));
          else if (!reply.found) setState("closed");
        });
      } catch {
        setError(refusal({ error: "closed" }));
        return 0;
      }
    };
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
      if (reply.ok) mine = watch();
      else setError(refusal(reply));
    };
    void attach();
    return () => {
      gone = true;
      spawn.current = undefined;
      clearTimeout(timer);
      termHandlers.delete(handler);
      if (link.streamNow() === stream) try { send({ op: "terminal", session: term, stop: true }); } catch {}
    };
  }, [id, term, xterm, stream, attempt]);

  const type = (bytes: string) => {
    if (!connected() || spawn.current === undefined || !bytes) return;
    void ask({ op: "keys", session: term, spawn: spawn.current, bytes }).then(
      (reply) => connected() && setError(reply.ok ? null : refusal(reply)),
      () => connected() && setError(refusal({ error: "closed" })),
    );
  };
  const typed = (words: string) => {
    if (!ctrl) return type(words);
    setCtrl(false);
    type(control(words[0] ?? "") + words.slice(1));
  };
  const paste = async () => {
    const text = await Clipboard.getStringAsync();
    if (!text) return;
    void Haptics.selectionAsync();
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
                scrollEventThrottle={32}
                onScroll={({ nativeEvent: e }) => { sticky.current = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 48; }}
                onContentSizeChange={() => { if (sticky.current) vList.current?.scrollToEnd({ animated: false }); }}
              />
            </ScrollView>
            {!error && (state === "closed" || state === "loading") ? <Spinning style={st.over} words={stream < 0 ? "Connecting to your computer…" : "Opening the terminal…"} /> : null}
          </View>

          {error ? <View style={st.padH}>{state === "loading" ? <ErrorState summary={error} onRetry={() => setAttempt((n) => n + 1)} /> : <ErrorLine error={error} />}</View> : null}
          {state === "exited" ? (
            <View style={st.exitedBar}>
              <Text style={sheet.muted}>{TERMINAL_WORDS.ended}</Text>
              <DialogButton title={TERMINAL_WORDS.restart} size="sm" onPress={restart} />
            </View>
          ) : null}

          {/* Pinned iOS accessory keybar + direct input line */}
          <View style={st.dock}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={st.keys}>
              <Pressable accessibilityRole="button" disabled={!live} onPress={() => { void Haptics.selectionAsync(); setCtrl((c) => !c); }} style={[st.key, ctrl && st.keyActive, !live && st.keyOff]}>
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
              <TextInput
                ref={input}
                style={st.input}
                placeholder={`Type into ${name}…`}
                placeholderTextColor={color.placeholder}
                keyboardAppearance="dark"
                selectionColor={color.link}
                value=""
                editable={live}
                onChangeText={(words) => (input.current?.clear(), typed(words))}
                onKeyPress={({ nativeEvent }) => nativeEvent.key === "Backspace" && type("\x7f")}
                onSubmitEditing={() => type("\r")}
                submitBehavior="submit"
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                keyboardType="ascii-capable"
                returnKeyType="send"
              />
            </View>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.terminalBackground },
  fill: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3), paddingVertical: space(2), gap: space(2) },
  barRight: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  spacer: { width: touch },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  titleWrap: { flex: 1, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 },
  title: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground, flexShrink: 1 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  viewport: { flex: 1, backgroundColor: color.terminalBackground },
  hContent: { flexGrow: 1 },
  lines: { padding: space(3), minHeight: 200 },
  line: { fontFamily: mono, fontSize: FONT, lineHeight: LINE, color: color.terminalForeground },
  over: { position: "absolute", top: space(6), alignSelf: "center" },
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
  input: { height: 38, paddingHorizontal: space(3), borderRadius: radius.control, backgroundColor: color.composer, color: color.foreground, fontFamily: mono, fontSize: 14 },
});
