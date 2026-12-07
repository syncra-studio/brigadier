// A mockup's tab on Rust's mockup (`mockup <wid>`, relay/mockup.rs): each variant's page live in its frame as batch 5's
// browser pages are [D2066], the chat row with Open, and the tab's busy icon [D2055, D560].
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ConfirmDialog } from "../components/confirm-dialog";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { showToast } from "../components/toast";
import { X } from "../icons";
import { store } from "../onboarding/api";
import { useDaemon, useThread } from "../daemon";
import { followLayout } from "../browser/follow";
import { useAgentHoldsAny } from "../browser/overlay";
import { AgentCursor } from "../browser/tab-icon";
import { agentCapture } from "../browser/hands";
import { cx } from "../components/cx";
import { showPage } from "../browser/hole";
import { agentPage, type BrowserBounds, go, placePage, sizePage } from "../browser/layer";
import { setProbe } from "./probe";
import { closeBrowserPage, openPage, useBrowserPage, zoomPage } from "../browser/pages";
import { daemonRun, failure } from "../session/composer";
import { CHAT, closeTab, openTab, selectTab, type Tab } from "../shell/tab-store";
import type { Zoom } from "./frame";
import { type MockupActions, MockupView } from "./mockup";
import { busy, type Load, type Mockup, unseen, pickSettled, type Picking } from "../../../shared/mockup";
import { markSeen, useGone, useMockup } from "./store";

export { useMockup } from "./store";
import { NO_NOTES, type Notes } from "./notes";
import { MockupRow, MockupTabIcon } from "./row";
import type { Send } from "./bar";

/** Typing in the note for all variants saves once it pauses. */
const DRAFT_MS = 400;

/** A mockup's moment in the lead's chat, as Rust wrote it; Open brings its tab to the front. */
export function LiveMockupRow({ worker, text }: { worker: string | null; text: string }) {
  const owner = useThread()?.id ?? "";
  // Read and none: its worker was deleted, so there is nothing to open.
  const gone = useGone(worker ?? "");
  return <MockupRow text={text} onOpen={!worker || gone ? undefined : () => openTab(owner, "mockup", worker)} />;
}

/** The news session `owner` last saw in the mockup's tab. */
const seenIn = (mockup: Mockup | null, owner: string) => mockup?.sessions.find((s) => s.id === owner)?.seen ?? 0;

/** A mockup tab's icon: the spinner while busy, a red dot while a variant failed or its worker couldn't start, else a blue
 *  dot while a sub-tab has one, as its row's [D560, mockup-rebuild D7, D16 flow 12]. While its reviewer holds its Review
 *  page, the agent's cursor, as that page's own tab would show [D894]. */
export function LiveMockupTabIcon({ owner, worker }: { owner: string; worker: string }) {
  const mockup = useMockup(worker);
  const page = mockup?.review?.page?.id;
  const held = useAgentHoldsAny(page ? [page] : []);
  if (held) return <AgentCursor />;
  const failed = mockup?.status.kind === "failed" || Boolean(mockup && !mockup.pick && mockup.rounds.at(-1)?.variants.some((v) => v.state === "failed"));
  return <MockupTabIcon busy={busy(mockup)} failed={failed} unread={unseen(mockup, owner)} />;
}

/** The worker of the mockup whose End mockup asks now. */
const ending = store<string | null>(null);

