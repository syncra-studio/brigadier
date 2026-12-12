import * as SplashScreen from "expo-splash-screen";
import { haptic } from "./src/haptics";
import { StatusBar } from "expo-status-bar";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState, Keyboard, Linking, Modal, StyleSheet, View } from "react-native";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context";
import Link, { type Mac } from "./modules/link";
import { PROTO } from "../app/shared/proto";
import { CONNECTION_WORDS } from "../app/shared/words";
import { dropLink, focus, hush, linkOf, onEnded, ways } from "./src/link";
import { forgetCache } from "./src/cache";
import { forgetMac } from "./src/compose/state";
import { drop, seed, start, stop, thread } from "./src/mac/mac";
import { MacScreens } from "./src/mac/MacScreens";
import { composerSample, offline, POWER_SHEETS, powers, sample, SAMPLE_MAC, SAMPLE_MACS, sampleAt, SHEETS } from "./src/mac/sample";
import { Confirm } from "./src/act/Confirm";
import { Asks } from "./src/Asks";
import type { Status } from "./src/macs/Macs";
import { warmModels } from "./src/compose/Model";
import { covering, Loader } from "./src/Loader";
import { color } from "./src/theme";
import { Lock, locked } from "./src/Lock";
import { Sheeted } from "./src/pair/art";
import type { Card } from "./src/pair/PairCard";
import { reconcileShowing, showing } from "./src/lists/Sessions";
import { keepLogos } from "./src/lists/logos";
import { cancelPairing, hello, look, pair, readQr, signIn, type Offer, type Problem } from "./src/pair/pair";
import { type PairStep, PairSteps } from "./src/pair/Steps";
import { forgetLiveActivity, initLiveActivity } from "./src/liveActivity";
import { openSessionLink } from "./src/push";
import { DrawBoundary } from "./src/thread/Row";

/** Tailscale's 100.64/10, as "ip:port". */
const tailnet = (a: string) => /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a);
// How often a stream on Tailscale or the relay looks for a better way beside it.
const BETTER_MS = 30_000;
// Back within this, a stream iOS cut while the app was suspended signs in again quietly; the computer keeps its sign-in
// that long (`IDLE` in crates/daemon/src/remote/devices.rs), so it resumes. Longer away, it shows as it reconnects.
const AWAY_MS = 15 * 60_000;
// How long, once back, the quiet sign-in has before the screens say it is reconnecting.
const QUIET_MS = 5_000;

/**
 * How a sign-in came about: the user's Open or Try again (shows the computer once in), the one on opening (the first
 * in shows its computer, while the list still shows), coming back from the background (its failure shows the list
 * while no other computer is connected), or a network change (changes nothing shown).
 */
