// Full-screen native iOS Simulator & Android Emulator workspace on iPhone: decodes zero-B-frame VideoToolbox H.264
// streams via native AVSampleBufferDisplayLayer (SimView), forwards direct touch/drag/edge/multi-touch gestures via
// sim_input, auto-adapts resolution on Relay, and gives one-thumb Liquid Glass hardware controls + device picker.
import * as Haptics from "expo-haptics";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Frame } from "../../../app/shared/client";
import { DEVICE_WORDS as W, type DeviceState, type Edge, type Listed, type Platform, type SimPush } from "../../../app/shared/device";
import { ArrowLeft, ChevronDown, Phone, Reload, X } from "../../../app/ui/src/icons";
import Link, { SimView } from "../../modules/link";
import { DialogButton } from "../Button";
import { Glass } from "../Glass";
import { macNow, way } from "../link";
import { useLiveStream } from "../site/stream";
import { deviceShown } from "../mac/focus";
import { lists, simHandlers } from "../mac/mac";
import { useSheetHold } from "../sheets/hold";
import { color, fontWeight, radius, space, touch } from "../theme";
import { Dock } from "./Dock";
import { LookingBar, useLooking } from "./Looking";
import { deviceStateCopy, edgeOf, fitRect, type Layout, stateCanRetry, stateIsError, stateSpinning, unturn } from "../../../app/shared/device-screen";