/** End mockup, in its tab's menu: it asks first, as ✕ only hides the tab [mockup-rebuild D16 flow 28]. */
export function EndMockupItem({ tab }: { tab: Tab }) {
  return (
    <>
      <DropdownMenuItem onClick={() => ending.set(tab.target ?? null)}>
        <X />
        End mockup…
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** Saves the notes still unsaved as the mockup's draft, once. */
function saveDraft(worker: string, unsaved: { current: Notes | null }) {
  const notes = unsaved.current;
  // Kept till saved: one that fails saves again with the next change or as the tab closes.
  if (notes)
    void daemonRun(["mockup", worker, "draft", JSON.stringify(notes)]).then((reply) => {
      if (reply.ok === true && unsaved.current === notes) unsaved.current = null;
    });
}

const boundsOf = (element: HTMLElement): BrowserBounds => {
  const rect = element.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
};

/** The part of `a` inside `b`, or null when none is. */
function clip(a: BrowserBounds, b: BrowserBounds): BrowserBounds | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}

/** One frame's live page, opened while its tab is in front and placed over its box as a Browser tab's is. */
function LivePage({ owner, tab, url, zoom, fit, active, visible, onLoad }: { owner: string; tab: string; url: string; zoom: Zoom; fit: number; active: boolean; visible: boolean; onLoad: (load: Load | null, error?: string | null) => void }) {
  // Its own page each time it mounts: a frame coming in can't take the one going out's as already made.
  const [id] = useState(() => `${tab}-${crypto.randomUUID()}`);
  const box = useRef<HTMLDivElement>(null);
  const page = useBrowserPage(id);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active || page || failed || !box.current) return;
    openPage(owner, id, url, boundsOf(box.current), true).catch(() => setFailed(true));
  }, [owner, id, url, active, page, failed]);
  useEffect(() => () => closeBrowserPage(id), [id]);
  // Its worker rewrites its page at the same address (a fix, a round redrawn): never a cached copy [D57].
  // Hidden till that reload is done: a page loading paints white, a flash on the dark canvas. Later loads (Try's links,
  // a fix) show where they are.
  // did-finish-load, as the first load, cut short by the reload, says it stopped too.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => onLoad(failed || page?.failed ? "failed" : !loaded || page?.loading ? "loading" : null, page?.error), [failed, page?.failed, loaded, page?.loading, page?.error]);
  useEffect(() => {
    if (!page?.ready) return;
    const element = agentPage(id).element;
    const done = () => void agentCapture(id).then(() => setLoaded(true), () => setFailed(true));
    element?.addEventListener("did-finish-load", done, { once: true });
    go(id, "force-reload");
    return () => element?.removeEventListener("did-finish-load", done);
  }, [id, page?.ready]);
  useLayoutEffect(() => {
    if (!page?.ready || !active || (!visible && loaded)) return;
    zoomPage(id, fit * (zoom === "fit" ? 1 : zoom / 100));
  }, [id, zoom, fit, page?.ready, active, visible, loaded]);
  // Point reads the element under the pointer from it [4.21].
  useEffect(() => {
    if (!page?.ready || !active || !visible) return;
    setProbe(url, id);
    return () => setProbe(url, null);
  }, [id, url, page?.ready, active, visible]);
  useLayoutEffect(() => {
    const element = box.current;
    if (!page?.ready || !element || !active) return;
    let placed = "";
    const place = () => {
      const rect = boundsOf(element);
      const laid = rect.width > 0 && rect.height > 0 ? rect : null;
      // An unseen variant's page (Single's next ones) stays laid out at its size, drawn, so it shows at once.
      const bounds = loaded && visible && laid && !element.closest("[inert]") && element.checkVisibility({ visibilityProperty: true }) ? laid : null;
      // The page is placed whole on the canvas, and shows only where the stage does.
      const stage = element.closest("[data-slot=mockup-stage]");
      const shown = bounds && stage ? clip(bounds, boundsOf(stage as HTMLElement)) : bounds;
      const key = JSON.stringify([bounds, shown, laid]);
      if (key === placed) return;
      placed = key;
      placePage(id, bounds);
      if (!bounds && laid) sizePage(id, laid);
      showPage(id, shown);
    };
    const stop = followLayout(() => [element], place);
    return () => {
      stop();
      placePage(id, null);
      showPage(id, null);
    };
  }, [id, page?.ready, loaded, active, visible]);
  return <div ref={box} className="size-full" />;
}

/**
 * A one-file variant's page, `mockup://` (M5): a sandboxed frame in the tab's own page, never same-origin, so it has an
 * opaque origin and no network (main's CSP); it zooms and pans with the canvas. Nothing it posts is taken: its pins
 * are the tab's own, as a served page's are [mockup-rebuild D14]. Its forms run, so Try is a real page [flow 15]; main's
 * `form-action 'none'` keeps a form from sending itself anywhere.
 */