type How = "open" | "launch" | "again" | "quiet";
/**
 * Each paired computer's sign-ins: whether one runs, whether the network changed while it ran or nothing was shown
 * (what a network change reaches again, once it can), whether the app came back and it hasn't yet signed in again for
 * that, the latest one's number (only its result counts), and when to retry a transient failure with backoff.
 */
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
  const [at, setAt] = useState<At>(sample ? sampleAt() : { at: "loading" });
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
    const r = await signIn(mac, () => mine === p.reaching);
    if (mine !== p.reaching) return;
    p.busy = false;
    if (p.again && now.current.shown) return void reach(mac, how);
    if (r !== "ok" && r !== "cancelled" && p.woke && now.current.shown) return again(mac, how);
    if (r !== "ok") reveal(mac.pk);
    const next: Status = r === "ok" ? "connected" : r === "limited" ? "unreachable" : r;
    setStatus((s) => (sameStatus(s[mac.pk], next) ? s : { ...s, [mac.pk]: next }));
    if (r === "notPaired") (forgetCache(mac.pk), forgetMac(mac.pk));
    if (r === "lost") retry(mac.pk, 1000, BETTER_MS);
    else if (r === "limited") retry(mac.pk, 15_000, 120_000);
    else if (r === "unreachable" || (typeof r === "object" && "seen" in r)) retry(mac.pk, 30_000, 120_000);
    else if (typeof r === "object" && "paused" in r) retry(mac.pk, 60_000, 300_000);
    if (r !== "ok") return;
    p.delay = (how === "open" && haptic.success(), 1000);
    start(mac.pk, mac.name);
    warmModels(mac.pk);
    if (ways.get()[mac.pk]?.via === "relay") setTimeout(() => AppState.currentState === "active" && void better(true), 2000);
    const first = !Object.entries(statusNow.current).some(([pk, s]) => pk !== mac.pk && s === "connected");
    if (atNow.current.at === "mac" && ((how === "open" && chosen.current === mac.pk) || (how === "launch" && (showing.get() === "all" ? first : mac.pk === showing.get()) && !thread.get()))) {
      focus(mac.pk);
      setAt({ at: "mac", mac });
    }
  }

  /**
   * Back from the background, the stream iOS cut is signed in to again, as the device sign-in always is: resume while
   * the computer's sign-in lives, else a fresh signature. A failure retries with backoff; while another
   * sign-in to it runs, that one's end decides (in `reach`).
   */
  function again(mac: Mac, how: How = "again") {
    const p = of(mac.pk);
    if (!now.current.shown || p.busy) return;
    p.woke = false;
    void reach(mac, how);
  }

  /**
   * Each stream on the relay tries Wi-Fi and Tailscale beside it, one on Tailscale Wi-Fi: found on Bonjour (one look
   * for all of them) or at the addresses kept, local before tailnet. A way that signs in takes the stream's place, and
   * its computer is said hello and subscribed to again on it; one that doesn't changes nothing [D11].
   */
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
        const verify = (askOn: (req: object) => Promise<Record<string, any>>) => hello(mac.pk, askOn).then((res) => res === "ok");
        const moved = (await link.upgrade(via === "relay" ? [...local, ...kept.addresses.filter(tailnet)] : local, verify)) ??
          (via === "relay" ? await link.upgrade(await link.directTargets(), verify) : null);
        if (!moved) return;
        improved = true;
        stop(mac.pk);
        start(mac.pk, mac.name);
        setStatus((s) => ({ ...s, [mac.pk]: "connected" }));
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
        // The computer in front's saved list is ready under the loader while it signs in [D108 D20].
        const next = home(list);
        if (next.at === "mac") focus(next.mac.pk);
        setAt(next);
      } catch {
        setAt({ at: "notice", problem: "keychain", retry: load });
      } finally {
        // Even a failed cache read releases the splash when the error screen has laid out.
        setReady(true);
      }
    };
    void load();
    // Joining Wi-Fi or leaving it: every computer signs in again, the direct path first, so the relay is used only
    // while it must be.
    const path = Link.addListener("path", () => {
      betterGate.current = { at: 0, delay: BETTER_MS };
      for (const mac of kept.current) {
        Object.assign(of(mac.pk), { delay: 1000, retryAt: 0 });
        if (now.current.shown && !of(mac.pk).busy) void reach(mac, "quiet");
        else of(mac.pk).again = true;
      }
    });
    const ping = (quiet = false) => {
      for (const mac of kept.current) {
        if (of(mac.pk).busy || statusNow.current[mac.pk] !== "connected") continue;
        const link = linkOf(mac.pk), n = link.streamNow();
        try {
          link.request({ op: "hello", proto: PROTO, build: Link.build }, (r) => r.ok || link.close(n), quiet ? 4_000 : 10_000, true);
        } catch {
          if (!quiet) link.close(n);
        }
      }
    };
    let left = 0;
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const wake = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        now.current.away = true;
        left = Date.now();
        clearTimeout(quiet);
        hush(Infinity);
      }
      if (state !== "active" || !now.current.away) return;
      now.current.away = false;
      const short = Date.now() - left < AWAY_MS;
      hush(short ? Date.now() + QUIET_MS : 0);
      const revealAll = () => kept.current.forEach((mac) => reveal(mac.pk));
      if (short) quiet = setTimeout(revealAll, QUIET_MS);
      else revealAll();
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
      // Cut while hushed (away, or just back): signed in again quietly, shown only if that fails.
      if (mac && held(pk)) return void (AppState.currentState === "active" && again(mac, "quiet"));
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
      clearTimeout(quiet);
      clearInterval(tick);
      clearInterval(retries);
      unsubscribe();
      links.remove();
    };
  }, []);

  // Before the sign-in on opening, which the link's pairing takes the place of. A link during a pairing is dropped, so
  // the pairing on screen (its 6 digits, its Cancel) is never replaced or run over; one not to brigadier.sh/p (the
  // app's own scheme, which any app may open) is no QR and changes nothing.
  useEffect(() => {
    if (!link || !macs) return;
    setLink(null);
    if (at.at === "finishing") return;
    if (openSessionLink(link)) return void (at.at !== "mac" && home(macs).at === "mac" && setAt(home(macs)));
    if (!link.startsWith("https://brigadier.sh/p")) return;
    opened.current = true;
    // Its card is over the first step, not over a scanner or code left from an earlier pairing.
    behind.current = "connect";
    if (!scanned(link)) setAt({ at: "notice", problem: "badQr" });
  }, [link, macs]);

  // A network change kept while pairing or signing in: acted on once a computer or the list shows.
  useEffect(() => {
    if (!now.current.shown) return;
    for (const mac of kept.current) if (of(mac.pk).again && !of(mac.pk).busy) void reach(mac, "quiet");
  }, [at.at]);

  // Once the paired computers are read, sign in to every one of them at once [phone-polish D25].
  useEffect(() => {
    if (sample || !macs || link === undefined || opened.current) return;
    opened.current = true;
    for (const mac of macs) void reach(mac, "launch");
  }, [macs, link]);

  const connect = useCallback((mac: Mac) => {
    chosen.current = mac.pk;
    if (statusNow.current[mac.pk] !== "connected") return void reach(mac, "open");
    focus(mac.pk);
    setAt({ at: "mac", mac });
  }, []);

  const forget = useCallback(async (mac: Mac) => {
    Object.assign(of(mac.pk), { reaching: of(mac.pk).reaching + 1, busy: false, woke: false });
    linkOf(mac.pk).close();
    dropLink(mac.pk);
    of(mac.pk).retryAt = 0;
    let list: Mac[];
    try {
      await Link.forget(mac.pk);
      list = await Link.macs();
    } catch {
      return setAt({ at: "notice", problem: "keychain" });
    }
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
  const steps = (
    <PairSteps
      at={at}
      base={base}
      card={card}
      scans={scans.current}
      found={found}
      sample={!!sample}
      sheeted={!!under.current}
      step={step}
      backFromHelp={() => at.at === "help" && setAt(at.back)}
      backFromNotice={() => setAt(home())}
      onClose={close}
      onHelp={help}
      // Asks for the local network now, while the camera is being aimed, not when the code is read.
      onScanBrowse={() => !sample && void Link.browse(1000)}
      onScanned={scanned}
      onCode={(code) => void run({ code })}
      onConnected={(mac) => (showing.set(mac.pk), setAt({ at: "mac", mac }))}
      onFix={(fix) => {
        const retry = at.at === "notice" ? at.retry : undefined;
        if (fix === "again" && retry) return retry();
        if (fix === "scan" || fix === "code") return step(fix);
        if (fix === "again") return step(behind.current);
        setAt(home());
      }}
    />
  );

  if (!ready) return null;
  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
    <KeyboardProvider>
      <View style={{ flex: 1, backgroundColor: color.background }} onLayout={() => void SplashScreen.hideAsync().catch(() => {})}>
      <StatusBar style="light" />
      {/* Opening, until the paired computers are read: the launch screen's black, the mark moving on it. */}
      {at.at === "loading" && <Loader />}
      {/* A screen that throws shows a line, not a blank app [A9 B1]. */}
      {shownMac && <DrawBoundary summary="This screen couldn’t be shown"><MacScreens name={shownMac.name} paired={paired} onConnect={connect} onForget={forget} onAdd={onAdd} open={sample?.startsWith("thread") || sample === "markdown" ? "thread" : sample?.startsWith("start") ? "start" : powers || composerSample || SHEETS.includes(sample!) ? "thread" : undefined} /></DrawBoundary>}
      {cover && at.at === "mac" && <View style={StyleSheet.absoluteFill}><Loader words={CONNECTION_WORDS.connecting} /></View>}
      {under.current && at.at !== "loading" ? (
        <Modal visible={at.at !== "mac" && !isLocked} presentationStyle="pageSheet" animationType="slide" onRequestClose={close}>
          <Sheeted.Provider value>{steps}</Sheeted.Provider>
        </Modal>
      ) : steps}
      {sample && POWER_SHEETS[sample] && <Confirm {...POWER_SHEETS[sample]} onDone={() => {}} />}
      <Asks />
      <Lock />
      </View>
    </KeyboardProvider>
    </SafeAreaProvider>
  );
}
