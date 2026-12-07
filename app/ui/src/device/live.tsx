import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { ask, simHandlers, useDaemon } from "../daemon";
import { Phone } from "../icons";
import { run } from "../onboarding/api";
import { DEVICE_WORDS as W, type Control, type DeviceState, type LogLine, type Platform, type SimInput, type SimPush } from "../../../shared/device";
import { codecOf, edgeOf, handed, placed, sizeOf, take, unturn, usePainter, type Picture } from "./picture";
import type { Shape } from "./frame";
import { captured } from "./capture";
import { useDevicePoint } from "./point";
import { useTwoFingers } from "./fingers";
import { cardKey, DeviceTab, FLAGS, type Flags, type Mod, type Place } from "./tab";
import { useZoom } from "./zoom";
import { inPlace, making, standIn, useAddDevice, useBootFrom } from "./add";
import { askClose } from "./close";
import { DriverCursor, useDriving } from "./driver";
import { around, closeTab, setHolder, swap, toMain, toPanel, toPip, toWindow, useDeviceList, useHeld, useHolder, useShownTimes, useViews, type Where } from "./views";

/*
 * The Device tab, live (simulator.md "The tab"): the helper's frames over the daemon socket, H.264 through WebCodecs or
 * whole PNGs, drawn on a canvas; the owner's touches as 0–1 of the screen and keys while the canvas has focus. Rust
 * decides the take-over (sim/live.rs): the owner's first touch pauses the agent holding the device.
 */

const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "Dead", "Process", "Unidentified"]);
const LOG_CAP = 500;

/** Whether the page is shown: a minimized window or hidden tab stops its streams (simulator.md "Load"). */
function useShown() {
  const [shown, setShown] = useState(!document.hidden);
  useEffect(() => {
    const heard = () => setShown(!document.hidden);
    document.addEventListener("visibilitychange", heard);
    return () => document.removeEventListener("visibilitychange", heard);
  }, []);
  return shown;
}

/** Devices picked or added shut down in the panel, to boot once their card shows. */
export const bootOnShow = new Set<string>();

const failed = (cause: unknown) => showToast(String(cause instanceof Error ? cause.message : cause), { tone: "error" });

/**
 * A device, live. In a main-area tab (`place` "tab") it's the session's device, as S.4's (D56); elsewhere it's `id`,
 * in the current project, whoever holds it (D52). `active` false (a hidden tab, a closed panel) stops the stream.
 */