export function DeviceScreen({ id, initialDevice, onBack, onClose, onOpenChat }: { id: string; initialDevice?: string; onBack?: () => void; onClose: () => void; onOpenChat: (chat: string, title: string) => void }) {
  useSheetHold();
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((r) => r.id === id));
  const { link, stream } = useLiveStream();
  const { ask, send, request } = link;
  const project = row?.project ?? "";
  const route = useSyncExternalStore(way.subscribe, way.get);
  const relayed = route.via === "relay";

  const [devices, setDevices] = useState<Listed[] | null>(null);
  const [deviceId, setDeviceId] = useState<string>(initialDevice ?? "");
  const [pickerOpen, setPickerOpen] = useState(!initialDevice);
  const [watchId, setWatchId] = useState<string>("");
  const [platform, setPlatform] = useState<Platform>("ios");
  const [devState, setDevState] = useState<DeviceState>({ kind: "starting" });
  const [frameDim, setFrameDim] = useState<{ w: number; h: number } | null>(null);
  const [pausedStream, setPausedStream] = useState(false);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const [typedText, setTypedText] = useState("");
  const [tapDot, setTapDot] = useState<{ x: number; y: number; key: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [box, setBox] = useState<Layout>({ width: 0, height: 0 });
  // The device being booted, whose watch waits for its boot; kept after a failed one, so Retry boots again.
  const [booting, setBooting] = useState("");

  const deviceIdRef = useRef(deviceId);
  deviceIdRef.current = deviceId;
  useEffect(() => (deviceShown(id, deviceId), () => deviceShown(id, "")), [id, deviceId]);
  const watchRef = useRef("");
  const watchGen = useRef(0);
  const mounted = useRef(true);
  const watchStream = useRef(-1);
  const [attempt, setAttempt] = useState(0);
  const retried = useRef(false);
  const previous = useRef("");
  const earlyPushes = useRef<Map<string, SimPush[]>>(new Map());
  const keyframeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const boxRef = useRef(box);
  boxRef.current = box;
  const frameRef = useRef(frameDim);
  frameRef.current = frameDim;
  // Quarter turns the picture already has (the emulator's): each press maps through the turn shown then.
  const rotRef = useRef(0);
  const platformRef = useRef(platform);
  platformRef.current = platform;
  const dragging = useRef<{ edge?: Edge; last?: { x: number; y: number }; lastAt: number; multi?: { x: number; y: number }[] }>({ lastAt: 0 });
  const lastEdit = useRef("");
  const tapTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(tapTimer.current);
      clearTimeout(keyframeTimer.current);
      earlyPushes.current.clear();
    };
  }, []);

  const loadDevices = useCallback(async () => {
    if (stream < 0 || stream !== link.streamNow()) return;
    try {
      const reply = await ask({ op: "sim_devices", project, session: id });
      if (!mounted.current || stream !== link.streamNow()) return;
      if (!reply.ok) {
        setListError(String(reply.error ?? "Couldn't read devices"));
        setDevices([]);
        return;
      }
      const list = (Array.isArray(reply.devices) ? reply.devices : []) as Listed[];
      setDevices(list);
      setListError(null);
      const cur = deviceIdRef.current;
      const match = cur ? list.find((d) => d.id === cur || d.name === cur) : list.find((d) => d.booted);
      if (match) {
        if (match.id !== cur) setDeviceId(match.id);
        setPlatform(match.platform);
        if (!cur) setPickerOpen(false);
      }
    } catch {
      if (!mounted.current || stream !== link.streamNow()) return;
      setListError("Not connected to your computer");
      setDevices([]);
    }
  }, [project, id, stream]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);
  const reload = useCallback(() => void loadDevices(), [loadDevices]);
  const { looking, lookingRef, refused, onRefused, onLooking } = useLooking(devices?.find((d) => d.id === deviceId), reload);

  const applyPush = useCallback((push: SimPush) => {
    if (push.ev === "frame") rotRef.current = push.rot ?? push.turn ?? 0;
    if (push.ev === "frame" && push.codec !== "native") {
      if (!frameRef.current && push.codec === "h264" && push.key === false) return;
      clearTimeout(keyframeTimer.current);
      retried.current = false;
      const turns = ((push.rot ?? 0) + (push.turn ?? 0)) % 2;
      const w = turns ? push.h : push.w;
      const h = turns ? push.w : push.h;
      if (!frameRef.current || frameRef.current.w !== w || frameRef.current.h !== h) setFrameDim(frameRef.current = { w, h });
      Link.simFrame?.(push.sim, push.codec, push.data, push.rot ?? 0, push.turn ?? 0);
    } else if (push.ev === "state") {
      setDevState(push.state);
      if ("looking" in push) onLooking(push.looking ?? null);
    } else if (push.ev === "tap") {
      const key = Date.now();
      setTapDot({ x: push.x, y: push.y, key });
      clearTimeout(tapTimer.current);
      tapTimer.current = setTimeout(() => setTapDot((cur) => (cur?.key === key ? null : cur)), 550);
    } else if (push.ev === "ended") {
      clearTimeout(keyframeTimer.current);
      if (push.retry !== false && !retried.current) {
        retried.current = true;
        setAttempt((n) => n + 1);
      } else setError(push.error || "Stream ended");
    }
  }, [onLooking]);

  const stopWatch = useCallback(() => {
    watchGen.current++;
    clearTimeout(keyframeTimer.current);
    earlyPushes.current.clear();
    const w = watchRef.current;
    watchRef.current = "";
    setWatchId("");
    setFrameDim(frameRef.current = null);
    if (w) {
      Link.simReset?.(w);
      if (watchStream.current === link.streamNow()) try { send({ op: "sim_watch", watch: w, stop: true }); } catch {}
    }
    watchStream.current = -1;
    dragging.current = { lastAt: 0 };
  }, [link]);

  const startWatch = useCallback(async (dev: string, again = false) => {
    stopWatch();
    if (!dev || pausedStream || stream < 0 || stream !== link.streamNow()) return;
    const gen = ++watchGen.current;
    setError(null);
    watchStream.current = stream;
    setDevState({ kind: again ? "reconnecting" : "starting" });
    try {
      const side = way.get().via === "relay" ? 480 : 1080;
      const reply = await ask({ op: "sim_watch", device: dev, project, session: id, side, ...(again ? { again: true } : {}) }, 90_000);
      if (stream !== link.streamNow()) return;
      if (!mounted.current || gen !== watchGen.current) {
        if (reply.ok && typeof reply.watch === "string") try { send({ op: "sim_watch", watch: reply.watch, stop: true }); } catch {}
        return;
      }
      if (!reply.ok || typeof reply.watch !== "string") {
        setError(String(reply.error ?? "Couldn't stream device"));
        return;
      }
      previous.current = dev;
      watchRef.current = reply.watch;
      setWatchId(reply.watch);
      if (reply.platform === "android" || reply.platform === "ios") setPlatform(reply.platform);
      const queued = earlyPushes.current.get(reply.watch);
      earlyPushes.current.clear();
      if (queued) for (const item of queued) { applyPush(item); if (item.ev === "ended") return; }
      if (!frameRef.current) {
        try { send({ op: "sim_input", watch: reply.watch, keyframe: true }); } catch {}
        keyframeTimer.current = setTimeout(() => {
          if (watchRef.current === reply.watch && !frameRef.current) {
            applyPush({ ev: "ended", sim: reply.watch, error: "No picture arrived from your computer." });
          }
        }, 10_000);
      }
    } catch {
      if (mounted.current && gen === watchGen.current) setError("Not connected to your computer");
    }
  }, [id, project, stream, pausedStream, stopWatch, applyPush]);

  useEffect(() => {
    if (stream < 0 && !booting) {
      setError(null);
      setDevState({ kind: "reconnecting" });
    } else if (deviceId && !pausedStream && booting !== deviceId) {
      void startWatch(deviceId, retried.current || previous.current === deviceId);
    }
    return stopWatch;
  }, [stream, deviceId, pausedStream, booting, attempt, startWatch, stopWatch]);

  useEffect(() => {
    const handler = (raw: Frame) => {
      const push = raw as SimPush;
      if (!push.sim || watchStream.current < 0 || watchStream.current !== link.streamNow()) return;
      if (!watchRef.current) {
        const list = earlyPushes.current.get(push.sim) ?? [];
        if (list.length >= 8) list.shift();
        list.push(push);
        earlyPushes.current.set(push.sim, list);
        return;
      }
      if (push.sim !== watchRef.current) return;
      applyPush(push);
    };
    simHandlers.add(handler);
    return () => { simHandlers.delete(handler); };
  }, [applyPush]);

  const sendInput = useCallback((body: Record<string, unknown>) => {
    const w = watchRef.current;
    // Looking on, only the picture's own asks go: the rest Rust refuses.
    if (!w || link.pk !== macNow() || watchStream.current !== link.streamNow() || (lookingRef.current && !("keyframe" in body))) return;
    // Moves ride on their press's answer; the rest are asked, so a refusal still arriving is shown.
    const quiet = (body.press as { phase?: string } | undefined)?.phase === "move" || "keyframe" in body;
    try {
      if (quiet) send({ op: "sim_input", watch: w, ...body });
      else request({ op: "sim_input", watch: w, ...body }, onRefused);
    } catch {}
  }, [lookingRef, onRefused]);

  // The picker unmounts the native decoder. Ask once when it comes back.
  useEffect(() => {
    if (!pickerOpen && watchRef.current) sendInput({ keyframe: true });
  }, [pickerOpen]);

  const control = useCallback(async (body: Record<string, unknown>) => {
    if (!deviceId || stream < 0 || stream !== link.streamNow()) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    try {
      const reply = await ask({ op: "sim_control", device: deviceId, project, session: id, ...body });
      if (!reply.ok && !onRefused(reply)) Alert.alert("Device control failed", String(reply.error ?? "Unknown error"));
      return reply;
    } catch {
      Alert.alert("Not connected", "Reconnect to your computer to control the simulator.");
      return null;
    }
  }, [deviceId, id, project, onRefused, stream]);

  const toNorm = (lx: number, ly: number) => {
    const r = fitRect(boxRef.current, frameRef.current);
    if (!r.w || !r.h) return null;
    const x = (lx - r.x) / r.w;
    const y = (ly - r.y) / r.h;
    if (!Number.isFinite(x + y) || x < -0.05 || x > 1.05 || y < -0.05 || y > 1.05) return null;
    const [u, v] = [Math.max(0, Math.min(1, x)), Math.max(0, Math.min(1, y))];
    const [dx, dy] = unturn(u, v, rotRef.current);
    // `x`, `y` the device's own point; `u`, `v` where it shows, which picks the edge (desktop's live.tsx press).
    return { x: dx, y: dy, u, v };
  };

  const finishPan = (point: { x: number; y: number } | null, keepEdge: boolean) => {
    if (dragging.current.multi) {
      sendInput({ touches: dragging.current.multi.map((pt, i) => ({ id: i + 1, x: pt.x, y: pt.y, down: false })) });
    } else if (dragging.current.last) {
      const p = point ?? dragging.current.last;
      sendInput({ press: { phase: "up", x: p.x, y: p.y, ...(keepEdge && dragging.current.edge ? { edge: dragging.current.edge } : {}) } });
    }
    dragging.current = { lastAt: 0 };
  };

  const pair = (touches: readonly { locationX: number; locationY: number }[]) => {
    const [a, b] = touches.slice(0, 2).map((t) => toNorm(t.locationX, t.locationY));
    if (!a || !b) return;
    if (dragging.current.last) finishPan(null, false);
    dragging.current.multi = [a, b];
    sendInput({ touches: [a, b].map(({ x, y }, i) => ({ id: i + 1, x, y, down: true })) });
  };
  const pan = useMemo(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => Boolean(watchRef.current && frameRef.current),
      onMoveShouldSetPanResponder: () => Boolean(watchRef.current && frameRef.current),
      onPanResponderGrant: (e) => {
        if (e.nativeEvent.touches.length >= 2) return pair(e.nativeEvent.touches);
        const p = toNorm(e.nativeEvent.locationX, e.nativeEvent.locationY);
        if (!p) return;
        const edge = platformRef.current === "ios" ? edgeOf(p.u, p.v, rotRef.current) : undefined;
        dragging.current = { edge, last: p, lastAt: Date.now() };
        sendInput({ press: { phase: "down", x: p.x, y: p.y, ...(edge ? { edge } : {}) } });
      },
      onPanResponderMove: (e) => {
        const now = Date.now();
        if (now - dragging.current.lastAt < 16) return;
        dragging.current.lastAt = now;
        if (e.nativeEvent.touches.length >= 2) return pair(e.nativeEvent.touches);
        const p = toNorm(e.nativeEvent.locationX, e.nativeEvent.locationY);
        if (!p || !dragging.current.last || dragging.current.multi) return;
        dragging.current.last = p;
        sendInput({ press: { phase: "move", x: p.x, y: p.y, ...(dragging.current.edge ? { edge: dragging.current.edge } : {}) } });
      },
      onPanResponderRelease: (e) => finishPan(toNorm(e.nativeEvent.locationX, e.nativeEvent.locationY), true),
      onPanResponderTerminate: (e) => finishPan(toNorm(e.nativeEvent.locationX, e.nativeEvent.locationY), false),
    }), [sendInput]);

  const onType = (next: string) => {
    const prev = lastEdit.current;
    let common = 0;
    while (common < prev.length && common < next.length && prev[common] === next[common]) common++;
    lastEdit.current = next;
    setTypedText(next);
    for (let i = common; i < prev.length; i++) sendInput({ key: { key: "Backspace", mods: [] } });
    for (const ch of next.slice(common)) sendInput({ key: { key: ch, mods: [] } });
  };

  const bootDevice = async (dev: Listed) => {
    void Haptics.selectionAsync();
    if (dev.id === deviceId && dev.booted && watchRef.current) { setPickerOpen(false); setPausedStream(false); return; }
    retried.current = false;
    previous.current = "";
    setFrameDim(null); setDeviceId(dev.id); setPlatform(dev.platform); setPickerOpen(false); setPausedStream(false);
    if (dev.booted) setBooting(""); else boot(dev.id);
  };

  // One watch, started by the effect once the boot lands; a failed boot says why, as the desktop's (live.tsx boot).
  const boot = (dev: string) => {
    if (stream < 0 || stream !== link.streamNow()) return;
    setBooting(dev); setError(null); setDevState({ kind: "booting", seconds: 0 });
    ask({ op: "sim_boot", project, device: dev, session: id }, 120_000).then((reply) => {
      if (!mounted.current || deviceIdRef.current !== dev) return;
      if (reply.error === "closed") return setBooting("");
      if (!reply.ok) return setDevState({ kind: reply.timedOut === true ? "bootTimedOut" : "helperFailed", reason: String(reply.error ?? "") });
      setBooting((was) => (was === dev ? "" : was));
      void loadDevices();
    }, () => mounted.current && setError("Not connected to your computer"));
  };
  const retry = () => (devState.kind === "off" || booting === deviceId || devices?.find((d) => d.id === deviceId)?.booted === false ? boot(deviceId) : void startWatch(deviceId));

  const activeDevice = devices?.find((d) => d.id === deviceId);
  const title = activeDevice?.name ?? (deviceId || W.devices);
  const fit = fitRect(box, frameDim);

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={onBack ?? onClose}>
      <SafeAreaView style={st.page} edges={["top", "bottom", "left", "right"]}>
        <KeyboardAvoidingView style={st.page} behavior="padding">
          {/* Top Liquid Glass bar */}
          <View style={st.topBar}>
            {onBack ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Back to Tabs" onPressIn={Keyboard.dismiss} onPress={() => { stopWatch(); onBack(); }}>
                <Glass interactive style={st.round}><ArrowLeft width={17} height={17} color={color.foreground} /></Glass>
              </Pressable>
            ) : <View style={st.spacer} />}
            <Pressable accessibilityRole="button" onPress={() => { void Haptics.selectionAsync(); void loadDevices(); setPickerOpen((o) => !o); }}>
              <Glass interactive style={st.pickerPill}>
                <View style={[st.dot, { backgroundColor: devState.kind === "live" ? color.success : devState.kind === "paused" ? color.warning : color.mutedForeground }]} />
                <Text style={st.title} numberOfLines={1}>{title}</Text>
                <ChevronDown width={14} height={14} color={color.mutedForeground} />
              </Glass>
            </Pressable>
            <Pressable accessibilityRole="button" accessibilityLabel="Close simulator" onPressIn={Keyboard.dismiss} onPress={() => { stopWatch(); onClose(); }}>
              <Glass interactive style={st.round}><X width={17} height={17} color={color.foreground} /></Glass>
            </Pressable>
          </View>

          {/* Status banners: Relay low-bandwidth notice or Agent paused banner */}
          {(pausedStream || (relayed && watchId)) && !pickerOpen ? (
            <View style={st.banner}>
              <Text style={st.bannerText}>{pausedStream ? "Stream paused (saving relay)" : "Relay · low-bandwidth mode"}</Text>
              <Pressable onPress={() => setPausedStream((p) => !p)} hitSlop={8}>
                <Text style={st.bannerLink}>{pausedStream ? "Resume" : "Pause"}</Text>
              </Pressable>
            </View>
          ) : null}
          {devState.kind === "paused" && !looking && !pickerOpen ? (
            <View style={st.banner}>
              <Text style={st.bannerText}>{W.paused(devState.driver)}</Text>
              <Pressable onPress={() => sendInput({ paused: false })} hitSlop={8}>
                <Text style={st.bannerLink}>{W.continue}</Text>
              </Pressable>
            </View>
          ) : null}

          {!pickerOpen ? <LookingBar looking={looking} paused={devState.kind === "paused"} refused={refused} onOpenChat={(chat, name) => (stopWatch(), onOpenChat(chat, name))} /> : null}

          {/* Main body: either Device Picker or Live Hardware-Decoded VideoToolbox Stream */}
          {pickerOpen ? (
            <ScrollView style={st.fill} contentContainerStyle={st.pickerBody}>
              <View style={st.pickerHead}>
                <Text style={st.sectionTitle}>Simulators & Emulators</Text>
                <Pressable onPress={() => void loadDevices()} hitSlop={8}>
                  <Reload width={16} height={16} color={color.mutedForeground} />
                </Pressable>
              </View>
              {stream < 0 ? <View style={st.center}><Text style={st.muted}>{W.reconnecting}</Text></View> : devices === null ? (
                <View style={st.center}><ActivityIndicator color={color.foreground} /><Text style={st.muted}>{W.finding}</Text></View>
              ) : listError ? (
                <View style={st.center}><Text style={st.errText}>{listError}</Text><DialogButton title={W.retry} variant="soft" size="sm" onPress={() => void loadDevices()} /></View>
              ) : devices.length === 0 ? (
                <View style={st.center}><Text style={st.emptyTitle}>{W.none}</Text><Text style={st.muted}>{W.noneLine}</Text></View>
              ) : (
                devices.map((dev) => (
                  <Pressable key={dev.id} accessibilityRole="button" onPress={() => void bootDevice(dev)} style={({ pressed }) => [st.devRow, dev.id === deviceId && st.devRowActive, pressed && { opacity: 0.75 }]}>
                    <Phone width={20} height={20} color={dev.booted ? color.success : color.mutedForeground} />
                    <View style={{ flex: 1 }}>
                      <Text style={st.devName} numberOfLines={1}>{dev.name}</Text>
                      <Text style={st.devOs} numberOfLines={1}>{`${dev.os} · ${dev.booted ? W.running : W.available}`}</Text>
                    </View>
                    {dev.booted ? <View style={[st.dot, { backgroundColor: color.success }]} /> : null}
                  </Pressable>
                ))
              )}
            </ScrollView>
          ) : (
            <View style={st.stage} onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })} {...pan.panHandlers}>
              {watchId ? (
                <SimView watch={watchId} style={StyleSheet.absoluteFill} onNeedKeyframe={() => sendInput({ keyframe: true })} />
              ) : null}
              {tapDot ? (
                <View pointerEvents="none" style={[st.tapRing, { left: fit.x + tapDot.x * fit.w - 18, top: fit.y + tapDot.y * fit.h - 18 }]} />
              ) : null}
              {!frameDim && !error && !pausedStream ? (
                <View pointerEvents={stateCanRetry(devState) ? "auto" : "none"} style={st.center}>
                  {stateSpinning(devState) || devState.kind === "live" ? <ActivityIndicator color={color.foreground} /> : null}
                  <Text style={stateIsError(devState) ? st.errText : st.muted}>{devState.kind === "live" ? "Waiting for the first picture…" : deviceStateCopy(devState)}</Text>
                  {stateCanRetry(devState) ? (
                    <DialogButton title={W.retry} variant="soft" size="sm" onPress={retry} />
                  ) : null}
                </View>
              ) : null}
              {error ? (
                <View style={st.center}>
                  <Text style={st.errText}>{error}</Text>
                  <DialogButton title={W.retry} variant="soft" size="sm" onPress={retry} />
                </View>
              ) : null}
            </View>
          )}

          {keyboardOpen && !looking && !pickerOpen ? (
            <View style={st.keyBar}>
              <TextInput autoFocus style={st.keyInput} placeholder="Type into simulator…" placeholderTextColor={color.placeholder} keyboardAppearance="dark" selectionColor={color.link}
                value={typedText} onChangeText={onType} submitBehavior="submit" autoCorrect={false} autoCapitalize="none"
                onKeyPress={(e) => { if (e.nativeEvent.key === "Backspace" && !lastEdit.current) sendInput({ key: { key: "Backspace", mods: [] } }); }}
                onSubmitEditing={() => { sendInput({ key: { key: "Enter", mods: [] } }); lastEdit.current = ""; setTypedText(""); }}
              />
              <Pressable onPress={() => { Keyboard.dismiss(); setKeyboardOpen(false); }} style={st.doneBtn}>
                <Text style={st.doneText}>Done</Text>
              </Pressable>
            </View>
          ) : null}

          {!pickerOpen && deviceId ? (
            <Dock android={platform === "android"} keys={keyboardOpen} looking={Boolean(looking)} onButton={(name) => sendInput({ button: { name } })} onKeys={() => setKeyboardOpen((k) => !k)} onDark={() => void control({ control: "appearance", value: "toggle" })} onShot={() => void control({ control: "screenshot" }).then((r) => r?.ok && Alert.alert("Screenshot saved", "Saved to your computer's Desktop."))} />
          ) : null}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  fill: { flex: 1 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(3), paddingVertical: space(1.5), gap: space(2) },
  spacer: { width: touch },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  pickerPill: { flexDirection: "row", alignItems: "center", gap: 8, height: touch, paddingHorizontal: 14, borderRadius: touch / 2, maxWidth: 230 },
  title: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  banner: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(4), paddingVertical: space(1.5), backgroundColor: color.card, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: color.border },
  bannerText: { fontSize: 13, color: color.mutedForeground },
  bannerLink: { fontSize: 13, fontWeight: fontWeight.semibold, color: color.link },
  stage: { flex: 1, justifyContent: "center", alignItems: "center", overflow: "hidden" },
  tapRing: { position: "absolute", width: 36, height: 36, borderRadius: 18, borderWidth: 2, borderColor: color.link, backgroundColor: color.fill },
  center: { alignItems: "center", justifyContent: "center", gap: space(2.5), padding: space(6) },
  emptyTitle: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground },
  muted: { fontSize: 14, color: color.mutedForeground, textAlign: "center" },
  errText: { fontSize: 14, color: color.destructive, textAlign: "center" },
  pickerBody: { padding: space(4), gap: space(2.5) },
  pickerHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: space(1) },
  sectionTitle: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.mutedForeground },
  devRow: { flexDirection: "row", alignItems: "center", gap: space(3), padding: space(3.5), borderRadius: 14, backgroundColor: color.card, borderWidth: 1, borderColor: color.border },
  devRowActive: { borderColor: color.link },
  devName: { fontSize: 16, fontWeight: fontWeight.semibold, color: color.foreground },
  devOs: { fontSize: 13, color: color.mutedForeground, marginTop: 2 },
  keyBar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingVertical: space(2), borderTopWidth: 1, borderTopColor: color.border },
  keyInput: { flex: 1, height: 38, borderRadius: radius.control, backgroundColor: color.composer, paddingHorizontal: space(3), color: color.foreground, fontSize: 15 },
  doneBtn: { paddingHorizontal: 12, height: 38, justifyContent: "center" },
  doneText: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.link },
});
