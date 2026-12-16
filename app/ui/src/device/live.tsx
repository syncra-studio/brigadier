import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemon } from "../daemon";
import { Phone } from "../icons";
import { run } from "../onboarding/api";
import { DEVICE_WORDS as W, type Control, type DeviceState, type LogLine, type SimInput, type SimPush } from "../../../shared/device";
import { own } from "../shell/tab-store";
import { edgeOf, h264Frames, placed, sizeOf, take, unturn, usePainter, type Picture } from "./picture";
import { fallBack, nativeService, sized, streamed, useNativeScreen, whenReady } from "./native";
import type { Shape } from "./frame";
import { captured } from "./capture";
import { useDevicePoint } from "./point";
import { useTwoFingers } from "./fingers";
import { cardKey, DeviceTab, FLAGS, type Flags, type Mod, type Place } from "./tab";
import { useZoom } from "./zoom";
import { useBootFrom } from "./add";
import { askClose } from "./close";
import { DriverCursor, openChat, useDriving } from "./driver";
import { Reconnecting, useFrameHandoff, useReconnect, useShown } from "./reconnect";
import { around, claimLease, closeTab, setHolder, setLease, swap, toPanel, toPip, toWindow, useDeviceList, useHeld, useHolder, useLease, useShownTimes, useViews, type Where } from "./views";

// The daemon owns takeover and input routing. The page displays native screens or decoded frames.
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "Dead", "Process", "Unidentified"]);
const LOG_CAP = 500;
/** How far outside the screen a press still starts there, at its edge: a swipe in from the bezel (CSS pixels). */
const BEZEL = 24;
/** Chromium's EditContext (no types yet): the screen takes text as a text field does, input methods and dead keys too. */
type EditContext = EventTarget & { text: string; updateText(start: number, end: number, text: string): void; updateSelection(start: number, end: number): void };

/** Devices picked or added shut down in the panel, to boot once their card shows. */
export const bootOnShow = new Set<string>();

const failed = (cause: unknown) => showToast(String(cause instanceof Error ? cause.message : cause), { tone: "error" });

/**
 * A device, live, in a session's panel, PiP, or detached window. `active` false (hidden tab, closed panel) stops the stream.
 */