export function DeviceView({ owner, id, place = "tab", active = true, onExpand }: { owner?: string; id?: string; place?: Place; active?: boolean; onExpand?: () => void }) {
  const { daemon, rows } = useDaemon();
  const { views, project } = useViews();
  const shownPage = useShown();
  const [took] = useState(() => take(id));
  const [size, setSize] = useState<{ w: number; h: number } | undefined>(took && sizeOf(took.picture));
  const [flags, setFlags] = useState<Flags>(FLAGS);
  const [devices, list] = useDeviceList();
  const [picked, setPicked] = useState<string>();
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
  const [shape, setShape] = useState<Shape>();
  // Whether this watch has said who drives it: a frame taken over from another view (below) doesn't.
  const [told, setTold] = useState(false);
  // Its agent's last press, 0–1 of the screen, where its cursor stays (driver.tsx).
  const [tap, setTap] = useState<{ x: number; y: number }>();
  const watch = useRef<string | null>(null);
  const shown = useRef<{ picture?: Picture; rot: number; turn: number }>(took ? { picture: took.picture, rot: took.rot, turn: took.turn } : { rot: 0, turn: 0 });
  const { canvas, canvasRef, side, videoRef, put, replay } = usePainter(shown);
  const sideNow = useRef(side);
  sideNow.current = side;
  const adder = useAddDevice();

  const all = Array.isArray(devices) ? devices : [];
  // A view of its own device shows that one or none: one deleted outside Brigadier isn't stood in for. One Add is
  // making, or made but not listed yet, shows as itself (add.tsx).
  const device =
    id !== undefined
      ? (all.find((each) => each.id === id) ?? making.get(id))
      : (all.find((each) => each.id === picked) ??
        (picked !== undefined ? making.get(picked) : undefined) ??
        all.find((each) => each.holder === owner) ??
        all.find((each) => each.booted && !each.holder) ??
        all.find((each) => each.platform === "ios") ??
        all[0]);
  // A main-area tab of no device of its own (before D77) is the session's; the rest show the holder instead (D52).
  const mine = place === "tab" && id === undefined;
  const held = mine && device?.holder && device.holder !== owner ? device.holder : null;
  // A device in its own window rests elsewhere, with Show here (D57).
  const elsewhere = place !== "window" && Boolean(device && views.windows.some((each) => each.device === device.id));
  // Read again when it comes back from its window, or an agent shows it again: it may have booted or shut down meanwhile.
  const reshown = useShownTimes(device?.id);
  useEffect(() => {
    if (daemon && !elsewhere) list();
  }, [daemon, list, elsewhere, reshown]);
  // Booting, whoever asked: a device reads as booted while it still boots, and a stream then would start too soon.
  const bootFrom = useBootFrom(device, all, id, bootAt);
  const booting = bootFrom !== undefined;
  // Its screen's shape, for its frame (D70); an emulator's cut-out and corners are known once it runs, so it's read
  // again when booting ends, the AVD's sizes kept meanwhile, and when the stream's proportions change: a foldable
  // folded or opened shows another screen (a turn or a smaller stream keeps them).
  const proportion = size && Math.round((100 * Math.min(size.w, size.h)) / Math.max(size.w, size.h));
  useEffect(() => setShape(undefined), [device?.id]);
  useEffect(() => {
    if (!daemon || !device || standIn(device.id)) return;
    let current = true;
    ask({ op: "sim_shape", project, device: device.id }, (reply) => current && reply.ok && setShape(reply.shape));
    return () => void (current = false);
  }, [daemon, project, device?.id, device?.booted, booting, proportion]);
  const bootFailed = bootError?.id === device?.id ? bootError : undefined;
  const { zoom, physical, zoomTo, fits } = useZoom(shape, turns, place, device?.id, canvas);
  const watching = Boolean(daemon && active && shownPage && device?.booted && !booting && !bootFailed && !held && !elsewhere);
  const point = useDevicePoint(owner, project, device?.id, watching && Boolean(shown.current.picture) && (place === "tab" || place === "panel") && (state.kind === "live" || state.kind === "paused"), canvas, shown);
  // Who drives it now (D75): a watch hears it live, under `live:`, "" for nobody, once it has said; any view's last device list says it too.
  const agent = watching && told && (state.kind === "live" || state.kind === "paused") ? (state.driver ?? "") : null;
  const driven = useHeld(device?.id);
  const holds = useHolder(device?.id);
  const driving = useDriving((state.kind === "live" || state.kind === "paused" ? state.driver : undefined) || holds, state.kind === "paused");
  useEffect(() => setTap(undefined), [driving?.session]); // Another chat's cursor starts in the middle.
  useEffect(() => {
    if (!device) return;
    setHolder(`live:${device.id}`, agent);
    return () => setHolder(`live:${device.id}`, null);
  }, [device?.id, agent]);
  useEffect(() => {
    if (place !== "tab" || !owner) return;
    setHolder(`tab:${owner}`, driven ? "held" : null);
    return () => setHolder(`tab:${owner}`, null);
  }, [place, owner, driven]);
  // Only a watch hears its holder change: a shown one held elsewhere is asked again till it's free, any other shown
  // unwatched one now and then, so its agent's cursor shows (D75) and a shut-down one learns it was booted elsewhere.
  // A main-area tab behind another too, with no stream: its title shows its holder's task.
  const unwatched = Boolean(device && !watching);
  useEffect(() => {
    if (!daemon || !(active || place === "tab") || !(held || unwatched)) return;
    // At once too, so a panel opened after a boot or shut down elsewhere never shows the old state for a while.
    list();
    const again = setInterval(list, booting ? 1000 : held ? 3000 : 5000);
    return () => clearInterval(again);
  }, [held, active, place, unwatched, daemon, booting, list]);
  const title = (id: string) => rows?.find((row) => row.id === id)?.title || W.agent;

  // Remounted in one commit (its panel drawn again), a view renders before the old one hands its frame over below: it takes it here.
  useEffect(() => {
    const late = shown.current.picture ? undefined : take(id);
    if (!late) return;
    [shown.current.rot, shown.current.turn] = [late.rot, late.turn];
    const { w, h } = sizeOf(late.picture);
    setSize({ w, h }), setTurns(late.rot % 4);
    setState((was) => (was.kind === "starting" ? { kind: "live" } : was)), put(late.picture);
  }, []);
  // Gone from this place: its last frame goes to its next view (above). Before the reset below, which then finds none.
  useEffect(
    () => () => {
      const { picture, rot, turn } = shown.current;
      if (!picture || id === undefined) return;
      handed.get(id)?.picture.close();
      handed.set(id, { picture, rot, turn, at: performance.now() });
      shown.current = { rot: 0, turn: 0 };
    },
    [id],
  );

  // Another device, the daemon gone, or a boot or shut down: no picture and not shown as live. A view only hidden
  // keeps both, so it resumes on its last frame instead of Starting up (D74).
  useEffect(
    () => () => {
      setState({ kind: "starting" });
      shown.current.picture?.close();
      shown.current = { rot: 0, turn: 0 };
    },
    [daemon, device?.id, device?.booted],
  );

  useEffect(() => {
    if (!watching || !device) return;
    // With a frame, it again as the view comes to the front (a hidden view's video may never have taken it); else Starting up.
    void (shown.current.picture ? replay() : setState({ kind: "starting" })), setTold(false);
    setLogs([]);
    setApps({ list: [] });
    let app: string | null = null;
    let mine: string | null = null;
    let gone = false;
    let decoder: VideoDecoder | undefined;
    let configured = "";
    let askedKey = false;
    let skipping = false;
    let pngs = 0;
    // Each frame's turns, by its timestamp, till it's decoded: the picture and how it's turned show together, so a
    // press meanwhile never maps through the next frame's turn.
    const turns = new Map<number, [number, number]>();
    const show = (picture: Picture, [rot, turn]: [number, number]) => {
      const { w: pw, h: ph } = sizeOf(picture);
      setSize((was) => (was?.w === pw && was.h === ph ? was : { w: pw, h: ph }));
      setTurns(rot % 4);
      [shown.current.rot, shown.current.turn] = [rot, turn];
      put(picture);
    };
    const keyframe = () => {
      if (askedKey || !mine) return;
      askedKey = true;
      ask({ op: "sim_input", watch: mine, keyframe: true });
    };
    const h264 = (push: Extract<SimPush, { ev: "frame" }>) => {
      const data = Uint8Array.fromBase64(push.data);
      const codec = push.key ? codecOf(data) : null;
      if (codec && `${codec} ${push.w}x${push.h}` !== configured) {
        if (decoder && decoder.state !== "closed") decoder.close();
        decoder = new VideoDecoder({
          output: (frame) => (show(frame, turns.get(frame.timestamp) ?? [shown.current.rot, shown.current.turn]), turns.forEach((_, at) => at <= frame.timestamp && turns.delete(at))),
          // A lost place starts again from the next key frame.
          error: () => ((configured = ""), (askedKey = false), keyframe()),
        });
        decoder.configure({ codec, optimizeForLatency: true });
        configured = `${codec} ${push.w}x${push.h}`;
      }
      if (push.key) [askedKey, skipping] = [false, false];
      if (!decoder || decoder.state !== "configured") return keyframe();
      // A decoder falling behind skips to the next key frame rather than showing ever later frames (Orca caps at 8).
      if (!push.key && (skipping || decoder.decodeQueueSize > 3)) return ((skipping = true), keyframe());
      const timestamp = Math.round(performance.now() * 1000);
      turns.set(timestamp, [push.rot ?? push.turn ?? 0, push.turn ?? 0]);
      decoder.decode(new EncodedVideoChunk({ type: push.key ? "key" : "delta", timestamp, data }));
    };
    const handler = (frame: Record<string, any>) => {
      if (frame.sim !== mine) return;
      const push = frame as SimPush;
      if (push.ev === "frame") {
        if (push.codec === "h264") return h264(push);
        // The newest PNG only: one still decoding when a newer lands is dropped.
        const n = ++pngs;
        const at: [number, number] = [push.rot ?? push.turn ?? 0, push.turn ?? 0];
        void createImageBitmap(new Blob([Uint8Array.fromBase64(push.data)], { type: "image/png" })).then((bitmap) => (n === pngs && mine ? show(bitmap, at) : bitmap.close()));
      } else if (push.ev === "state") {
        // Live with no driver, from the watch itself: nobody holds it, whatever the last list said.
        setState(push.state), setTold(true), push.state.kind === "live" && !push.state.driver && setHolder(device.id, null);
      } else if (push.ev === "logs") setLogs((was) => [...was, ...push.lines].slice(-LOG_CAP));
      else if (push.ev === "apps") {
        // Another app's logs start afresh.
        if (push.app !== app) setLogs([]);
        app = push.app;
        setApps({ list: push.apps, app: push.app ?? undefined });
      } else if (push.ev === "tap") (ring(push.x, push.y), setTap({ x: push.x, y: push.y }));
      else if (push.ev === "ended") setState({ kind: "helperFailed", reason: push.error });
    };
    simHandlers.add(handler);
    const asked = sideNow.current;
    ask({ op: "sim_watch", project, device: device.id, side: asked }, (reply) => {
      // An answer that lands after the view went stops its stream.
      if (gone) return reply.ok && ask({ op: "sim_watch", watch: reply.watch, stop: true });
      if (!reply.ok) return setState({ kind: "helperFailed", reason: String(reply.error) });
      mine = watch.current = reply.watch;
      // Resized while it started.
      if (sideNow.current !== asked && sideNow.current) ask({ op: "sim_input", watch: mine, side: sideNow.current });
      // Frames that came before this answer were dropped, the first key frame among them.
      keyframe();
    });
    return () => {
      gone = true;
      simHandlers.delete(handler);
      // Body buttons still held are let go by the daemon as the watch ends (live.rs).
      if (mine) ask({ op: "sim_watch", watch: mine, stop: true });
      mine = watch.current = null;
      if (decoder && decoder.state !== "closed") decoder.close();
    };
    // A new connection (a socket process that died is forked again with no disconnect between) watches again.
  }, [watching, daemon, project, device?.id, attempt, put, replay]);

  useEffect(() => {
    if (!booting) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [booting]);

  const send = (input: SimInput) => watch.current && ask({ op: "sim_input", watch: watch.current, ...input });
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
  function press(phase: "down" | "move" | "up", event: PointerEvent<HTMLCanvasElement>) {
    const at = placed(event.currentTarget);
    const clamp = (n: number) => Math.min(1, Math.max(0, n));
    const [u, v] = [clamp((event.clientX - at.left) / at.width), clamp((event.clientY - at.top) / at.height)];
    if (phase === "down") edge.current = device?.platform === "ios" ? edgeOf(u, v, shown.current.rot) : undefined;
    const [x, y] = unturn(u, v, shown.current.rot);
    send({ press: { phase, x, y, ...(edge.current && { edge: edge.current }) } });
  }

  function key(event: KeyboardEvent<HTMLCanvasElement>) {
    // ⌘ combinations stay the app's (close, switch tabs), the card's own go to it; composing waits for its text.
    if (event.nativeEvent.isComposing || event.metaKey || MODIFIERS.has(event.key) || cardKey(event.nativeEvent)) return;
    event.preventDefault();
    const mods = (["shift", "ctrl", "alt"] as const).filter((mod) => event[`${mod}Key`]);
    send({ key: { key: event.key, mods } });
  }

  const boot = (which = device?.id) => {
    if (!which) return;
    setBootError(undefined);
    setBootAt(Date.now());
    setNow(Date.now());
    ask({ op: "sim_boot", device: which, project }, (reply) => {
      setBootAt(undefined);
      if (!reply.ok) setBootError({ id: which, reason: String(reply.error), timedOut: reply.timedOut === true });
      list();
    });
  };
  // A panel's card is keyed by its device: another device's card is a new one, which boots it as it shows.
  // A card that stays, or a window whose new one opens in another page, boots it now; the rest on show.
  const bootThere = (id: string) => (mine || place === "window" ? boot(id) : void bootOnShow.add(id));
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
    : held
    ? { kind: "inUse", session: title(held) }
    : booting
      ? { kind: "booting", seconds: Math.max(0, Math.floor((now - bootFrom) / 1000)), step: standIn(device.id) ? "creating" : device.booting?.setup ? "setup" : undefined }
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
        ? () => void (window.location.hash = `#thread/${encodeURIComponent(held ?? "")}`)
        : () => (list(), setState({ kind: "starting" }), setAttempt((n) => n + 1));

  // `after` comes once the answer's in, refused or not.
  const control = (each: Control, then?: (reply: Record<string, any>) => void, after?: () => void) =>
    ask({ op: "sim_control", project, device: device.id, ...each }, (reply) => (reply.ok ? then?.(reply) : failed(reply.error), after?.()));
  // A screenshot or recording lands on the Desktop, as Claude's do, and its thumbnail shows (D131).
  const saved = (reply: Record<string, any>) => captured(device.id, String(reply.path), typeof reply.seconds === "number" ? reply.seconds : undefined);
  const clipboard = () => navigator.clipboard.readText().catch(() => "");
  const move = (to: Where) => {
    if (to === "panel") return toPanel(device.id);
    if (to === "pip") return toPip(device.id);
    if (to === "tab") return toMain(device.id);
    if (place === "window") return;
    const box = canvas.current?.getBoundingClientRect();
    const at = box ? { x: window.screenX + box.left + box.width / 2, y: window.screenY + box.top } : { x: window.screenX + innerWidth / 2, y: window.screenY + 80 };
    toWindow(device.id, around(at));
  };

  return (
    <>
    {adder.dialog}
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
      point={point.available ? point : undefined}
      screen={
        <div className="device-screen relative h-full w-full">
          <video ref={videoRef} muted playsInline disablePictureInPicture aria-hidden className="device-video" />
          <canvas
            ref={canvasRef}
            tabIndex={0}
            data-own-keys
            aria-label={device.name}
            className={`relative h-full w-full touch-none object-contain outline-none${point.pointing ? " pointer-events-none" : ""}`}
            // While the screen has focus the app menu's keys are the device's: ⌘C copies there, ⌘S saves its screenshot.
            onFocus={() => window.brigadier?.ignoreMenuKeys(true)}
            onBlur={() => window.brigadier?.ignoreMenuKeys(false)}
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
          />
          {point.overlay}
          {two.rings}
          <DriverCursor driving={driving} at={tap} small={place === "pip"} />
        </div>
      }
      on={{
        // Another device starts afresh, from a fresh list: the last one's failure isn't its.
        device: (next) => {
          if (next === device.id) return;
          if (mine) setPicked(next);
          else swap(device.id, next);
          setState({ kind: "starting" });
          // Available devices boot when picked (D66).
          if (all.some((each) => each.id === next && !each.booted && !each.booting)) bootThere(next);
          else list();
        },
        // Add's chooser; the new device takes this card's place at once, as Creating (add.tsx).
        add: (platform: Platform) => adder.open(platform, inPlace(device.id, mine ? setPicked : place === "window" ? undefined : null, (real) => (list(), bootThere(real)))),
        shutDown: () => control({ control: "shutdown" }, () => list()),
        chord: (key: string, mods: Mod[]) => send({ key: { key, mods } }),
        paste: () => {
          const chord = () => send({ key: { key: "v", mods: [device.platform === "ios" ? "meta" : "ctrl"] } });
          if (!flags.macClipboard) return chord();
          void clipboard().then((text) => control({ control: "setClipboard", text }, chord));
        },
        control: (each: Control, then?: () => void) =>
          control(each, (reply) => {
            if (each.control === "screenshot" || (each.control === "record" && !each.value)) saved(reply);
            // Rust's word, so every view of the device shows it, however many come and go.
            if (each.control === "record") list();
            if (each.control === "set" && !String(reply.text).startsWith("Done")) showToast(String(reply.text));
            // The volume as the device reads it after the press (control.rs).
            if (each.control === "button") showToast(String(reply.text));
          }, then),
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
        action,
      }}
    />
    </>
  );
}