function OneFilePage({ url, label, fit, onLoad }: { url: string; label: string; fit: number; onLoad: (load: Load | null, error?: string | null) => void }) {
  const [loaded, setLoaded] = useState(false);
  // Main hears its errors and a page that's gone (404), which still fires load: failed stays failed; the first error goes on.
  const heard = useRef<{ failed: boolean; error: string | null }>({ failed: false, error: null });
  useEffect(() => {
    onLoad("loading");
    return window.brigadierShell.onMockupFrame((details) => {
      if (details.url !== url || heard.current.failed || (!details.failed && heard.current.error)) return;
      heard.current = { failed: details.failed, error: details.error };
      onLoad(details.failed ? "failed" : null, details.error);
    });
  }, []);
  return <iframe src={url} sandbox="allow-scripts allow-forms" title={label} data-fit={fit} className={cx("mockup-page relative border-0 bg-background", !loaded && "invisible")} onLoad={() => { setLoaded(true); if (!heard.current.failed) onLoad(null, heard.current.error); }} />;
}

/** A mockup's tab of `owner`'s tabs, on its worker's mockup. */
export function MockupTab({ owner, tab, active }: { owner: string; tab: Tab; active: boolean }) {
  const worker = tab.target ?? "";
  const mockup = useMockup(worker);
  // The model its worker draws with, its chip's words without the effort: "Opus 5.5".
  const model = useDaemon().rows?.find((row) => row.id === worker)?.worker?.model.split(" · ")[0] ?? null;
  const [picking, setPicking] = useState<Picking | null>(null);
  useEffect(() => { if (pickSettled(mockup, picking)) setPicking(null); }, [mockup?.pick, mockup?.rounds.length, picking]);
  // The notes as Rust keeps them till changed here; each change goes back, so they survive closing the tab [D2055].
  const [changed, setChanged] = useState<Notes | null>(null);
  const notes = changed ?? mockup?.draft ?? NO_NOTES;
  const [send, setSend] = useState<Send>("idle");
  const unsaved = useRef<Notes | null>(null);
  // A send's id, the same on its retries till one goes through.
  const sendCid = useRef<string | null>(null);
  useEffect(() => {
    if (!changed) return;
    unsaved.current = changed;
    const timer = window.setTimeout(() => saveDraft(worker, unsaved), DRAFT_MS);
    return () => window.clearTimeout(timer);
  }, [worker, changed]);
  // A change still waiting to save when the tab closes saves then.
  useEffect(() => () => saveDraft(worker, unsaved), [worker]);
  // The tab in front sees its news: the icon's dot and the session row's go till the next, here at once.
  const unseen = Boolean(mockup && mockup.news > seenIn(mockup, owner));
  useEffect(() => {
    if (!active || !unseen || !mockup) return;
    markSeen(owner, worker, mockup.news);
    void daemonRun(["mockup", worker, "seen", owner, String(mockup.news)]);
  }, [active, unseen, owner, worker, mockup]);
  const [loads, setLoads] = useState<Record<string, Load>>({});
  // A frame's page by letter and address, so a new address loads anew; Retry bumps its try.
  // The pick's page loads anew as a build, fix or review turn ends: its worker changed it at the same address [D57].
  const built = mockup?.pick && mockup.status.kind !== "building" && mockup.status.kind !== "reviewing" ? "built" : "";
  const [tries, setTries] = useState<Record<string, number>>({});
  const loaded = (key: string) => (load: Load | null) =>
    setLoads((now) => {
      const { [key]: _, ...rest } = now;
      return load ? { ...rest, [key]: load } : rest;
    });
  // A variant's frame loaded or failed, into its record's `live`, apart from its check [flow 18].
  const frameState = (key: string, n: number, load: Load | null, error?: string | null) => {
    if (load === "loading" || !mockup) return;
    if (n) void daemonRun(["mockup", worker, "frame", String(n), key, load ?? "loaded", load ? "It didn’t load in its frame." : (error ?? "")]);
  };
  const actions: MockupActions = {
    // One message to the worker, steered into its turn [D300]; a failure keeps the notes for Retry.
    send: (shown, to) => {
      setSend("sending");
      // Ask for a missing variant goes alone: the unsent notes stay the user's.
      const sent = to?.draw ? NO_NOTES : notes;
      // The notes go with the send, not as a draft a closing tab would write back; a failed one keeps them.
      if (!to?.draw) unsaved.current = null;
      sendCid.current ??= crypto.randomUUID();
      void daemonRun(["mockup", worker, "send", JSON.stringify({ ...sent, round: shown, cid: sendCid.current, ...to })]).then((reply) => {
        if (reply.ok !== true) {
          if (!to?.draw) unsaved.current ??= sent;
          // A refused send never went: its retry is a new one.
          if (reply.error === "refused") sendCid.current = null;
          setSend("failed");
          showToast(failure(reply), { tone: "error" });
          return;
        }
        sendCid.current = null;
        if (!to?.draw) setChanged(NO_NOTES);
        setSend("idle");
      });
    },
    // The pick goes to the worker to wire in, the unsent notes with it [D2068]; to the lead if the worker was stopped.
    use: (letter, shown) => {
      setPicking({ letter, round: shown });
      const sent = notes;
      unsaved.current = null;
      void daemonRun(["mockup", worker, "use", letter, JSON.stringify({ ...sent, round: shown })]).then((reply) => {
        if (reply.ok !== true) {
          setPicking(null);
          unsaved.current ??= sent;
          return showToast(failure(reply), { tone: "error" });
        }
        setChanged(NO_NOTES);
        if (reply.message) showToast(String(reply.message));
      });
    },
    retry: (key, round) => {
      loaded(key)(null);
      setTries((now) => ({ ...now, [key]: (now[key] ?? 0) + 1 }));
      if (round) void daemonRun(["mockup", worker, "recheck", String(round), key]);
    },
    again: (letter, round) =>
      void daemonRun(["mockup", worker, "again", String(round), letter]).then((reply) => {
        if (reply.ok !== true) showToast(failure(reply), { tone: "error" });
      }),
    // Dismissed at once in the tab; one Rust refused comes back.
    dismiss: (letter, round) =>
      daemonRun(["mockup", worker, "dismiss", String(round), letter]).then((reply) => {
        if (reply.ok !== true) showToast(failure(reply), { tone: "error" });
        return reply.ok === true;
      }),
    saw: (letter, round) => void daemonRun(["mockup", worker, "saw", owner, String(round), letter]),
    // Asked already, by the last variant's ✕: it ends now, never asked twice.
    end: () => end(),
    askAgain: () => selectTab(owner, CHAT),
  };
  // Ended: its tab closes at once, its worker stops; Open on its row brings its pictures back.
  const end = () => {
    ending.set(null);
    closeTab(owner, tab.id);
    void daemonRun(["mockup", worker, "end"]).then((reply) => reply.ok !== true && showToast(failure(reply), { tone: "error" }));
  };
  return (
    <>
      <ConfirmDialog open={ending.use() === worker} onOpenChange={(open) => !open && ending.set(null)} title="End this mockup?" description="Its worker stops drawing and the tab closes." confirm="End mockup" destructive onConfirm={end} />
      <MockupView
      owner={owner}
      model={model}
      mockup={mockup && picking && !mockup.pick ? { ...mockup, status: { kind: "building", pick: picking.letter } } : mockup}
      notes={notes}
      onNotes={setChanged}
      send={send}
      active={active}
      loads={loads}
      actions={actions}
      page={(key, url, zoom, n = 0, visible = true, fit = 1) => url.startsWith("mockup:") ? (
        <OneFilePage key={`${key}-${url}-${tries[key] ?? 0}-${built}`} url={url} label={`Variant ${key}`} fit={fit} onLoad={(load, error) => (loaded(key)(load), frameState(key, n, load, error))} />
      ) : (
        <LivePage key={`${key}-${url}-${tries[key] ?? 0}-${built}`} owner={owner} tab={tab.id} url={url} zoom={zoom} fit={fit} active={active} visible={visible} onLoad={(load, error) => (loaded(key)(load), frameState(key, n, load, error))} />
      )}
      />
    </>
  );
}
