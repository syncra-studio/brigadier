// Live computer browser tab on iPhone, full screen in portrait or landscape. Trackpad mode glides a virtual pointer,
// Touch mode taps where it lands (Trackpad.tsx); pinch zooms to 5x and two fingers scroll in both. A tab no agent
// drives is taken over at once; a floating dock has Back, Forward, Reload, the mode, Right-click and Keys; the URL pill
// opens an address; the HUD hides for edge-to-edge browsing.
import { askText } from "../ask";
import { Asks } from "../Asks";
import * as Haptics from "expo-haptics";
import { type ComponentType, memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Image, Keyboard, KeyboardAvoidingView, Modal, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArrowLeft, ChevronLeft, ChevronRight, Eye, EyeOff, type IconProps, Reload, X } from "../../../app/ui/src/icons";
import { Volume, VolumeOff } from "../../../app/ui/src/icons/browser";
import type { Frame } from "../../../app/shared/client";
import { store } from "../../../app/shared/store";
import Link from "../../modules/link";
import { signed } from "../act/act";
import { forMac } from "../compose/state";
import { Glass } from "../Glass";
import { linkOf, macNow, onClosed } from "../link";
import { lists, screenAudioHandlers, thread } from "../mac/mac";
import { refusal } from "../powers/powers";
import { useSheetHold } from "../sheets/Sheet";
import { color, fontWeight, radius, space, touch } from "../theme";
import { Round } from "../thread/Image";
import { type Mode, Pad, type PadHandle } from "./Trackpad";

const EXTRA_KEYS = ["Esc", "Tab", "↑", "↓", "Enter"] as const;
const KEY_NAME: Record<(typeof EXTRA_KEYS)[number], string> = { Esc: "Escape", Tab: "Tab", "↑": "ArrowUp", "↓": "ArrowDown", Enter: "Enter" };
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|[^/:]+\.(local|localhost))(:\d+)?(\/|$)/i;

/** Isolated JPEG frame viewer so 10-30 fps screen frames never re-render the Live HUD, URL pill, or dock. */
const LiveFrame = memo(function LiveFrame({
  frameStore,
  closed,
  error,
  onLoadFrame,
  onErrorFrame,
}: {
  frameStore: ReturnType<typeof store<Frame | null>>;
  closed: boolean;
  error: string | null;
  onLoadFrame: (frame: Frame) => void;
  onErrorFrame: (frame: Frame) => void;
}) {
  const frame = useSyncExternalStore(frameStore.subscribe, frameStore.get);
  if (!frame) {
    return (
      <View style={styles.center}>
        <Text style={styles.detail}>{closed ? "" : error ? "Live view paused" : "Opening the computer’s tab…"}</Text>
      </View>
    );
  }
  return (
    <Image
      style={[StyleSheet.absoluteFill, closed && styles.dim]}
      resizeMode="contain"
      source={{ uri: `data:image/jpeg;base64,${frame.d}` }}
      onLoad={() => onLoadFrame(frame)}
      onError={() => onErrorFrame(frame)}
    />
  );
});

