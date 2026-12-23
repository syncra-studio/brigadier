import * as SplashScreen from "expo-splash-screen";
import { haptic } from "./src/haptics";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Linking, Modal, View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context";
import Link, { type Mac } from "./modules/link";
import { QUIET_MS } from "../app/shared/client";
import { CONNECTION_WORDS } from "../app/shared/words";
import { dropLink, focus, hush, linkOf, onEnded, quiet, quietOn, ways } from "./src/link";
import { forgetCache } from "./src/cache";
import { forgetMac } from "./src/compose/state";
import { computers, drop, seed, showing, start, stop, thread } from "./src/mac/mac";
import { MacScreens } from "./src/mac/MacScreens";
import { composerSample, offline, POWER_SHEETS, powers, sample, SAMPLE_MAC, SAMPLE_MACS, sampleAt, SHEETS } from "./src/mac/sample";
import { Confirm } from "./src/act/Confirm";
import { Asks } from "./src/Asks";
import type { Status } from "./src/macs/Macs";
import { warmModels } from "./src/compose/Model";
import { covering, CoverLoader } from "./src/Loader";
import { Intro, introOpen } from "./src/Intro";
import { color } from "./src/theme";
import { Lock, locked } from "./src/Lock";
import { Sheeted } from "./src/pair/art";
import type { Card } from "./src/pair/PairCard";
import { reconcileShowing } from "./src/lists/Sessions";
import { keepLogos } from "./src/lists/logos";
import { LogoShots } from "./src/lists/rows";
import { cancelPairing, hello, look, pair, readQr, signIn, type Offer, type Problem } from "./src/pair/pair";
import { type PairStep, PairSteps } from "./src/pair/Steps";
import { forgetLiveActivity, initLiveActivity, syncLiveActivityTokens } from "./src/liveActivity";
import { claim, isOn, plan, release } from "./src/plan";
import { openSessionLink, register, unregisterPush } from "./src/push";
import { DrawBoundary } from "./src/thread/Row";

/** Tailscale's 100.64/10, as "ip:port". */
const tailnet = (a: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);
// How often a stream on Tailscale or the relay looks for a better way beside it.
const BETTER_MS = 30_000;

type How = "open" | "launch" | "again" | "quiet";
type Per = { busy: boolean; again: boolean; woke: boolean; reaching: number; retryAt: number; delay: number };

const sameStatus = (a: Status | undefined, b: Status) => a === b || (typeof a === "object" && typeof b === "object" && a !== null && b !== null && (("seen" in a && "seen" in b && a.seen === b.seen) || ("paused" in a && "paused" in b && a.paused === b.paused)));

export type At =
  | { at: "loading" | "welcome" | "connect" | "scan" | "code" }
  | { at: "help"; back: At }
  | { at: "finishing"; check?: string }
  | { at: "connected"; mac: Mac }
  | { at: "mac"; mac: Mac }
  | { at: "notice"; problem: Problem; retry?: () => void };