export function DeviceView({ owner, id, place = "panel", active = true, onExpand }: { owner?: string; id?: string; place?: Place; active?: boolean; onExpand?: () => void }) {
  const { daemon, rows } = useDaemon();
  const { views, session } = useViews();
  const sessionKey = owner ? own(owner) : session;
  const shownPage = useShown();
  const [took] = useState(() => take(id));
  const [size, setSize] = useState<{ w: number; h: number } | undefined>(took && sizeOf(took.picture));
  const [flags, setFlags] = useState<Flags>(FLAGS);
  const [devices, list] = useDeviceList();
  const [state, setState] = useState<DeviceState>({ kind: took ? "live" : "starting" });
  // How far the device is turned, in quarters left: its frames' `rot` (picture.ts), on either platform.
  const [turns, setTurns] = useState(took ? took.rot % 4 : 0);
  const landscape = turns % 2 === 1;
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [apps, setApps] = useState<{ list: { id: string; name: string }[]; app?: string }>({ list: [] });
  const [bootAt, setBootAt] = useState<number>();
  const [bootError, setBootError] = useState<{ id: string; reason: string; timedOut: boolean }>();
  const [now, setNow] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const { again, lost } = useReconnect(setState, setAttempt);
  const [shape, setShape] = useState<Shape>();
  // Whether this watch has said who drives it: a frame taken over from another view (below) doesn't.
  const [told, setTold] = useState(false);
  // Its agent's last press, 0–1 of the screen, where its cursor stays (driver.tsx).
  const [tap, setTap] = useState<{ x: number; y: number }>();
  // Whether its screen is the app's own, drawn under the page (native.ts), rather than frames.
  const [native, setNative] = useState(false);
  const watch = useRef<string | null>(null);
  const shown = useRef<{ picture?: Picture; rot: number; turn: number }>(took ? { picture: took.picture, rot: took.rot, turn: took.turn } : { rot: 0, turn: 0 });
  const { canvas, canvasRef, side, videoRef, put, replay } = usePainter(shown);
  const sideNow = useRef(side);
  sideNow.current = side;
  const wanted = useCallback((yes: boolean) => void (watch.current && ask({ op: "sim_input", watch: watch.current, wanted: yes })), []);

  const all = Array.isArray(devices) ? devices : [];
  const device = id !== undefined ? all.find((each) => each.id === id) : all[0];
  const liveLease = useLease(device?.id);
  const lease = liveLease ?? device?.lease ?? null;
  const leasedElsewhere = Boolean(lease && sessionKey && lease !== sessionKey);
  const elsewhere = place !== "window" && Boolean(device && views.windows.some((each) => each.device === device.id));
  const reshown = useShownTimes(device?.id);
  useEffect(() => {
    if (daemon && !elsewhere) list();
  }, [daemon, list, elsewhere, reshown]);
  const bootFrom = useBootFrom(device, bootAt);
  const booting = bootFrom !== undefined;
  const proportion = size && Math.round((100 * Math.min(size.w, size.h)) / Math.max(size.w, size.h));
  useEffect(() => setShape(undefined), [device?.id]);
  useEffect(() => {
    if (!daemon || !device) return;
    let current = true;
    ask({ op: "sim_shape", device: device.id }, (reply) => current && reply.ok && setShape(reply.shape));
    return () => void (current = false);
  }, [daemon, device?.id, device?.booted, booting, proportion]);
  const bootFailed = bootError?.id === device?.id ? bootError : undefined;
  const { zoom, physical, zoomTo, fits } = useZoom(shape, turns, place, device?.id, canvas);
  const switchToStream = useCallback((reason: string) => {
    if (!device?.id) return;
    fallBack(device.id, reason);
    again.current = null;
    setAttempt((n) => n + 1);
  }, [device?.id, again]);
  useNativeScreen(native && size ? device?.id : undefined, canvas, shown, wanted, `${size?.w}x${size?.h} ${turns}`, switchToStream);
  const reconnecting = state.kind === "reconnecting";
  const watching = Boolean(daemon && active && shownPage && (reconnecting || (device?.booted && !booting)) && !bootFailed && !leasedElsewhere && !elsewhere);
  const point = useDevicePoint(owner, device?.id, watching && Boolean(shown.current.picture) && place === "panel" && (state.kind === "live" || state.kind === "paused"), canvas, shown, native);
  const agent = watching && told && (state.kind === "live" || state.kind === "paused") ? (state.driver ?? "") : null;
  const driven = useHeld(device?.id);
  const holds = useHolder(device?.id);
  const driving = useDriving((state.kind === "live" || state.kind === "paused" ? state.driver : undefined) || holds, state.kind === "paused");
  useEffect(() => setTap(undefined), [driving?.session]);
  useEffect(() => {
    if (!device) return;
    setHolder(`live:${device.id}`, agent);
    return () => setHolder(`live:${device.id}`, null);
  }, [device?.id, agent]);
  const unwatched = Boolean(device && !watching);
  useEffect(() => {
    if (!daemon || !active || !(leasedElsewhere || unwatched)) return;
    list();
    const again = setInterval(list, booting ? 1000 : leasedElsewhere ? 3000 : 5000);
    return () => clearInterval(again);
  }, [leasedElsewhere, active, unwatched, daemon, booting, list]);
  // If a device shuts down unexpectedly while recording, finalize once from the active view.
  const cut = Boolean(active && device?.recording && !device.booted && !elsewhere);
  useEffect(() => {
    if (cut && device) ask({ op: "sim_control", device: device.id, control: "record", value: false }, (reply) => (reply.ok ? captured(device.id, String(reply.path), reply.seconds) : failed(reply.error), list()));
  }, [cut, device?.id, list]);
  const title = (id: string) => rows?.find((row) => row.id === id)?.title || W.agent;

  useFrameHandoff(id, daemon, device?.id, device?.booted, reconnecting, shown, again, setState, (frame) => {
    setSize(sizeOf(frame.picture));
    setTurns(frame.rot % 4);
    put(frame.picture);
  });

  useEffect(() => {
    if (!watching || !device) return;
    if (shown.current.picture) replay();
    else if (!again.current) setState({ kind: "starting" });
    setTold(false);
    setLogs([]);
    setApps({ list: [] });
    let app: string | null = null;
    let mine: string | null = null;
    let gone = false;
    let pngs = 0;
    let firstFrame: number | undefined;
    let driverState: DeviceState = { kind: "live" };
    const painted = () => {
      clearTimeout(firstFrame);
      if (again.current === "video") again.current = null;
      setState((was) => was.kind === "starting" || was.kind === "reconnecting" ? driverState : was);
    };
    const show = (picture: Picture, [rot, turn]: [number, number], pixels = true) => {
      if (gone) return picture.close();
      if (pixels) painted();
      const { w: pw, h: ph } = sizeOf(picture);
      setSize((was) => (was?.w === pw && was.h === ph ? was : { w: pw, h: ph }));
      setTurns(rot % 4);
      [shown.current.rot, shown.current.turn] = [rot, turn];
      put(picture);
    };
    const h264 = h264Frames(show, () => Boolean(mine && (ask({ op: "sim_input", watch: mine, keyframe: true }), true)), () => [shown.current.rot, shown.current.turn]);
    const keyframe = () => h264.keyframe();
    let surfaceReady = false, shapeReady = false;
    let stopWaiting = () => {};
    const ready = () => { if (surfaceReady && shapeReady) painted(); };
    const handler = (frame: Record<string, any>) => {
      if (frame.sim !== mine) return;
      const push = frame as SimPush;
      // The app's screen failed: this view takes frames instead, from a new watch.
      if (push.ev === "native") return switchToStream(push.error);
      if (push.ev === "frame") {
        if (push.codec === "native") {
          show(sized(push.w, push.h), [push.rot ?? push.turn ?? 0, push.turn ?? 0], false);
          shapeReady = true;
          return ready();
        }
        if (push.codec === "h264") return h264.frame(push);
        // The newest PNG only: one still decoding when a newer lands is dropped.
        const n = ++pngs;
        const at: [number, number] = [push.rot ?? push.turn ?? 0, push.turn ?? 0];
        void createImageBitmap(new Blob([Uint8Array.fromBase64(push.data)], { type: "image/png" })).then((bitmap) => (n === pngs && mine ? show(bitmap, at) : bitmap.close()));
      } else if (push.ev === "state") {
        // Live with no driver, from the watch itself: nobody holds it, whatever the last list said.
        if (push.state.kind === "reconnecting") {
          setState(push.state);
        } else {
          driverState = push.state;
          setState((was) => was.kind === "reconnecting" ? was : push.state);
        }
        setTold(true);
        if (push.state.kind === "live" && !push.state.driver) setHolder(device.id, null);
        if ("lease" in push) setLease(device.id, push.lease ?? null);
      } else if (push.ev === "logs") setLogs((was) => [...was, ...push.lines].slice(-LOG_CAP));
      else if (push.ev === "apps") {
        // Another app's logs start afresh.
        if (push.app !== app) setLogs([]);
        app = push.app;
        setApps({ list: push.apps, app: push.app ?? undefined });
      } else if (push.ev === "tap") (ring(push.x, push.y), setTap({ x: push.x, y: push.y }));
      else if (push.ev === "input" && watch.current === mine) {
        if (push.ok && again.current === "input") again.current = null;
        // A key or text the device couldn't take is said, not a lost connection.
        if (!push.ok && (push.op === "key" || push.op === "keys")) failed(push.error);
        else if (!push.ok && watch.current) (watch.current = null, lost("input", push.error));
      } else if (push.ev === "ended") {
        clearTimeout(firstFrame);
        watch.current = null;
        if (push.native) switchToStream(push.error);
        else lost("video", push.error, push.retry !== false);
        if (push.retry !== undefined) list();
      }
    };
    simHandlers.add(handler);
    const asked = sideNow.current;
    const start = (native?: string) => ask({ op: "sim_watch", device: device.id, side: asked, again: Boolean(again.current), ...(native && { native }) }, (reply) => {
      // An answer that lands after the view went stops its stream.
      if (gone) return reply.ok && ask({ op: "sim_watch", watch: reply.watch, stop: true });
      if (!reply.ok) {
        if (reply.native) return switchToStream(String(reply.error));
        if (reply.error === "The device isn't booted.") list();
        return lost("video", String(reply.error));
      }
      mine = watch.current = reply.watch;
      if (sideNow.current !== asked && sideNow.current) ask({ op: "sim_input", watch: mine, side: sideNow.current });
      const nativeWatch = Boolean(native && reply.native);
      if (reply.nativeError) console.warn("Native screen:", reply.nativeError);
      setNative(nativeWatch);
      firstFrame = nativeWatch
        ? window.setTimeout(() => switchToStream("The app got no screen in 10 s."), 10000)
        : window.setTimeout(() => (ask({ op: "sim_watch", watch: mine, stop: true }), lost("video", W.startingLine)), 10000);
      if (nativeWatch) stopWaiting = whenReady(device.id, () => { surfaceReady = true; ready(); });
      keyframe();
    });
    void nativeService().then((service) => gone || start(service && !streamed.has(device.id) ? service : undefined));
    return () => {
      gone = true;
      clearTimeout(firstFrame);
      stopWaiting();
      setNative(false);
      simHandlers.delete(handler);
      // Body buttons still held are let go by the daemon as the watch ends (live.rs).
      if (mine) ask({ op: "sim_watch", watch: mine, stop: true });
      mine = watch.current = null;
      h264.close();
    };
  }, [watching, daemon, device?.id, attempt, put, replay, switchToStream]);

  useEffect(() => {
    if (!booting) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [booting]);

  const send = (input: SimInput) => {
    const id = watch.current;
    if (!id || (reconnecting && !("side" in input))) return;
    return ask({ op: "sim_input", watch: id, ...input, confirm: again.current === "input" }, (reply) => {
      if (reply.ok || watch.current !== id || "side" in input || "keyframe" in input || "paused" in input) return;
      // A key or text the device couldn't take is said, not a lost connection.
      if ("key" in input || "text" in input) return failed(reply.error);
      watch.current = null;
      lost("input", String(reply.error));
    });
  };
  useEffect(() => void (side && send({ side })), [side]);

  /** An agent's tap: the browser's press ring, at its point on the screen (overlay.ts pressAt). */
  function ring(x: number, y: number) {
    const view = canvas.current;
    if (!view?.parentElement || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // An agent's points are the screen as it reads, already turned.
    const [u, v] = [x, y];
    const at = placed(view);
    const mark = document.createElement("div");
    mark.className = "brigadier-agent-press";
    mark.dataset.x = String(at.left - at.box.left + u * at.width);
    mark.dataset.y = String(at.top - at.box.top + v * at.height);
    view.parentElement.append(mark);
    mark.animate([{ transform: "scale(0.4)", opacity: 0.9 }, { transform: "scale(1.3)", opacity: 0 }], { duration: 320, easing: "ease-out" }).finished.finally(() => mark.remove());
  }

  // The stroke's edge, picked at its press and kept to its lift; each contact maps through the turn shown then.
  const edge = useRef<ReturnType<typeof edgeOf>>(undefined);
  const two = useTwoFingers(send, () => shown.current.rot);
  function press(phase: "down" | "move" | "up", event: { clientX: number; clientY: number }) {
    if (!canvas.current) return;
    const at = placed(canvas.current);
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const [u, v] = [clamp((event.clientX - at.left) / at.width), clamp((event.clientY - at.top) / at.height)];
    if (phase === "down") edge.current = device?.platform === "ios" ? edgeOf(u, v, shown.current.rot) : undefined;
    const [x, y] = unturn(u, v, shown.current.rot);
    send({ press: { phase, x, y, ...(edge.current && { edge: edge.current }) } });
  }

  function key(event: KeyboardEvent<HTMLCanvasElement>) {
    // ⌘ combinations stay the app's (quit, close, switch tabs), the card's own go to it; composing waits for its text.
    if (event.nativeEvent.isComposing || event.metaKey || MODIFIERS.has(event.key) || cardKey(event.nativeEvent)) return;
    // A character comes as the screen's text (below), as the Mac's keyboard layout makes it; ⌃ with one is a key.
    if ([...event.key].length === 1 && !event.ctrlKey) return;
    event.preventDefault();
    const mods = (["shift", "ctrl", "alt"] as const).filter((mod) => event[`${mod}Key`]);
    send({ key: { key: event.key, mods } });
  }

  // The screen's own listeners: text, the wheel and presses from just outside it call what this render has.
  const latest = useRef({ send, press, pointing: false });
  latest.current = { send, press, pointing: point.pointing };
  const screenRef = useCallback((box: HTMLDivElement | null) => {
    const view = box?.querySelector("canvas");
    if (!box || !view) return;
    const Edit = (window as unknown as { EditContext?: new () => EditContext }).EditContext;
    let composing = false;
    const edit = Edit && new Edit();
    const typed = (text: string) => {
      edit!.updateText(0, edit!.text.length, "");
      edit!.updateSelection(0, 0);
      if (text) latest.current.send({ text });
    };
    if (edit) {
      (view as unknown as { editContext: EditContext }).editContext = edit;
      edit.addEventListener("textupdate", (event) => composing || typed((event as unknown as { text: string }).text));
      edit.addEventListener("compositionstart", () => (composing = true));
      edit.addEventListener("compositionend", () => ((composing = false), typed(edit.text)));
    }
    // The wheel and two-finger scrolls drag a finger from the pointer, as Device Hub's and the emulator's windows do;
    // the Mac's own momentum carries it on, and it lifts as the scroll stops.
    // A notch's whole jump in one move reads as no drag at all, so the finger glides there over a few frames.
    let stroke: { u: number; v: number; to: [number, number]; at: number; tick: number } | undefined;
    const touch = (phase: "down" | "move" | "up", u: number, v: number) => {
      const [x, y] = unturn(u, v, shown.current.rot);
      latest.current.send({ press: { phase, x, y } });
    };
    const lift = () => {
      if (!stroke) return;
      clearInterval(stroke.tick);
      touch("up", stroke.u, stroke.v);
      stroke = undefined;
    };
    const glide = () => {
      if (!stroke) return;
      const [u, v] = stroke.to;
      const near = Math.abs(u - stroke.u) < 0.002 && Math.abs(v - stroke.v) < 0.002;
      if (!near || stroke.u !== u || stroke.v !== v) {
        [stroke.u, stroke.v] = near ? [u, v] : [stroke.u + (u - stroke.u) / 2, stroke.v + (v - stroke.v) / 2];
        touch("move", stroke.u, stroke.v);
      }
      // At the screen's edge the finger lifts, and the scroll goes on from the pointer again; else as the scroll stops.
      const edge = u <= 0.02 || u >= 0.98 || v <= 0.02 || v >= 0.98;
      if (near && (edge || Date.now() - stroke.at > 100)) lift();
    };
    const wheel = (event: WheelEvent) => {
      if (latest.current.pointing || event.ctrlKey || event.buttons) return;
      event.preventDefault();
      const at = placed(view);
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? at.height : 1;
      const inner = (n: number) => Math.min(0.85, Math.max(0.15, n));
      if (!stroke) {
        const [u, v] = [inner((event.clientX - at.left) / at.width), inner((event.clientY - at.top) / at.height)];
        stroke = { u, v, to: [u, v], at: 0, tick: window.setInterval(glide, 16) };
        touch("down", u, v);
      }
      const keep = (n: number) => Math.min(0.98, Math.max(0.02, n));
      stroke.to = [keep(stroke.to[0] - (event.deltaX * unit) / at.width), keep(stroke.to[1] - (event.deltaY * unit) / at.height)];
      stroke.at = Date.now();
    };
    // A press just outside the screen starts at its edge, so a swipe in from the bezel is the device's edge swipe.
    const outside = (event: globalThis.PointerEvent) => {
      if (event.button !== 0 || event.target === view || latest.current.pointing || !watch.current) return;
      // Only the device's own bezel: not the PiP's handles, nor the chat beside it.
      const on = event.target instanceof Element ? event.target : null;
      if (!on || !view.closest('[data-pane="device"]')?.contains(on) || on.closest("button, a, input, textarea, select, [role], [data-pip-drag]")) return;
      const at = placed(view);
      if (!at.width || !at.height) return;
      const near = (n: number, from: number, size: number) => n > from - BEZEL && n < from + size + BEZEL;
      if (!near(event.clientX, at.left, at.width) || !near(event.clientY, at.top, at.height)) return;
      event.preventDefault();
      lift();
      view.setPointerCapture(event.pointerId);
      view.focus({ preventScroll: true });
      latest.current.press("down", event);
    };
    box.addEventListener("wheel", wheel, { passive: false });
    view.addEventListener("pointerdown", lift);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      lift();
      box.removeEventListener("wheel", wheel);
      view.removeEventListener("pointerdown", lift);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, []);

  const boot = (which = device?.id) => {
    if (!which) return;
    streamed.delete(which);
    setBootError(undefined);
    setBootAt(Date.now());
    setNow(Date.now());
    ask({ op: "sim_boot", device: which, session: sessionKey }, (reply) => {
      setBootAt(undefined);
      if (!reply.ok) setBootError({ id: which, reason: String(reply.error), timedOut: reply.timedOut === true });
      list();
    });
  };
  const bootThere = (id: string) => (place === "window" ? boot(id) : void bootOnShow.add(id));
  // Picked from the panel's "+" while shut down: it boots as it shows, as the picker's Available does.
  useEffect(() => {
    if (device && bootOnShow.delete(device.id) && !device.booted && !device.booting) boot(device.id);
  }, [device?.id, device?.booted, device?.booting]);

  if (!devices && !device) return <EmptyState variant="centered" icon={Phone} title={W.finding} className="m-auto" />;
  if (devices && !Array.isArray(devices)) return <ErrorLine error={devices.error} wrap className="m-auto px-5" />;
  if (!device && id !== undefined) {
    return (
      <div className="m-auto flex flex-col items-center">
        <EmptyState variant="centered" icon={Phone} title={W.gone} detail={W.goneLine} />
        <Button size="sm" variant="soft" onClick={() => closeTab(id)}>
          {W.close}
        </Button>
      </div>
    );
  }
  if (!device) return <EmptyState variant="centered" icon={Phone} title={W.none} detail={W.noneLine} className="m-auto" />;

  const shownState: DeviceState = elsewhere
    ? { kind: "elsewhere", name: device.name }
    : leasedElsewhere
    ? { kind: "inUse", session: title(lease!) }
    : reconnecting
    ? state
    : booting
      ? { kind: "booting", seconds: Math.max(0, Math.floor((now - bootFrom) / 1000)), step: device.booting?.setup ? "setup" : undefined }
      : bootFailed
        ? { kind: bootFailed.timedOut ? "bootTimedOut" : "helperFailed", reason: bootFailed.reason }
      : !device.booted
        ? { kind: "off" }
        : state.kind === "helperFailed"
          ? state
          : state.kind === "live" && state.driver
            ? { kind: "live", driver: title(state.driver) }
            : state.kind === "paused"
              ? { kind: "paused", driver: title(state.driver) }
              : state;
  const action =
    shownState.kind === "elsewhere"
      ? () => toPanel(device.id)
      : shownState.kind === "off" || bootFailed
      ? () => boot()
      : shownState.kind === "inUse"
        ? () => lease && openChat(lease)
        : () => (device && streamed.delete(device.id), list(), (again.current = null), setState({ kind: "starting" }), setAttempt((n) => n + 1));

  const control = (each: Control, then?: (reply: Record<string, any>) => void, after?: () => void) =>
    ask({ op: "sim_control", device: device.id, ...each }, (reply) => (reply.ok ? then?.(reply) : failed(reply.error), after?.()));
  const saved = (reply: Record<string, any>) => captured(device.id, String(reply.path), typeof reply.seconds === "number" ? reply.seconds : undefined);
  const clipboard = () => navigator.clipboard.readText().catch(() => "");
  const move = (to: Where) => {
    if (to === "panel") return toPanel(device.id);
    if (to === "pip") return toPip(device.id);
    if (place === "window") return;
    const box = canvas.current?.getBoundingClientRect();
    const at = box ? { x: window.screenX + box.left + box.width / 2, y: window.screenY + box.top } : { x: window.screenX + innerWidth / 2, y: window.screenY + 80 };
    toWindow(device.id, around(at));
  };

  return (
    <DeviceTab
      devices={all}
      device={device}
      place={place}
      driving={driving}
      driven={driven}
      apps={apps.list}
      app={apps.app}
      state={shownState}
      shape={shape}
      turns={turns}
      logs={logs}
      zoom={zoom}
      physical={physical}
      scale={shape?.scale}
      flags={{ ...flags, recording: device.recording ?? null }}
      point={place === "panel" && point.chat ? point : undefined}
      screen={
        <div ref={screenRef} className="device-screen relative h-full w-full" data-native={native || undefined}>
          <video ref={videoRef} muted playsInline disablePictureInPicture aria-hidden className="device-video" />
          <canvas
            ref={canvasRef}
            tabIndex={0}
            data-own-keys
            aria-label={device.name}
            className={`relative h-full w-full touch-none object-contain outline-none${point.pointing ? " pointer-events-none" : ""}`}
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              // Not scrolled into view: a zoomed screen taller than its view would move under the press it maps.
              event.currentTarget.focus({ preventScroll: true });
              if (!two.down(event)) press("down", event);
            }}
            onPointerMove={(event) => two.move(event) || (event.currentTarget.hasPointerCapture(event.pointerId) && press("move", event))}
            onPointerUp={(event) => two.up(event) || (event.currentTarget.hasPointerCapture(event.pointerId) && press("up", event))}
            onPointerCancel={(event) => two.up(event) || press("up", event)}
            onKeyDown={point.pointing ? undefined : key}
            // While the screen has focus the menu's keys the card has too (⌘V, ⌘R, ⌘0…) are the device's (main.ts).
            onFocus={() => window.brigadier?.ignoreMenuKeys("device")}
            onBlur={() => window.brigadier?.ignoreMenuKeys(false)}
          />
          {point.overlay}
          <Reconnecting shown={state.kind === "reconnecting"} />
          {two.rings}
          <DriverCursor driving={driving} at={tap} small={place === "pip"} />
        </div>
      }
      on={{
        device: (next) => {
          if (next === device.id) return;
          swap(device.id, next);
          setState({ kind: "starting" });
          if (all.some((each) => each.id === next && !each.booted && !each.booting)) bootThere(next);
          else list();
        },
        shutDown: () => control({ control: "shutdown" }, () => list()),
        chord: (key: string, mods: Mod[]) => send({ key: { key, mods } }),
        paste: () => {
          const chord = () => send({ key: { key: "v", mods: [device.platform === "ios" ? "meta" : "ctrl"] } });
          if (!flags.macClipboard) return chord();
          // Typed as the keyboard's text: iOS refuses a ⌘V of what the Mac put on its pasteboard.
          void clipboard().then((text) => (text ? send({ text }) : chord()));
        },
        control: (each: Control, then?: () => void) =>
          control(
            each,
            (reply) => {
              if (each.control === "screenshot" || (each.control === "record" && !each.value)) saved(reply);
              if (each.control === "set" && !String(reply.text).startsWith("Done")) showToast(String(reply.text));
              // The volume as the device reads it after the press (control.rs).
              if (each.control === "button") showToast(String(reply.text));
            },
            () => {
              // Rust's word, so every view stays in sync even on error.
              if (each.control === "record") list();
              then?.();
            },
          ),
        conditions: () => new Promise((then) => control({ control: "conditions" }, (reply) => then(reply.names ?? []))),
        toggles: () => new Promise((then) => control({ control: "toggles" }, (reply) => then(reply.state ?? {}))),
        flags: (next: Partial<Flags>) => setFlags((was) => ({ ...was, ...next })),
        addMedia: () =>
          void window.brigadier?.pickFile(W.addMedia).then((path) => path && control({ control: "addMedia", path }, () => showToast(W.added, { tone: "success" }))),
        getClipboard: () => control({ control: "clipboard" }, (reply) => void navigator.clipboard.writeText(String(reply.text ?? "")).then(() => showToast(W.gotClipboard))),
        sendClipboard: () => void clipboard().then((text) => control({ control: "setClipboard", text }, () => showToast(W.sentClipboard))),
        zoom: zoomTo,
        fits,
        move,
        expand: onExpand,
        // The panel's × closes it; anywhere else, home to the panel (D77).
        close: () => (place === "panel" ? askClose(device.id, device.name) : toPanel(device.id)),
        app: (id) => watch.current && ask({ op: "sim_launch", watch: watch.current, app: id }, (reply) => reply.ok || showToast(String(reply.error), { tone: "error" })),
        button: (name) => send({ button: { name } }),
        bodyButton: (each, phase) => send({ button: { name: each.name, ...(device.platform === "ios" && { page: each.page, usage: each.usage }), phase } }),
        continue: watching ? () => send({ paused: false }) : undefined, // Only where this view watches the device.
        takeOver: watching ? () => send({ paused: true }) : undefined,
        stop: () => driving && run(["stop", driving.session]).catch(failed),
        useHere: leasedElsewhere && sessionKey && !holds ? () => claimLease(device.id, sessionKey, list) : undefined,
        action,
      }}
    />
  );
}