export function Live({ id, tab, onBack, onClose }: { id: string; tab: string; onBack: () => void; onClose: () => void }) {
  useSheetHold();
  const pk = useRef(macNow()).current;
  const link = linkOf(pk);
  const { run } = forMac(pk);
  const frameStore = useMemo(() => store<Frame | null>(null), []);
  const [frameMeta, setFrameMeta] = useState<{ w: number; h: number; generation: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [driver, setDriver] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState(false);
  const [text, setText] = useState("");
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [mode, setMode] = useState<Mode>("cursor");
  const [hud, setHud] = useState(true);
  const [keys, setKeys] = useState(false);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  const pad = useRef<PadHandle>(null);
  const active = useRef(false);
  const generation = useRef(0);
  const seq = useRef(-1);
  const loaded = useRef(-1);
  const drawn = useRef<string | null>(null);
  const disconnected = useRef(false);
  const hintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latest = useRef({ held });
  latest.current = { held };
  const inputs = useRef(Promise.resolve());
  const handing = useRef(false);
  const editing = useRef("");
  const resetText = () => { editing.current = ""; setText(""); };

  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  // Narrow selector for this single tab so assistant text streaming deltas never re-render Live.
  const tabTarget = useSyncExternalStore(thread.subscribe, () => {
    const snap = thread.get();
    if (snap?.id !== id) return undefined;
    const found = snap.session?.tabs?.open.find((each) => each.id === tab);
    return found ? (found.target ?? "") : null;
  });
  const listed = useRef(false);
  if (typeof tabTarget === "string") listed.current = true;
  const closed = listed.current && tabTarget === null;
  const shut = useRef(closed);
  shut.current = closed;
  const address = useRef("");
  if (tabTarget) address.current = tabTarget;
  const bare = address.current.replace(/^https?:\/\//, "");
  const cut = bare.indexOf("/");

  const receive = (reply: Frame, gen: number) => {
    if (!active.current || gen !== generation.current) return;
    if (!reply.ok) return void (active.current = false, setError(refusal(reply)), setHeld(false));
    const firstOfGen = seq.current === -1;
    seq.current = reply.seq;
    if (firstOfGen && mutedRef.current) {
      Link.tabAudioMute?.(true);
      void run(["screen", id, tab, "mute"]).catch(() => {});
    }
    setDriver(reply.driver || "");
    if (reply.dialog) {
      const dialog = reply.dialog;
      const answer = (accept: boolean, prompt = "") => { void input("dialog", String(accept), prompt).then(() => ack(reply.seq, gen)); };
      const cancel = { text: "Cancel", style: "cancel" as const, onPress: () => answer(false) };
      if (dialog.type === "prompt") void askText("This page asks", dialog.prompt, { message: dialog.message, confirm: "OK" }).then((value) => answer(value !== null, value ?? ""));
      else Alert.alert("This page says", dialog.message, [...(dialog.type === "confirm" ? [cancel] : []), { text: "OK", onPress: () => answer(true) }]);
      return;
    }
    if (reply.idle) return ack(reply.seq, gen);
    const next = { ...reply, generation: gen };
    frameStore.set(next);
    setFrameMeta((was) => (was && was.w === reply.w && was.h === reply.h && was.generation === gen ? was : { w: reply.w, h: reply.h, generation: gen }));
    if (reply.d === drawn.current) { loaded.current = reply.seq; ack(reply.seq, gen); }
  };
  const ack = (n: number, gen: number) => {
    if (!active.current || generation.current !== gen) return;
    try { link.request({ op: "frame_ack", tab, seq: n }, (reply) => receive(reply, gen), 60_000); }
    catch { active.current = false; disconnected.current = true; setError("Not connected to your computer"); }
  };
  const stop = () => {
    active.current = false;
    generation.current++;
    Keyboard.dismiss();
    resetText();
    setHeld(false);
    Link.tabAudioStop?.();
    try { link.send({ op: "run", args: ["screen", id, tab, "stop"] }); } catch {}
  };
  const start = () => {
    if (active.current || shut.current) return;
    active.current = true;
    const gen = ++generation.current;
    handing.current = false;
    setBusy(false);
    seq.current = loaded.current = -1;
    drawn.current = null;
    resetText();
    setError(null);
    setHeld(false);
    try { link.request({ op: "run", args: ["screen", id, tab, "watch"] }, (reply) => receive(reply, gen), 60_000); }
    catch { active.current = false; disconnected.current = true; setError("Not connected to your computer"); }
  };
  useEffect(() => {
    const release = link.holdStream();
    Link.tabAudioMute?.(false);
    const onAudio = (frame: Frame) => {
      if (mutedRef.current || !active.current || frame.screenAudio !== tab || typeof frame.pcm !== "string") return;
      Link.tabAudioFeed?.(frame.pcm, typeof frame.rate === "number" ? frame.rate : 24_000, typeof frame.ch === "number" ? frame.ch : 1);
    };
    screenAudioHandlers.add(onAudio);
    start();
    const offClosed = onClosed(() => { active.current = false; disconnected.current = true; setHeld(false); Link.tabAudioStop?.(); setError("Reconnecting…"); });
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") { if (!active.current) start(); }
      else if (state === "background") stop();
    });
    return () => { clearTimeout(hintTimer.current); screenAudioHandlers.delete(onAudio); stop(); offClosed(); release(); app.remove(); };
  }, [id, tab]);
  // Reconnect ONLY after a disconnect when the link recovers (never spin on permanent refusal errors).
  useEffect(() => {
    if (ready && disconnected.current && !active.current && !closed) {
      disconnected.current = false;
      start();
    }
  }, [ready, closed]);
  useEffect(() => { if (closed) stop(); }, [closed]);

  const input = (kind: string, ...values: string[]): Promise<void> => {
    if (handing.current && kind !== "dialog") return Promise.resolve();
    if (kind === "click" || kind === "rightclick" || (kind === "key" && values[0] === "Tab")) resetText();
    const gen = generation.current;
    const sendOp = async () => {
      if (!latest.current.held || !active.current || generation.current !== gen) return;
      const reply = await run(["screen", id, tab, kind, ...values]);
      if (!reply.ok && active.current && generation.current === gen) setError(refusal(reply));
    };
    // Pointer move/scroll already self-coalesce 1-in-flight in Trackpad.tsx; don't let them head-of-line block clicks/keys.
    if (kind === "dialog" || kind === "move" || kind === "scroll") return sendOp();
    return (inputs.current = inputs.current.then(sendOp, sendOp));
  };
  const take = async () => {
    if (busy || !active.current) return;
    const gen = generation.current;
    const current = () => active.current && generation.current === gen && macNow() === pk;
    handing.current = true;
    setBusy(true);
    setError(null);
    setHint(false);
    try {
      await inputs.current;
      if (!current()) return;
      if (held && !driver) {
        // Non-agent computer tab: release local driving mode cleanly.
        resetText();
        Keyboard.dismiss();
        setHeld(false);
        return;
      }
      let args = ["tabs", id, "user", tab];
      if (held) {
        if (!address.current) return void setError("This tab closed.");
        args = ["tabs", id, "drive", tab, address.current, driver];
      }
      if (!current()) return;
      const reply = await signed(args);
      if (!current()) return;
      if (reply.ok) { resetText(); setHeld(!held); }
      else setError(refusal(reply));
    } finally { if (generation.current === gen) { handing.current = false; setBusy(false); } }
  };
  const edit = (value: string) => {
    const segments = (t: string) => typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter().segment(t)].map((part) => part.segment) : Array.from(t);
    const before = segments(editing.current), after = segments(value);
    let common = 0;
    while (common < before.length && common < after.length && before[common] === after[common]) common++;
    editing.current = value;
    setText(value);
    for (let at = common; at < before.length; at++) void input("key", "Backspace");
    if (after.length > common) void input("type", after.slice(common).join(""));
  };
  const flashHint = () => {
    setHint(true);
    clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setHint(false), 1800);
  };
  // A tab no agent drives is the user's: taken over at once, once per stream.
  const auto = useRef(-1);
  useEffect(() => {
    if (!frameMeta || held || driver || busy || closed || auto.current === frameMeta.generation) return;
    auto.current = frameMeta.generation;
    void take();
  }, [frameMeta?.generation, held, driver, busy, closed]);
  const go = async () => {
    const typed = (await askText("Open address", address.current, { confirm: "Go" }))?.trim();
    if (!typed) return;
    const scheme = LOCAL_HOST.test(typed) ? "http://" : "https://";
    const url = /^https?:\/\//i.test(typed) ? typed.replace(/^https?/i, (s) => s.toLowerCase()) : `${scheme}${typed}`;
    if (/\s/.test(url)) return void setError("That isn't a web address.");
    void input("navigate", url);
  };
  const press = (kind: string) => {
    void Haptics.selectionAsync();
    if (!held) return flashHint();
    void input(kind);
  };
  const toggleMute = () => {
    void Haptics.selectionAsync();
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    Link.tabAudioMute?.(next);
    if (active.current) void run(["screen", id, tab, next ? "mute" : "unmute"]).catch(() => {});
  };
  const showTake = !closed && (!!driver || !held);

  const leave = (to: () => void) => { stop(); to(); };
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={() => leave(onBack)}>
      <GestureHandlerRootView style={styles.page}>
        <SafeAreaView style={styles.page} edges={hud ? ["top", "bottom", "left", "right"] : []}>
          <KeyboardAvoidingView style={styles.page} behavior="padding">
            {hud ? (
              <View style={styles.bar}>
                <Round icon={ArrowLeft} label="Back to Tabs" onPress={() => { Keyboard.dismiss(); leave(onBack); }} />
                <Pressable style={styles.fill} accessibilityRole="button" accessibilityLabel="Open an address" disabled={!held} onPress={() => void go()}>
                  <View style={styles.urlPill}>
                    <Text style={styles.title} numberOfLines={1}>
                      {cut < 0 ? bare || "Live view" : bare.slice(0, cut)}
                      {cut < 0 ? null : <Text style={styles.path}>{bare.slice(cut).replace(/^\/$/, "")}</Text>}
                    </Text>
                  </View>
                </Pressable>
                <Round icon={muted ? VolumeOff : Volume} label={muted ? "Unmute tab sound" : "Mute tab sound"} onPress={toggleMute} />
                <Round icon={EyeOff} label="Hide controls" onPress={() => { Keyboard.dismiss(); setKeys(false); setHud(false); }} />
                <Round icon={X} label="Close live view" onPress={() => { Keyboard.dismiss(); leave(onClose); }} />
              </View>
            ) : null}

            {hud && (showTake || hint) ? (
              <View style={styles.subBar}>
                <Text style={styles.detail}>{hint ? "Tap Take over to interact" : driver ? (held ? "You’re driving the agent’s tab" : "An agent is driving this tab") : "Connecting…"}</Text>
                {showTake ? (
                  <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || !active.current }} disabled={busy || !active.current} onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); void take(); }}>
                    <Glass interactive style={[styles.pill, held && styles.pillActive]}>
                      <Text style={styles.label}>{busy ? "Changing…" : held ? "Give back" : "Take over"}</Text>
                    </Glass>
                  </Pressable>
                ) : null}
              </View>
            ) : null}

            <View style={styles.screen} onLayout={(e) => { setWidth(e.nativeEvent.layout.width); setHeight(e.nativeEvent.layout.height); }}>
              <Pad ref={pad} size={frameMeta && { w: frameMeta.w, h: frameMeta.h }} width={width} height={height} mode={mode} held={held && !busy} send={input} onBlocked={flashHint}>
                <LiveFrame
                  frameStore={frameStore}
                  closed={closed}
                  error={error}
                  onLoadFrame={(frame) => {
                    if (!active.current || generation.current !== frame.generation || loaded.current === frame.seq || seq.current !== frame.seq) return;
                    loaded.current = frame.seq;
                    drawn.current = frame.d;
                    ack(frame.seq, frame.generation);
                  }}
                  onErrorFrame={(frame) => {
                    if (active.current && generation.current === frame.generation && seq.current === frame.seq) {
                      stop();
                      setError("Couldn't display this frame. Try again.");
                    }
                  }}
                />
              </Pad>

              {closed && (
                <View style={styles.ended}>
                  <Text style={styles.endTitle}>This tab closed</Text>
                  <Text style={styles.endLine}>It closed on your computer.{frameMeta ? " This is its last frame." : ""}</Text>
                  <Pressable accessibilityRole="button" onPress={() => leave(onBack)} style={styles.endButton}>
                    <Glass interactive style={styles.pill}><Text style={styles.label}>Back to Tabs</Text></Glass>
                  </Pressable>
                </View>
              )}
              {!hud ? (
                <SafeAreaView edges={["top", "right"]} style={styles.show} pointerEvents="box-none">
                  <Round icon={Eye} label="Show controls" onPress={() => setHud(true)} />
                </SafeAreaView>
              ) : null}
            </View>

            {error && !closed && (
              <Pressable accessibilityRole="button" accessibilityLabel="Retry live view" onPress={() => { stop(); start(); }}>
                <Text style={styles.error}>{error} · Tap to retry</Text>
              </Pressable>
            )}

            {hud && held && keys && (
              <View style={styles.inputBar}>
                <TextInput
                  autoFocus
                  editable={!busy}
                  submitBehavior="submit"
                  placeholderTextColor={color.placeholder}
                  keyboardAppearance="dark"
                  selectionColor={color.link}
                  value={text}
                  onChangeText={edit}
                  placeholder="Type on the computer"
                  accessibilityLabel="Type on the computer"
                  autoCorrect={false}
                  autoCapitalize="none"
                  onSubmitEditing={() => void input("key", "Enter")}
                  onKeyPress={(e) => { if (e.nativeEvent.key === "Backspace" && !editing.current) void input("key", "Backspace"); }}
                  style={styles.input}
                />
                {EXTRA_KEYS.map((k) => (
                  <Pressable key={k} accessibilityRole="button" accessibilityLabel={`${k} key`} onPress={() => { void Haptics.selectionAsync(); void input("key", KEY_NAME[k]); }} style={styles.miniKey}>
                    <Text style={styles.miniKeyText}>{k}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {hud && !closed ? (
              <View style={styles.dockWrap}>
                <Glass style={styles.dock}>
                  <DockButton label="Back" icon={ChevronLeft} onPress={() => press("back")} />
                  <DockButton label="Forward" icon={ChevronRight} onPress={() => press("forward")} />
                  <DockButton label="Reload page" icon={Reload} onPress={() => press("reload")} />
                  <DockButton
                    label={mode === "cursor" ? "Trackpad mode, switch to Touch" : "Touch mode, switch to Trackpad"}
                    text={mode === "cursor" ? "Trackpad" : "Touch"}
                    onPress={() => { void Haptics.selectionAsync(); setMode((m) => (m === "cursor" ? "touch" : "cursor")); }}
                  />
                  {mode === "cursor" ? <DockButton label="Right-click" text="Right" onPress={() => { void Haptics.selectionAsync(); pad.current?.rightClick(); }} /> : null}
                  <DockButton label="Keyboard" text="Keys" on={keys} onPress={() => { void Haptics.selectionAsync(); if (!held) return flashHint(); if (keys) Keyboard.dismiss(); setKeys(!keys); }} />
                </Glass>
              </View>
            ) : null}
          </KeyboardAvoidingView>
        </SafeAreaView>
        <Asks />
      </GestureHandlerRootView>
    </Modal>
  );
}

function DockButton({ label, icon: Icon, text, on, onPress }: { label: string; icon?: ComponentType<IconProps>; text?: string; on?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={onPress} style={({ pressed }) => [styles.dockBtn, on && styles.dockOn, pressed && styles.pressed]}>
      {Icon ? <Icon width={16} height={16} color={color.foreground} /> : <Text style={[styles.dockLabel, on && styles.dockLabelOn]}>{text}</Text>}
    </Pressable>
  );
}
const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  fill: { flex: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  bar: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3), paddingVertical: space(1.5) },
  subBar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingBottom: space(1.5) },
  urlPill: { height: touch, borderRadius: touch / 2, backgroundColor: color.composer, paddingHorizontal: space(3), justifyContent: "center" },
  title: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  path: { fontWeight: fontWeight.normal, color: color.mutedForeground },
  dim: { opacity: 0.35 },
  ended: { position: "absolute", left: space(6), right: space(6), backgroundColor: color.composer, borderRadius: 16, padding: space(4), alignItems: "center", gap: space(1) },
  endTitle: { fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground },
  endLine: { fontSize: 15, color: color.mutedForeground, textAlign: "center" },
  endButton: { marginTop: space(2) },
  label: { fontSize: 14, fontWeight: fontWeight.medium, color: color.foreground },
  pill: { minHeight: 38, paddingHorizontal: space(3.5), borderRadius: radius.capsule, justifyContent: "center" },
  pillActive: { backgroundColor: color.fillActive },
  detail: { flex: 1, color: color.mutedForeground, fontSize: 13 },
  screen: { flex: 1, justifyContent: "center", alignItems: "stretch" },
  show: { position: "absolute", top: 0, right: 0, paddingTop: space(1), paddingRight: space(3) },
  error: { color: color.destructive, fontSize: 13, textAlign: "center", padding: space(2) },
  inputBar: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3), paddingVertical: space(2), borderTopWidth: 1, borderTopColor: color.border },
  input: { flex: 1, minHeight: 38, backgroundColor: color.composer, borderRadius: radius.control, paddingHorizontal: space(3), color: color.foreground, fontSize: 15 },
  miniKey: { minWidth: 34, height: 38, paddingHorizontal: 8, borderRadius: 10, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  miniKeyText: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
  dockWrap: { alignItems: "center", paddingHorizontal: space(3), paddingVertical: space(2) },
  dock: { flexDirection: "row", alignItems: "center", gap: space(1), paddingHorizontal: space(2), paddingVertical: space(1), borderRadius: radius.capsule },
  dockBtn: { minWidth: 40, height: 36, paddingHorizontal: 10, borderRadius: radius.capsule, alignItems: "center", justifyContent: "center" },
  dockOn: { backgroundColor: color.primary },
  pressed: { opacity: 0.65 },
  dockLabel: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
  dockLabelOn: { color: color.primaryFg },
});