export default function App() {
  const [ready, setReady] = useState(!!sample);
  const [macs, setMacsState] = useState<Mac[] | null>(sample ? SAMPLE_MACS : null);
  const [status, setStatus] = useState<Record<string, Status>>(offline ? { "": { seen: Math.floor(Date.now() / 1000) - 300 } } : sample ? { sample: "connected", win: "connected", mini: { seen: Math.floor(Date.now() / 1000) - 3600 } } : {});
  const [at, setAt] = useState<At>(() => (sample ? sampleAt() : { at: "loading" }));
  // The paired computers, every one kept linked, and what shows and how each stands: for the listeners set up once.
  const kept = useRef<Mac[]>([]);
  const setMacs = (list: Mac[]) => {
    kept.current = list;
    seed(list);
    setMacsState(list);
  };
  const atNow = useRef(at);
  atNow.current = at;
  const statusNow = useRef(status);
  statusNow.current = status;
  // Paired, the list, whatever it has (the saved picked computer, a connected computer, or the first); else pairing [phone-polish D39].
  const home = (list = macs): At => {
    const pick = showing.get();
    const mac = (pick !== "all" ? list?.find((each) => each.pk === pick) : undefined) ?? list?.find((each) => statusNow.current[each.pk] === "connected") ?? list?.[0];
    return mac ? { at: "mac", mac } : { at: "welcome" };
  };
  // Each pairing attempt's number; Cancel moves it on, so the cancelled attempt's result is dropped.
  const attempt = useRef(0);
  // The sign-ins on opening run once; later ones also retry a lost link.
  const opened = useRef(false);
  // Whether a computer or the list is shown, and whether the app went to the background.
  const now = useRef({ shown: false, away: false });
  now.current.shown = at.at === "mac";
  const per = useRef(new Map<string, Per>());
  // The computer the user last chose to open: only its sign-in, once in, shows it.
  const chosen = useRef("");
  const of = (pk: string) => per.current.get(pk) ?? per.current.set(pk, { busy: false, again: false, woke: false, reaching: 0, retryAt: 0, delay: 1000 }).get(pk)!;
  // A brigadier.sh/p link the Camera app (or any app) opened, kept until its Macs are read;
  // undefined until the link the app was opened with (if any) is known, so the sign-in on opening waits for it.
  const [link, setLink] = useState<string | null | undefined>(sample ? null : undefined);

  // Computer `pk`'s stream ended while hushed, and the screens still show it live till a sign-in settles.
  const held = (pk: string) => linkOf(pk).shownNow() >= 0 && linkOf(pk).shownNow() !== linkOf(pk).streamNow();
  /** A hushed end that didn't come back in time shows now, as any lost stream. */
  function reveal(pk: string) {
    if (!linkOf(pk).reveal()) return;
    stop(pk);
    setStatus((s) => (s[pk] === "connected" ? { ...s, [pk]: of(pk).busy ? "connecting" : "lost" } : s));
  }

  const bettering = useRef(false);
  const betterGate = useRef({ at: 0, delay: BETTER_MS });

  function retry(pk: string, floor = 1000, cap = BETTER_MS) {
    const p = of(pk);
    if (p.busy || p.retryAt) return;
    p.delay = Math.max(p.delay, floor);
    p.retryAt = Date.now() + p.delay;
    p.delay = Math.min(p.delay * 2, cap);
  }

  /** Signs in to computer `mac`, beside the others, which go on as they are. */
  async function reach(mac: Mac, how: How) {
    const p = of(mac.pk);
    const mine = ++p.reaching;
    if (how === "open") p.delay = 1000;
    Object.assign(p, { busy: true, again: false, retryAt: 0 });
    const prev = statusNow.current[mac.pk];
    const silent = (how === "quiet" || how === "again") && prev !== undefined && prev !== "connected" && prev !== "lost" && prev !== "connecting";
    if (!held(mac.pk) && !silent) setStatus((s) => (s[mac.pk] === "connecting" ? s : { ...s, [mac.pk]: "connecting" }));
    const result = await signIn(mac, () => mine === p.reaching);
    if (mine !== p.reaching) return;
    p.busy = false;
    // A close during sign-in couldn't schedule its own retry while busy.
    const r = result === "ok" && linkOf(mac.pk).streamNow() < 0 ? "lost" : result;
    if (r !== "ok" && p.again && now.current.shown) return void reach(mac, how);
    if (r !== "ok" && r !== "cancelled" && p.woke && now.current.shown) return again(mac, how);
    // Not back yet in the quiet time: still shown live, it tries again soon.
    if ((r === "lost" || r === "unreachable" || (typeof r === "object" && "seen" in r)) && held(mac.pk) && quietOn(mac.pk)) return retry(mac.pk, 1000, BETTER_MS);
    if (r !== "ok") reveal(mac.pk);
    const next: Status = r === "ok" ? "connected" : r === "limited" ? "unreachable" : r;
    const first = !Object.entries(statusNow.current).some(([pk, s]) => pk !== mac.pk && s === "connected");
    statusNow.current = sameStatus(statusNow.current[mac.pk], next) ? statusNow.current : { ...statusNow.current, [mac.pk]: next };
    setStatus((s) => (sameStatus(s[mac.pk], next) ? s : { ...s, [mac.pk]: next }));
    if (r === "ok" || (typeof r === "object" && "paused" in r)) void claim(mac.pk);
    if (r === "notPaired") (forgetCache(mac.pk), forgetMac(mac.pk));
    if (r === "lost") retry(mac.pk, 1000, BETTER_MS);
    else if (r === "limited") retry(mac.pk, 15_000, 120_000);
    // A computer or relay restarting is back in seconds: 1, 2, 4, 8, 16, then every 30 s.
    else if (r === "unreachable" || (typeof r === "object" && "seen" in r)) retry(mac.pk, 1000, BETTER_MS);
    else if (typeof r === "object" && "paused" in r) retry(mac.pk, 60_000, 300_000);
    if (r !== "ok") return;
    p.woke = false;
    p.delay = (how === "open" && haptic.success(), 1000);
    start(mac.pk, mac.name);
    warmModels(mac.pk);
    if (ways.get()[mac.pk]?.via === "relay") setTimeout(() => AppState.currentState === "active" && void better(true), 2000);
    if (atNow.current.at === "mac" && ((how === "open" && chosen.current === mac.pk) || (how === "launch" && !chosen.current && (showing.get() === "all" ? first : mac.pk === showing.get()) && !thread.get()))) {
      chosen.current = mac.pk;
      focus(mac.pk);
      setAt({ at: "mac", mac });
    }
  }

  function again(mac: Mac, how: How = "again") {
    const p = of(mac.pk);
    if (!now.current.shown || p.busy) return;
    p.woke = false;
    void reach(mac, how);
  }

  async function better(force = false) {
    if (bettering.current || atNow.current.at === "finishing") return;
    if (!force && Date.now() < betterGate.current.at) return;
    const off = (mac: Mac) => {
      const via = ways.get()[mac.pk]?.via;
      return of(mac.pk).busy || !via || via === "wifi" ? null : via;
    };
    const want = kept.current.filter(off);
    if (!want.length) return;
    bettering.current = true;
    let improved = false;
    try {
      const { found } = await look();
      const saved = await Link.macs();
      await Promise.all(want.map(async (mac) => {
        const via = off(mac);
        if (!via) return;
        const kept = saved.find((m) => m.pk === mac.pk) ?? mac;
        const local = [...found.filter((f) => f.pk === mac.pk).map((f) => `bonjour:${f.name}`), ...kept.addresses.filter((a) => !tailnet(a))];
        const link = linkOf(mac.pk);
        const verify = (askOn: (req: object) => Promise<Record<string, any>>) => hello(mac.pk, askOn, false).then((res) => res === "ok");
        const moved = (await link.upgrade(via === "relay" ? [...local, ...kept.addresses.filter(tailnet)] : local, verify)) ??
          (via === "relay" ? await link.upgrade(await link.directTargets(), verify) : null);
        if (!moved) return;
        improved = true;
        stop(mac.pk);
        start(mac.pk, mac.name);
        void register(mac.pk);
        void syncLiveActivityTokens(mac.pk);
        setStatus((s) => (s[mac.pk] === "connected" ? s : { ...s, [mac.pk]: "connected" }));
      }));
      betterGate.current = improved ? { at: 0, delay: BETTER_MS } : { at: Date.now() + betterGate.current.delay, delay: Math.min(betterGate.current.delay * 2, 300_000) };
    } catch (e) {
      console.warn("better way:", e);
    } finally {
      bettering.current = false;
    }
  }

  async function run(how: { offer: Offer } | { code: string }) {
    const mine = ++attempt.current;
    Keyboard.dismiss();
    setAt({ at: "finishing" });
    const r = await pair(how, (check) => mine === attempt.current && setAt({ at: "finishing", check }));
    if (mine !== attempt.current) return;
    if (r === "cancelled") return setAt(home());
    try {
      if (typeof r === "string") {
        if (r === "updatePhone" || r === "updateMac") setMacs(await Link.macs());
        haptic.error();
        return setAt({ at: "notice", problem: r, retry: r === "unreachable" ? () => run(how) : undefined });
      }
      setMacs(await Link.macs());
      // A sign-in to it still running no longer counts, and this pairing's stream is on the network there is now.
      Object.assign(of(r.pk), { reaching: of(r.pk).reaching + 1, busy: false, again: false, retryAt: 0, delay: 1000 });
      setStatus((s) => ({ ...s, [r.pk]: "connected" }));
      start(r.pk, r.name);
      warmModels(r.pk);
      void claim(r.pk);
      focus(r.pk);
      haptic.success();
      setAt({ at: "connected", mac: r });
    } catch {
      haptic.error();
      setAt({ at: "notice", problem: "lost" });
    }
  }

  /** A QR's text, from the scanner or a link: paired only by an offer `readQr` takes; whether it was one. */
  function scanned(url: string) {
    const offer = readQr(url);
    if (offer) void run({ offer });
    return !!offer;
  }

  // The pairing step a card is over (the scanner, the code, or the first step), and each scan's own scanner.
  const behind = useRef<PairStep>("connect");
  const scans = useRef(0);
  const step = (next: PairStep) => {
    if (next === "scan") scans.current++;
    behind.current = next;
    setAt({ at: next });
  };
  // The computer shown last: pairing from it is a sheet over it, which stays as it was under the sheet [D105].
  const under = useRef<Mac | null>(null);
  if (at.at === "mac") under.current = at.mac;
  /** Leaves pairing (✕, a swipe down): a pairing under way stops. */
  function close() {
    attempt.current++;
    if (atNow.current.at === "finishing") cancelPairing();
    setAt(home());
  }
  // A computer on this Wi-Fi showing its code now, offered on Add a computer (the local network is allowed by then).
  const [found, setFound] = useState<string>();
  useEffect(() => {
    if (sample || at.at !== "connect" || !under.current) return setFound(undefined);
    let live = true;
    Link.browse(1500).then(({ found }) => live && setFound(found.find((f) => f.open === "1" && !kept.current.some((m) => m.pk === f.pk))?.name), () => {});
    return () => void (live = false);
  }, [at.at]);

  useEffect(() => {
    if (sample) return;
    // The saved Macs live in the Keychain: if it can't be read, say so rather than look unpaired.
    const load = async () => {
      try {
        const list = await Link.macs();
        reconcileShowing(list);
        setMacs(list);
        // Saved lists show at once, and sign in quietly for a while before anything says it is connecting.
        const saved = list.some((mac) => computers.get()[mac.pk]?.rows.length || computers.get()[mac.pk]?.projects.length);
        if (saved) hush(Date.now() + QUIET_MS);
        // The computer in front's saved list is ready under the loader while it signs in [D108 D20].
        const next = home(list);
        if (next.at === "mac") focus(next.mac.pk);
        // Mount the loader under the native splash before Sessions takes over on layout, unless saved lists show.
        covering.set(next.at === "mac" && !saved);
        setAt(next);
      } catch {
        setAt({ at: "notice", problem: "keychain", retry: load });
      } finally {
        // Even a failed cache read releases the splash when the error screen has laid out.
        setReady(true);
      }
    };
    void load();
    // Network route change: upgrade connected streams without tearing down healthy Wi-Fi; reconnect disconnected ones.
    const path = Link.addListener("path", () => {
      betterGate.current = { at: 0, delay: BETTER_MS };
      let anyConnected = false;
      for (const mac of kept.current) {
        const p = of(mac.pk);
        Object.assign(p, { delay: 1000, retryAt: 0 });
        if (statusNow.current[mac.pk] === "connected" && linkOf(mac.pk).streamNow() >= 0) {
          anyConnected = true;
          continue;
        }
        if (now.current.shown && !p.busy) void reach(mac, "quiet");
        else p.again = true;
      }
      if (anyConnected && now.current.shown) {
        ping(true);
        void better(true);
      }
    });
    const ping = (fast = false) => {
      if (now.current.away) return;
      for (const mac of kept.current) {
        const p = of(mac.pk);
        if (!p.busy && statusNow.current[mac.pk] === "connected") linkOf(mac.pk).ping(fast ? 1_500 : 10_000, () => (p.woke = false));
      }
    };
    // A quiet time over: what didn't come back in it shows now.
    const hushed = quiet.subscribe(() => kept.current.forEach((mac) => !quietOn(mac.pk) && reveal(mac.pk)));
    const wake = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        now.current.away = true;
        hush(Infinity);
      }
      if (state !== "active" || !now.current.away) return;
      now.current.away = false;
      // However long away, the sign-in is silent (D20): it comes back quietly.
      hush(Date.now() + QUIET_MS);
      for (const mac of kept.current) {
        of(mac.pk).woke = true;
        if (linkOf(mac.pk).streamNow() < 0) again(mac);
      }
      if (now.current.shown) ping(true);
      void better();
    });
    const retries = setInterval(() => {
      if (AppState.currentState !== "active" || !now.current.shown) return;
      for (const mac of kept.current) {
        const p = of(mac.pk);
        if (!p.busy && p.retryAt && p.retryAt <= Date.now()) again(mac, "quiet");
      }
    }, 1000);
    const tick = setInterval(() => {
      if (AppState.currentState !== "active" || !now.current.shown) return;
      ping();
      void better();
    }, BETTER_MS);
    const unsubscribe = onEnded((pk, paused) => {
      // Every lost stream retries, including a foreground timeout with no native network-change event.
      const mac = kept.current.find((each) => each.pk === pk);
      // The relay's pause is no cut to hush.
      if (paused !== undefined) linkOf(pk).reveal();
      stop(pk);
      // Cut while hushed (away, just back, or a cut of its own): sign in again at once when active, or schedule retry if inactive (Face ID/CC).
      if (mac && held(pk)) {
        if (AppState.currentState === "active") again(mac, "quiet");
        else ((of(pk).woke = true), retry(pk));
        return;
      }
      if (mac) retry(pk);
      const ended: Status = paused === undefined ? "lost" : { paused };
      setStatus((s) => (s[pk] === "connected" ? { ...s, [pk]: ended } : s));
    });
    // The Camera app's link to brigadier.sh/p (the app's associated domain): on opening, or while it runs.
    const first = (url?: string | null) => setLink((held) => (held === undefined ? (url ?? null) : held));
    Linking.getInitialURL().then(first, () => first(null));
    const links = Linking.addEventListener("url", ({ url }) => setLink(url));
    const stops = [initLiveActivity(), keepLogos()];
    return () => {
      for (const stop of stops) stop();
      path.remove();
      wake.remove();
      hushed();
      clearInterval(tick);
      clearInterval(retries);
      unsubscribe();
      links.remove();
    };
  }, []);

  useEffect(() => {
    if (!link || !macs) return;
    setLink(null);
    if (at.at === "finishing") return;
    if (openSessionLink(link)) return void (at.at !== "mac" && home(macs).at === "mac" && setAt(home(macs)));
    if (!link.startsWith("https://brigadier.sh/p")) return;
    opened.current = true;
    behind.current = "connect";
    if (!scanned(link)) setAt({ at: "notice", problem: "badQr" });
  }, [link, macs]);

  useEffect(() => {
    if (!now.current.shown) return;
    for (const mac of kept.current) if (of(mac.pk).again && !of(mac.pk).busy) void reach(mac, "quiet");
  }, [at.at]);

  useEffect(() => {
    if (sample || !macs || link === undefined || opened.current) return;
    opened.current = true;
    for (const mac of macs) void reach(mac, "launch");
  }, [macs, link]);

  // A computer the relay had paused comes back as soon as the plan lifts its limit.
  const { places } = useSyncExternalStore(plan.subscribe, plan.get);
  useEffect(() => {
    const paused = (s?: Status) => typeof s === "object" && "paused" in s;
    for (const mac of kept.current) if (isOn(places[mac.pk]) && paused(statusNow.current[mac.pk])) again(mac, "quiet");
  }, [places]);

  const connect = useCallback((mac: Mac) => {
    chosen.current = mac.pk;
    if (statusNow.current[mac.pk] !== "connected") return void reach(mac, "open");
    focus(mac.pk);
    setAt({ at: "mac", mac });
  }, []);

  const forget = useCallback(async (mac: Mac) => {
    Object.assign(of(mac.pk), { reaching: of(mac.pk).reaching + 1, busy: false, woke: false, retryAt: 0 });
    void release(mac.pk);
    await unregisterPush(mac.pk);
    linkOf(mac.pk).close();
    dropLink(mac.pk);
    let list: Mac[];
    try {
      await Link.forget(mac.pk);
      list = await Link.macs();
    } catch {
      return setAt({ at: "notice", problem: "keychain" });
    }
    per.current.delete(mac.pk);
    try { localStorage.removeItem(`removed:${mac.pk}`); } catch {}
    drop(mac.pk);
    forgetCache(mac.pk);
    forgetMac(mac.pk);
    forgetLiveActivity(mac.pk);
    if (!list.length) under.current = null;
    setMacs(list);
    reconcileShowing(list);
    setStatus(({ [mac.pk]: _, ...rest }) => rest);
    const next = home(list);
    if (next.at === "mac") focus(next.mac.pk);
    setAt(next);
  }, []);
  const onAdd = useCallback(() => setAt({ at: "connect" }), []);

  // Pairing: its step, and a card over it once a code was read [D105].
  const card: Card | null = at.at === "finishing" || at.at === "connected" ? at : at.at === "notice" && at.problem !== "keychain" ? { at: "problem", problem: at.problem } : null;
  const base = card ? behind.current : at.at;
  const help = () => setAt({ at: "help", back: at });
  const shownMac = at.at === "mac" ? at.mac : under.current;
  const paired = useMemo(() => ({ macs: macs ?? (shownMac ? [shownMac] : []), status }), [macs, shownMac, status]);
  const isLocked = useSyncExternalStore(locked.subscribe, locked.get);
  const cover = useSyncExternalStore(covering.subscribe, covering.get);
  const introShowing = useSyncExternalStore(introOpen.subscribe, introOpen.get);
  const splashed = useRef(false);
  const hideSplash = useCallback(() => {
    if (splashed.current) return;
    splashed.current = true;
    void SplashScreen.hideAsync().catch(() => {});
  }, []);
  const showSteps = at.at !== "mac" && at.at !== "loading";
  const steps = showSteps ? (
    <PairSteps at={at} base={base} card={card} scans={scans.current} found={found} sample={!!sample} sheeted={!!under.current} step={step}
      backFromHelp={() => at.at === "help" && setAt(at.back)} backFromNotice={() => setAt(home())} onClose={close} onHelp={help}
      onScanBrowse={() => !sample && void Link.browse(1000)} onScanned={scanned} onCode={(code) => void run({ code })}
      onConnected={(mac) => (showing.set(mac.pk), setAt({ at: "mac", mac }))}
      onFix={(fix) => {
        const retry = at.at === "notice" ? at.retry : undefined;
        if (fix === "again" && retry) return retry();
        if (fix === "scan" || fix === "code") return step(fix);
        if (fix === "again") return step(behind.current);
        setAt(home());
      }}
    />
  ) : null;

  if (!ready) return null;
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
    <KeyboardProvider>
      <View style={{ flex: 1, backgroundColor: color.ground }} onLayout={hideSplash}>
      <StatusBar style="light" />
      {/* A screen that throws shows a line, not a blank app [A9 B1]. */}
      {shownMac && <DrawBoundary summary="This screen couldn’t be shown"><MacScreens name={shownMac.name} paired={paired} onConnect={connect} onForget={forget} onAdd={onAdd} open={sample?.startsWith("thread") || sample === "markdown" ? "thread" : sample?.startsWith("start") ? "start" : powers || composerSample || SHEETS.includes(sample!) ? "thread" : undefined} /></DrawBoundary>}
      {/* Smooth launch & connecting cover matching native splash pixel-for-pixel; skipped while Intro owns launch. */}
      <CoverLoader visible={!introShowing && (at.at === "loading" || (cover && at.at === "mac"))} words={at.at === "loading" ? undefined : CONNECTION_WORDS.connecting} />
      {under.current && at.at !== "loading" ? (
        <Modal visible={at.at !== "mac" && !isLocked} presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
          <Sheeted.Provider value>{steps}</Sheeted.Provider>
        </Modal>
      ) : steps}
      {sample && POWER_SHEETS[sample] && <Confirm {...POWER_SHEETS[sample]} onDone={() => {}} />}
      <Asks />
      <Intro disabled={!!sample} />
      <Lock />
      <LogoShots />
      </View>
    </KeyboardProvider>
    </SafeAreaProvider>
  );
}
