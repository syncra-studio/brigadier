// The computer's tab, kept at its own viewport size: fit the frame and map touches back to it. Once it closes there its
// last frame stays, dimmed, under "This tab closed" [w08].
import { askText } from "../ask";
import * as Haptics from "expo-haptics";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, AppState, Image, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { ArrowLeft, X } from "../../../app/ui/src/icons";
import type { Frame } from "../../../app/shared/client";
import { signed } from "../act/act";
import { forMac } from "../compose/state";
import { Glass } from "../Glass";
import { linkOf, macNow, onClosed } from "../link";
import { thread } from "../mac/mac";
import { refusal } from "../powers/powers";
import { type Way, wayWords } from "../site/site";
import { color, fontWeight, space } from "../theme";

export function Live({ id, tab, onBack, onClose }: { id: string; tab: string; onBack: () => void; onClose: () => void }) {
  const pk = useRef(macNow()).current;
  const link = linkOf(pk);
  const { run } = forMac(pk);
  const [frame, setFrame] = useState<Frame | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const [driver, setDriver] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [fps, setFps] = useState(0);
  const [width, setWidth] = useState(0);
  const [height, setHeight] = useState(0);
  const active = useRef(false);
  const generation = useRef(0);
  const seq = useRef(-1);
  const loaded = useRef(-1);
  const drawn = useRef<string | null>(null);
  const latest = useRef({ held, frame, width, height });
  latest.current = { held, frame, width, height };
  const received = useRef<number[]>([]);
  const inputs = useRef(Promise.resolve());
  const handing = useRef(false);
  const editing = useRef("");
  const resetText = () => { editing.current = ""; setText(""); };
  // Its tab as the thread's push lists it: listed once and gone from the open ones since, it closed on the computer. One
  // a link opened just now may not be listed yet.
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
    // The native Image does not load again when a new frame has the same JPEG.
    if (reply.d === drawn.current) { loaded.current = reply.seq; ack(reply.seq, gen); }
    const now = Date.now();
    received.current = [...received.current.filter((at) => now - at < 1000), now];
    setFps(received.current.length);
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
    setFrame(null);
    setHeld(false);
    try { link.request({ op: "run", args: ["screen", id, tab, "watch"] }, (reply) => receive(reply, gen), 60_000); }
    catch { active.current = false; setError("Not connected to your computer"); }
  };
  useEffect(() => {
    const release = link.holdStream();
    start();
    const closed = onClosed(() => { active.current = false; setHeld(false); setError("Not connected to your computer"); });
    const timer = setInterval(() => setFps(received.current.filter((at) => Date.now() - at < 1000).length), 1000);
    const app = AppState.addEventListener("change", (state) => state === "active" ? start() : stop());
    return () => { stop(); closed(); release(); clearInterval(timer); app.remove(); };
  }, [id, tab]);
  useEffect(() => { if (closed) stop(); }, [closed]);

  const input = (kind: string, ...values: string[]): Promise<void> => {
    if (handing.current && kind !== "dialog") return Promise.resolve();
    if (kind === "click" || kind === "key" && values[0] === "Tab") resetText();
    const gen = generation.current;
    const send = async () => {
      if (!latest.current.held || !active.current || generation.current !== gen) return;
      const reply = await run(["screen", id, tab, kind, ...values]);
      if (!reply.ok && active.current && generation.current === gen) setError(refusal(reply));
    };
    if (kind === "dialog") return send();
    return inputs.current = inputs.current.then(send, send);
  };
  const take = async () => {
    if (busy || !active.current) return;
    const gen = generation.current;
    const current = () => active.current && generation.current === gen && macNow() === pk;
    handing.current = true;
    setBusy(true);
    setError(null);
    try {
      await inputs.current;
      if (!current()) return;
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
    const segments = (text: string) => typeof Intl.Segmenter === "function" ? [...new Intl.Segmenter().segment(text)].map((part) => part.segment) : Array.from(text);
    const before = segments(editing.current), after = segments(value);
    let common = 0;
    while (common < before.length && common < after.length && before[common] === after[common]) common++;
    editing.current = value;
    setText(value);
    for (let at = common; at < before.length; at++) void input("key", "Backspace");
    if (after.length > common) void input("type", after.slice(common).join(""));
  };
  const gesture = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => latest.current.held,
    onMoveShouldSetPanResponder: () => latest.current.held,
    onPanResponderRelease: (event, move) => {
      const { frame, width, height } = latest.current;
      if (!frame || !width || !height) return;
      const scale = Math.min(width / frame.w, height / frame.h);
      if (Math.abs(move.dx) + Math.abs(move.dy) > 8) {
        void input("scroll", String(-move.dx / scale), String(-move.dy / scale));
      } else {
        const x = (event.nativeEvent.locationX - (width - frame.w * scale) / 2) / scale;
        const y = (event.nativeEvent.locationY - (height - frame.h * scale) / 2) / scale;
        if (x >= 0 && y >= 0 && x < frame.w && y < frame.h) void input("click", String(x), String(y));
      }
    },
  })).current;
  const leave = (to: () => void) => { stop(); to(); };
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={() => leave(onBack)}>
      <SafeAreaView style={styles.page} edges={["top", "bottom"]}>
        <KeyboardAvoidingView style={styles.page} behavior="padding">
          <View style={styles.bar}>
            <Pressable accessibilityRole="button" accessibilityLabel="Back to Tabs" onPressIn={Keyboard.dismiss} onPress={() => leave(onBack)}><Glass interactive style={styles.round}><ArrowLeft width={17} height={17} color={color.foreground} /></Glass></Pressable>
            <Text style={styles.title} numberOfLines={1}>{cut < 0 ? bare || "Live view" : bare.slice(0, cut)}{cut < 0 ? null : <Text style={styles.path}>{bare.slice(cut).replace(/^\/$/, "")}</Text>}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close live view" onPressIn={Keyboard.dismiss} onPress={() => leave(onClose)}><Glass interactive style={styles.round}><X width={17} height={17} color={color.foreground} /></Glass></Pressable>
          </View>
          {!closed && <View style={styles.bar}>
            <Text style={styles.detail}>{held ? "You’re driving" : driver ? "Agent’s tab" : "Computer’s tab"}</Text>
            {(!held || !!driver) && <Pressable accessibilityRole="button" accessibilityState={{ disabled: busy || !active.current }} disabled={busy || !active.current} onPress={() => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); void take(); }}>
              <Glass interactive style={styles.pill}><Text style={styles.label}>{busy ? "Changing…" : held ? "Give back" : "Take over"}</Text></Glass>
            </Pressable>}
          </View>}
          <View style={styles.screen} onLayout={(e) => { setWidth(e.nativeEvent.layout.width); setHeight(e.nativeEvent.layout.height); }} {...gesture.panHandlers} accessibilityLabel="Computer browser tab. Take over to tap or pan to scroll.">
            {frame ? <Image pointerEvents="none" style={[StyleSheet.absoluteFill, closed && styles.dim]} resizeMode="contain" source={{ uri: `data:image/jpeg;base64,${frame.d}` }} onLoad={() => {
              if (!active.current || generation.current !== frame.generation || loaded.current === frame.seq || seq.current !== frame.seq) return;
              loaded.current = frame.seq;
              drawn.current = frame.d;
              ack(frame.seq, frame.generation);
            }} onError={() => { if (active.current && generation.current === frame.generation && seq.current === frame.seq) { stop(); setError("Couldn't display this frame. Try again."); } }} /> : <Text style={styles.detail}>{closed ? "" : error ? "Live view paused" : "Opening the computer’s tab…"}</Text>}
            {closed && <View style={styles.ended}>
              <Text style={styles.endTitle}>This tab closed</Text>
              <Text style={styles.endLine}>It closed on your computer.{frame ? " This is its last frame." : ""}</Text>
              <Pressable accessibilityRole="button" onPress={() => leave(onBack)} style={styles.endButton}><Glass interactive style={styles.pill}><Text style={styles.label}>Back to Tabs</Text></Glass></Pressable>
            </View>}
          </View>
          {error && !closed && <Pressable accessibilityRole="button" accessibilityLabel="Retry live view" onPress={() => { stop(); start(); }}><Text style={styles.error}>{error} · Try again</Text></Pressable>}
          {held && <View style={styles.bar}>
            <TextInput editable={!busy} submitBehavior="submit" placeholderTextColor={color.placeholder} value={text} onChangeText={edit} placeholder="Type on the computer" accessibilityLabel="Type on the computer" autoCorrect={false} autoCapitalize="none" onSubmitEditing={() => void input("key", "Enter")} onKeyPress={(e) => { if (e.nativeEvent.key === "Backspace" && !editing.current) void input("key", "Backspace"); }} style={styles.input} />
            <Pressable accessibilityRole="button" accessibilityLabel="Tab key" onPress={() => void input("key", "Tab")}><Glass interactive style={styles.pill}><Text style={styles.label}>Tab</Text></Glass></Pressable>
          </View>}
          <Text style={styles.route}>{frame && !closed ? `${wayWords(frame as unknown as Way)} · ${fps} fps` : ""}</Text>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2) },
  round: { width: 36, height: 36, borderRadius: 18, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, textAlign: "center", fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground },
  path: { fontWeight: fontWeight.normal, color: color.mutedForeground },
  dim: { opacity: 0.35 },
  ended: { position: "absolute", left: space(6), right: space(6), backgroundColor: color.composer, borderRadius: 16, padding: space(4), alignItems: "center", gap: space(1) },
  endTitle: { fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground },
  endLine: { fontSize: 15, color: color.mutedForeground, textAlign: "center" },
  endButton: { marginTop: space(2) },
  label: { fontSize: 15, color: color.foreground },
  pill: { minHeight: 36, paddingHorizontal: space(3), borderRadius: 18, justifyContent: "center" },
  detail: { flex: 1, color: color.mutedForeground, fontSize: 13 },
  screen: { flex: 1, justifyContent: "center", alignItems: "center" },
  error: { color: color.destructive, fontSize: 13, textAlign: "center", padding: space(2) },
  input: { flex: 1, minHeight: 36, backgroundColor: color.composer, borderRadius: 12, paddingHorizontal: space(3), color: color.foreground, fontSize: 15 },
  route: { color: color.mutedForeground, fontSize: 12, textAlign: "center", paddingHorizontal: space(4), paddingVertical: space(2) },
});
