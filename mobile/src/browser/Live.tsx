// Live computer browser tab on iPhone: pinch-to-zoom & pan, landscape support, continuous throttled scroll while
// dragging, clean 44pt Liquid Glass top bar with Reload & Take over / Give back, auto-reconnect, and quick keys.
import { askText } from "../ask";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Image, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArrowLeft, Reload, X } from "../../../app/ui/src/icons";
import type { Frame } from "../../../app/shared/client";
import { signed } from "../act/act";
import { forMac } from "../compose/state";
import { Glass } from "../Glass";
import { linkOf, macNow, onClosed } from "../link";
import { lists, thread } from "../mac/mac";
import { refusal } from "../powers/powers";
import { color, fontWeight, radius, space, touch } from "../theme";

const SCROLL_THROTTLE_MS = 80;
const EXTRA_KEYS = ["Esc", "Tab", "↑", "↓"] as const;
const KEY_NAME: Record<(typeof EXTRA_KEYS)[number], string> = { Esc: "Escape", Tab: "Tab", "↑": "ArrowUp", "↓": "ArrowDown" };

export function Live({ id, tab, onBack, onClose }: { id: string; tab: string; onBack: () => void; onClose: () => void }) {
  const pk = useRef(macNow()).current;
  const link = linkOf(pk);
  const { run } = forMac(pk);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [driver, setDriver] = useState("");
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState(false);
  const [text, setText] = useState("");
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const active = useRef(false);
  const generation = useRef(0);
  const seq = useRef(-1);
  const loaded = useRef(-1);
  const drawn = useRef<string | null>(null);
  const latest = useRef({ held, frame, width, height, zoomed });
  latest.current = { held, frame, width, height, zoomed };
  const inputs = useRef(Promise.resolve());
  const handing = useRef(false);
  const editing = useRef("");
  const lastDrag = useRef({ dx: 0, dy: 0, at: 0 });
  const resetText = () => { editing.current = ""; setText(""); };

  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const pushed = useSyncExternalStore(thread.subscribe, thread.get);
  const tabs = pushed?.id === id ? pushed.session?.tabs : undefined;
  const shown = tabs?.open.find((each) => each.id === tab);
  const listed = useRef(false);
  if (shown) listed.current = true;
  const closed = listed.current && !shown;
  const shut = useRef(closed);
  shut.current = closed;
  const address = useRef("");
  if (shown?.target) address.current = shown.target;
  const bare = address.current.replace(/^https?:\/\//, "");
  const cut = bare.indexOf("/");

  const receive = (reply: Frame, gen: number) => {
    if (!active.current || gen !== generation.current) return;
    if (!reply.ok) return void (active.current = false, setError(refusal(reply)), setHeld(false));
    seq.current = reply.seq;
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
    setFrame({ ...reply, generation: gen });
    if (reply.d === drawn.current) { loaded.current = reply.seq; ack(reply.seq, gen); }
  };
  const ack = (n: number, gen: number) => {
    if (!active.current || generation.current !== gen) return;
    try { link.request({ op: "frame_ack", tab, seq: n }, (reply) => receive(reply, gen), 60_000); }
    catch { setError("Not connected to your computer"); }
  };
  const stop = () => {
    active.current = false;
    generation.current++;
    Keyboard.dismiss();
    resetText();
    setHeld(false);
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
    catch { active.current = false; setError("Not connected to your computer"); }
  };
  useEffect(() => {
    const release = link.holdStream();
    start();
    const offClosed = onClosed(() => { active.current = false; setHeld(false); setError("Reconnecting…"); });
    const app = AppState.addEventListener("change", (state) => state === "active" ? start() : stop());
    return () => { stop(); offClosed(); release(); app.remove(); };
  }, [id, tab]);
  // Auto-reconnect as soon as the Mac link returns.
  useEffect(() => {
    if (ready && !active.current && !closed && error) start();
  }, [ready, closed, error]);
  useEffect(() => { if (closed) stop(); }, [closed]);

  const input = (kind: string, ...values: string[]): Promise<void> => {
    if (handing.current && kind !== "dialog") return Promise.resolve();
    if (kind === "click" || (kind === "key" && values[0] === "Tab")) resetText();
    const gen = generation.current;
    const sendOp = async () => {
      if (!latest.current.held || !active.current || generation.current !== gen) return;
      const reply = await run(["screen", id, tab, kind, ...values]);
      if (!reply.ok && active.current && generation.current === gen) setError(refusal(reply));
    };
    if (kind === "dialog") return sendOp();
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
        if (!shown?.target) return void setError("This tab closed.");
        args = ["tabs", id, "drive", tab, shown.target, driver];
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
    setTimeout(() => setHint(false), 1800);
  };
  // When zoomed in (> 1.05x), let native ScrollView handle panning and reserve single taps for clicks.
  const gesture = useRef(PanResponder.create({
    onStartShouldSetPanResponder: (e) => e.nativeEvent.touches.length === 1 && latest.current.held && !latest.current.zoomed,
    onMoveShouldSetPanResponder: (e, g) => e.nativeEvent.touches.length === 1 && latest.current.held && !latest.current.zoomed && (Math.abs(g.dx) > 4 || Math.abs(g.dy) > 4),
    onPanResponderGrant: () => { lastDrag.current = { dx: 0, dy: 0, at: Date.now() }; },
    onPanResponderMove: (_e, move) => {
      const { frame, width, height } = latest.current;
      if (!frame || !width || !height) return;
      const now = Date.now();
      if (now - lastDrag.current.at < SCROLL_THROTTLE_MS) return;
      const ddx = move.dx - lastDrag.current.dx;
      const ddy = move.dy - lastDrag.current.dy;
      if (Math.abs(ddx) + Math.abs(ddy) < 4) return;
      lastDrag.current = { dx: move.dx, dy: move.dy, at: now };
      const scale = Math.min(width / frame.w, height / frame.h);
      void input("scroll", String(-ddx / scale), String(-ddy / scale));
    },
    onPanResponderRelease: (event, move) => {
      const { frame, width, height } = latest.current;
      if (!frame || !width || !height) return;
      const scale = Math.min(width / frame.w, height / frame.h);
      if (Math.abs(move.dx) + Math.abs(move.dy) > 8) {
        const ddx = move.dx - lastDrag.current.dx;
        const ddy = move.dy - lastDrag.current.dy;
        if (Math.abs(ddx) + Math.abs(ddy) > 2) void input("scroll", String(-ddx / scale), String(-ddy / scale));
      } else {
        const x = (event.nativeEvent.locationX - (width - frame.w * scale) / 2) / scale;
        const y = (event.nativeEvent.locationY - (height - frame.h * scale) / 2) / scale;
        if (x >= 0 && y >= 0 && x < frame.w && y < frame.h) void input("click", String(x), String(y));
      }
    },
  })).current;

  const tapAt = (lx: number, ly: number) => {
    if (!held) return flashHint();
    if (!frame || !width || !height) return;
    const scale = Math.min(width / frame.w, height / frame.h);
    const x = (lx - (width - frame.w * scale) / 2) / scale;
    const y = (ly - (height - frame.h * scale) / 2) / scale;
    if (x >= 0 && y >= 0 && x < frame.w && y < frame.h) void input("click", String(x), String(y));
  };

  const leave = (to: () => void) => { stop(); to(); };
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={() => leave(onBack)}>
      <SafeAreaView style={styles.page} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={styles.page} behavior="padding">
          <View style={styles.bar}>
            <Pressable accessibilityRole="button" accessibilityLabel="Back to Tabs" onPressIn={Keyboard.dismiss} onPress={() => leave(onBack)}>
              <Glass interactive style={styles.round}><ArrowLeft width={17} height={17} color={color.foreground} /></Glass>
            </Pressable>
            <View style={styles.urlPill}>
              <Text style={styles.title} numberOfLines={1}>
                {cut < 0 ? bare || "Live view" : bare.slice(0, cut)}
                {cut < 0 ? null : <Text style={styles.path}>{bare.slice(cut).replace(/^\/$/, "")}</Text>}
              </Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="Reconnect live view" onPress={() => { void Haptics.selectionAsync(); stop(); start(); }}>
              <Glass interactive style={styles.round}><Reload width={16} height={16} color={color.foreground} /></Glass>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Close live view" onPressIn={Keyboard.dismiss} onPress={() => leave(onClose)}>
              <Glass interactive style={styles.round}><X width={17} height={17} color={color.foreground} /></Glass>
            </Pressable>
          </View>

          {!closed && (
            <View style={styles.subBar}>
              <Text style={styles.detail}>{hint ? "Tap Take over to interact" : held ? "You’re driving · pinch to zoom" : driver ? "Agent’s tab · pinch to zoom" : "Live tab · pinch to zoom"}</Text>
              <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || !active.current }} disabled={busy || !active.current} onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); void take(); }}>
                <Glass interactive style={[styles.pill, held && styles.pillActive]}>
                  <Text style={styles.label}>{busy ? "Changing…" : held ? (driver ? "Give back" : "Stop driving") : "Take over"}</Text>
                </Glass>
              </Pressable>
            </View>
          )}

          <View style={styles.screen} onLayout={(e) => { setWidth(e.nativeEvent.layout.width); setHeight(e.nativeEvent.layout.height); }}>
            <ScrollView
              style={styles.fill}
              contentContainerStyle={styles.zoomContent}
              minimumZoomScale={1}
              maximumZoomScale={5}
              centerContent
              bouncesZoom
              showsHorizontalScrollIndicator={false}
              showsVerticalScrollIndicator={false}
              scrollEventThrottle={32}
              onScroll={(e) => setZoomed((e.nativeEvent.zoomScale ?? 1) > 1.05)}
            >
              <Pressable onPress={(e) => tapAt(e.nativeEvent.locationX, e.nativeEvent.locationY)} style={{ width: Math.max(1, width), height: Math.max(1, height), justifyContent: "center", alignItems: "center" }} {...gesture.panHandlers}>
                {frame ? (
                  <Image
                    pointerEvents="none"
                    style={[StyleSheet.absoluteFill, closed && styles.dim]}
                    resizeMode="contain"
                    source={{ uri: `data:image/jpeg;base64,${frame.d}` }}
                    onLoad={() => {
                      if (!active.current || generation.current !== frame.generation || loaded.current === frame.seq || seq.current !== frame.seq) return;
                      loaded.current = frame.seq;
                      drawn.current = frame.d;
                      ack(frame.seq, frame.generation);
                    }}
                    onError={() => { if (active.current && generation.current === frame.generation && seq.current === frame.seq) { stop(); setError("Couldn't display this frame. Try again."); } }}
                  />
                ) : (
                  <Text style={styles.detail}>{closed ? "" : error ? "Live view paused" : "Opening the computer’s tab…"}</Text>
                )}
              </Pressable>
            </ScrollView>

            {closed && (
              <View style={styles.ended}>
                <Text style={styles.endTitle}>This tab closed</Text>
                <Text style={styles.endLine}>It closed on your computer.{frame ? " This is its last frame." : ""}</Text>
                <Pressable accessibilityRole="button" onPress={() => leave(onBack)} style={styles.endButton}>
                  <Glass interactive style={styles.pill}><Text style={styles.label}>Back to Tabs</Text></Glass>
                </Pressable>
              </View>
            )}
          </View>

          {error && !closed && (
            <Pressable accessibilityRole="button" accessibilityLabel="Retry live view" onPress={() => { stop(); start(); }}>
              <Text style={styles.error}>{error} · Tap to retry</Text>
            </Pressable>
          )}

          {held && (
            <View style={styles.inputBar}>
              <TextInput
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
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  fill: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3), paddingVertical: space(1.5) },
  subBar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingBottom: space(1.5) },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  urlPill: { flex: 1, height: touch, borderRadius: touch / 2, backgroundColor: color.composer, paddingHorizontal: space(3), justifyContent: "center" },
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
  screen: { flex: 1, justifyContent: "center", alignItems: "center" },
  zoomContent: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  error: { color: color.destructive, fontSize: 13, textAlign: "center", padding: space(2) },
  inputBar: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(3), paddingVertical: space(2), borderTopWidth: 1, borderTopColor: color.border },
  input: { flex: 1, minHeight: 38, backgroundColor: color.composer, borderRadius: radius.control, paddingHorizontal: space(3), color: color.foreground, fontSize: 15 },
  miniKey: { minWidth: 34, height: 38, paddingHorizontal: 8, borderRadius: 10, backgroundColor: color.fill, alignItems: "center", justifyContent: "center" },
  miniKeyText: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
});
