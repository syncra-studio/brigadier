// A mockup's tab, a canvas [mockup-rebuild D78, D82, D83; new flow, the picked mockup's A, "Open it large"]: top left the
// steps (Directions › Flow › Build, or Variants › Build) and what the one it is in does; top right Review once a review
// starts [D79], the zoom, and a flow's Use; the canvas pans and zooms freely; bottom centre the floating bar, the model
// that draws and what it is doing, Annotate · Try. The Gallery holds every round, a row each [D80], each card's buttons
// under it; a click opens one large (Single) with its round's thumbnails, ← All back.
import { type PointerEvent as ReactPointerEvent, useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ArrowLeft, ArrowRotateCw, Check, CheckCircle, ChevronRight } from "../icons";
import { matches } from "../shortcuts";
import { FIT, fitCanvas, type PageOf, VariantColumn, type Zoom, zoomed, type Camera } from "./frame";
import { busy, drawingNow, drawn, listed, type Load, type Mockup, ready as allIn, reviewRuns, reviewWords, shown as stays, stateWord, statusOf, STEPS, stepOf, stopped, type Variant } from "../../../shared/mockup";
import { type CardRules, Gallery, Thumbs, ZoomMenu } from "./gallery";
import { ReviewTabIcon, ReviewView } from "./review";
import { showReview, useShowReview } from "./store";
import { type MockupNote, noteCount, NO_NOTES, type Notes } from "./notes";
import { Bar, type Mode, type Send } from "./bar";

type View = { kind: "gallery" } | { kind: "one"; round: number; letter: string } | { kind: "review" };

/** Send and Use take a round, 1-based: the notes are on it, and the pick is its variant. */
/** What a direction's buttons ask [new flow]: a new style or new colours for it; for the round, a surprise or none of these.
 *  Go with this is Use on a direction: Rust draws its whole flow next. */
export type How = "style" | "colours" | "surprise" | "none";

export type MockupActions = {
  /** The notes, sent; with `from`, as new directions from that variant. */
  send: (round: number, to?: { from?: string; /** A variant the round lacks, asked for. */ draw?: string; how?: How; /** None of these: what's missing. */ all?: string }) => void;
  use: (letter: string, round: number) => void;
  /** Loads a frame's page again: a variant's letter, or "Real"; with its round, Brigadier checks it again too. */
  retry: (key: string, round?: number) => void;
  /** A variant that failed Brigadier's check for good, asked of its worker again. */
  again: (letter: string, round: number) => void;
  /** A variant's ✕, confirmed: dismissed, or its drawing stopped; false once Rust refused it. */
  dismiss: (letter: string, round: number) => Promise<boolean>;
  /** It showed, ready, in the tab in front: its dot goes. */
  saw: (letter: string, round: number) => void;
  /** End mockup, confirmed already: it ends now. */
  end: () => void;
  askAgain: () => void;
};

export function MockupView({
  owner,
  mockup,
  notes,
  onNotes,
  send,
  active,
  page,
  actions,
  loads = {},
  model = null,
}: {
  /** The model its worker draws with, as its chip names it. */
  model?: string | null;
  /** The session whose tab this is: a variant's dot is its own. */
  owner: string;
  mockup: Mockup | null;
  notes: Notes;
  onNotes: (notes: Notes) => void;
  send: Send;
  /** The tab is in front: only then do its keys work. */
  active: boolean;
  page: PageOf;
  actions: MockupActions;
  loads?: Record<string, Load>;
}) {
  // A variant's ✕ takes it off the canvas at once, before Rust's record says so; kept by round and letter.
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  const rounds = (mockup?.rounds ?? []).map((r, i) => ({ ...r, variants: r.variants.map((v) => (dismissed.has(`${i}:${v.letter}`) ? { ...v, dismissed: true, closed: true } : v)) }));
  const newest = Math.max(0, rounds.length - 1);
  // The newest round with a variant in; one drawing with none in yet leaves the round before it.
  const lastDrawn = Math.max(0, rounds.findLastIndex((r) => r.variants.some(drawn)));
  const picked = mockup?.pick ?? null;
  const unsent = noteCount(notes);
  // Notes wait on one round, as the record keeps them: the pick's after a pick, the one they're on while unsent, else the
  // newest drawn [mockup-rebuild D16 flow 23, D57].
  const noteRound = picked ? picked.round - 1 : notes.pins.length && notes.round ? Math.min(notes.round - 1, newest) : lastDrawn;
  // A round drawn comes into view by itself, unless notes wait on an older one: then the canvas stays and "Round N ready ·
  // Show" brings it into view.
  const [hold, setHold] = useState<number | null>(null);
  const [seenDrawn, setSeenDrawn] = useState(-1);
  const [camera, setCamera] = useState<Camera>(FIT);
  const [fitting, setFitting] = useState(true);
  if (mockup && seenDrawn !== lastDrawn) {
    setSeenDrawn(lastDrawn);
    const from = seenDrawn >= 0 ? seenDrawn : (notes.round ?? lastDrawn + 1) - 1;
    if (hold === null && unsent > 0 && !picked && lastDrawn > from) setHold(from);
    else if (seenDrawn >= 0 && lastDrawn > seenDrawn) setCamera(FIT);
  }
  if (hold !== null && (!unsent || picked)) setHold(null);
  const [chosen, setChosen] = useState<View | null>(null);
  const [lastOpen, setLastOpen] = useState<Extract<View, { kind: "one" }> | null>(null);
  // One variant opens in Single, several in the Gallery [mockup-rebuild D78]. Single keeps the last round that came out
  // (drawn or failed) while the next draws, or the round notes are held on [M7d].
  const settled = hold ?? Math.max(0, rounds.findLastIndex((r) => r.variants.some((v) => drawn(v) || v.state === "failed")));
  const asked: View = chosen ?? (mockup?.count === 1 ? { kind: "one", round: settled, letter: rounds[settled]?.variants.find(stays)?.letter ?? "A" } : { kind: "gallery" });
  const lost = (asked.kind === "review" && !mockup?.review) || (asked.kind === "one" && !rounds[asked.round]?.variants.some((v) => v.letter === asked.letter && stays(v)));
  const view: View = lost ? { kind: "gallery" } : asked;
  const [mode, setMode] = useState<Mode>(null);
  const show = (next: View) => {
    setChosen(next);
    if (next.kind === "one") setLastOpen(next);
    else if (view.kind === "one") setLastOpen(view);
    setCamera(FIT);
    setFitting(true);
    // Only the open variant is live: Try is Single's.
    if (next.kind !== "one" && mode === "try") setMode(null);
  };
  // Its reviewer showed or asked on its page: Review comes to the front.
  const wantsReview = useShowReview(mockup?.worker ?? "") && Boolean(mockup?.review);
  useEffect(() => {
    if (!wantsReview) return;
    showReview(null);
    setChosen({ kind: "review" });
  }, [wantsReview]);
  const zoom: Zoom = fitting ? "fit" : Math.round(camera.s * 100);
  // Space held: a drag anywhere pans, over the pages and pins too.
  const [space, setSpace] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const [confirm, setConfirm] = useState<{ letter: string; round: number } | null>(null);
  const [closing, setClosing] = useState<{ round: number; v: Variant } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const refit = useEffectEvent((entries: ResizeObserverEntry[]) => {
    if (stage && (!unsent || entries.some((entry) => entry.target === stage))) setCamera(fitCanvas(stage));
  });
  useLayoutEffect(() => {
    if (!stage || !fitting) return;
    const observer = new ResizeObserver(refit);
    observer.observe(stage);
    const content = stage.querySelector("[data-slot=mockup-gallery]");
    if (content) observer.observe(content);
    setCamera(fitCanvas(stage));
    return () => observer.disconnect();
  }, [stage, fitting]);
  useEffect(() => {
    const fit = () => setFitting(true);
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  const isStopped = stopped(mockup);
  const ended = mockup?.status.kind === "ended";
  const building = mockup?.status.kind === "building";
  // Before a pick, its worker draws for the tab; ended, nothing is asked of it [w36: an ended mockup offered Use and ✕].
  const working = Boolean(mockup && !mockup.real && !picked && !ended);
  const canNote = Boolean(mockup) && !isStopped && !ended && send !== "sending";
  const changePins = (change: (pins: MockupNote[]) => MockupNote[]) => onNotes({ ...notes, pins: change(notes.pins), round: noteRound + 1 });
  const rules: CardRules = {
    // After a pick every other card, in every round, reads Dismissed [mockup-rebuild D47].
    picked: (r) => (picked ? { letter: r === picked.round - 1 ? picked.letter : "", built: Boolean(picked.built) || mockup?.status.kind === "built" } : null),
    stopped: isStopped,
    takes: (r, v) => canNote && r === noteRound && drawn(v) && !v.dismissed && (!picked || v.letter === picked.letter),
    closable: (r, v) => working && r === newest && !v.dismissed,
    pins: (r) => (r === noteRound ? notes.pins : (rounds[r]?.sent ?? [])),
    onNotes: changePins,
    asks: (r) => working && !isStopped && r === newest,
    onAgain: (r, letter) => actions.again(letter, r + 1),
    onAsk: mockup && !drawingNow(mockup, mockup.rounds[newest]) && send !== "sending" ? (r, letter) => actions.send(r + 1, { draw: letter }) : undefined,
    fixing: (r) => Boolean(mockup && drawingNow(mockup, mockup.rounds[r])),
    onClose: (r, v) => setClosing({ round: r, v }),
    actions: (r, v) => {
      const buttons = act(r, v);
      return buttons && <div className="flex flex-wrap items-center gap-1.5">{buttons}</div>;
    },
    went: (r) => (rounds[r + 1]?.step === "flow" && rounds[r + 1]?.from?.round === r + 1 ? (rounds[r + 1]?.from?.letter ?? null) : null),
  };
  // A direction's buttons, under its card and under it open large; Use and More like for the app's own look. Only the
  // newest round's, drawn and not dismissed, before a pick; a flow has none: its Use is in the header.
  const act = (r: number, v: Variant) => {
    if (!working || building || isStopped || r !== newest || !drawn(v) || v.dismissed || rounds[r]?.step === "flow") return null;
    const sending = send === "sending";
    const ask = (how?: How) => {
      actions.send(r + 1, { from: v.letter, how });
      // Back to the Gallery, its newest row in view, to watch the new round drawn [mockup-rebuild D97].
      show({ kind: "gallery" });
    };
    const more = (
      <Button size="xs" variant="soft" disabled={sending || !(mockup && allIn(mockup))} onClick={() => ask()}>
        <ArrowRotateCw />
        More like this
      </Button>
    );
    if (rounds[r]?.step !== "direction") {
      return (
        <>
          <Button size="xs" onClick={() => setConfirm({ letter: v.letter, round: r })}>
            <Check />
            Use {v.letter}
          </Button>
          {more}
        </>
      );
    }
    return (
      <>
        <Button
          size="xs"
          disabled={sending}
          onClick={() => {
            actions.use(v.letter, r + 1);
            show({ kind: "gallery" });
          }}
        >
          Go with this
        </Button>
        {more}
        <Button size="xs" variant="soft" disabled={sending} onClick={() => ask("style")}>
          New style
        </Button>
        <Button size="xs" variant="soft" disabled={sending} onClick={() => ask("colours")}>
          New colours
        </Button>
      </>
    );
  };

  // Single's frames stay mounted behind the Gallery, at the size they open to [mockup-rebuild D100].
  const single = (): Extract<View, { kind: "one" }> => {
    const r = picked ? picked.round - 1 : lastDrawn;
    return { kind: "one", round: r, letter: picked?.letter ?? rounds[r]?.variants.find((v) => drawn(v) && !v.dismissed && stays(v))?.letter ?? rounds[r]?.variants.find(stays)?.letter ?? "A" };
  };
  const individual = view.kind === "one" ? view : lastOpen && rounds[lastOpen.round]?.variants.some((v) => v.letter === lastOpen.letter && stays(v)) ? lastOpen : single();
  const openRound = individual.round;
  const open = rounds[openRound]?.variants.find((v) => v.letter === individual.letter && stays(v));

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea, [contenteditable]");
    // A control the keyboard is on keeps Space for itself: Use, the switch.
    const control = event.target instanceof HTMLElement && event.target.tabIndex >= 0 && event.target.matches(":focus-visible");
    if (matches(event, "mockup-send")) {
      event.preventDefault();
      if (canNote && unsent) actions.send(noteRound + 1);
    } else if (event.key === " " && !typing && !control) {
      event.preventDefault();
      setSpace(true);
    } else if (event.key === "Escape" && !typing) setMode(null);
  });
  useEffect(() => {
    if (!active) return;
    const up = (event: KeyboardEvent) => event.key === " " && setSpace(false);
    const blur = () => setSpace(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [active]);
  // A ready variant of the newest round shown in the tab in front is seen in this session [flow 11]: the open one in
  // Single, every one in the Gallery.
  const unseenNow = (view.kind === "gallery" ? (rounds[newest]?.variants ?? []) : view.kind === "one" && openRound === newest && open ? [open] : [])
    .filter((v) => v.state === "ready" && !v.seen?.includes(owner))
    .map((v) => v.letter)
    .join("");
  useEffect(() => {
    if (active && !picked) for (const letter of unseenNow) actions.saw(letter, newest + 1);
  }, [active, unseenNow, newest]);
  // Pinch or ⌘-scroll zooms the canvas about the pointer; a plain scroll pans it. Over a page in Try, the page scrolls.
  // On the window: the pins over a live page are drawn outside the stage (frame.tsx's OverPage).
  useEffect(() => {
    if (!stage || !active) return;
    const onWheel = (event: WheelEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || !(stage.contains(target) || target.closest("[data-slot=mockup-over-page]"))) return;
      event.preventDefault();
      setFitting(false);
      const rect = stage.getBoundingClientRect();
      const at = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      setCamera((now) =>
        event.ctrlKey || event.metaKey ? zoomed(now, now.s * Math.exp(-event.deltaY * 0.01), at) : { ...now, x: now.x - event.deltaX, y: now.y - event.deltaY },
      );
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, [stage, active]);
  // A drag on the canvas pans it, on a picture or an inert page too; with Space held or the middle button, a drag anywhere
  // does, but on a page in Try: that page has the pointer and the wheel, which the app never sees.
  const startPan = (event: ReactPointerEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const onCanvas = Boolean(target?.closest("[data-pan]")) || !target?.closest("button, a, input, textarea, form, [data-slot=mockup-frame], [data-slot=mockup-over-page], [data-slot=mockup-pins]");
    if (!(space || event.button === 1 || (event.button === 0 && onCanvas))) return;
    // Captured first, so a pin isn't dropped where the drag starts.
    event.preventDefault();
    event.stopPropagation();
    let last = { x: event.clientX, y: event.clientY };
    let moved = false;
    setGrabbing(true);
    const move = (next: PointerEvent) => {
      setFitting(false);
      moved = true;
      const by = { x: next.clientX - last.x, y: next.clientY - last.y };
      last = { x: next.clientX, y: next.clientY };
      setCamera((now) => ({ ...now, x: now.x + by.x, y: now.y + by.y }));
    };
    const end = () => {
      setGrabbing(false);
      // A pan that ends on a picture doesn't open it: the click its release makes goes nowhere.
      if (moved) {
        const eat = (click: MouseEvent) => click.stopPropagation();
        window.addEventListener("click", eat, { capture: true, once: true });
        window.setTimeout(() => window.removeEventListener("click", eat, { capture: true }));
      }
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
  };
  // The menu's steps zoom about the stage's middle; Zoom to fit puts the canvas back.
  const zoomTo = (next: Zoom) => {
    setFitting(next === "fit");
    if (next === "fit" || !stage) return setCamera(stage ? fitCanvas(stage) : FIT);
    setCamera((now) => zoomed(now, next / 100, { x: stage.clientWidth / 2, y: stage.clientHeight / 2 }));
  };

  if (!mockup) {
    return <EmptyState variant="centered" as="div" title="No mockup here." detail="Its worker was deleted, or hasn't started drawing." className="flex-1 bg-mockup-stage p-6" />;
  }
  if (mockup.older) return <EmptyState variant="centered" as="div" title="This mockup is from an older build." detail="Ask Brigadier for a new one." className="flex-1 bg-mockup-stage p-6" />;
  if (isStopped && !rounds.some((r) => r.variants.some(drawn))) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-3 bg-mockup-stage p-6 text-sm text-quiet-foreground">
        The mockup worker stopped before drawing anything.
        <Button variant="outline" size="sm" onClick={actions.askAgain}>
          Ask again
        </Button>
      </div>
    );
  }
  // Once B is built, Try is the real screen; Annotate stays on B's page [mockup-rebuild D63]. A dismissed or ended one has
  // no page left: its picture shows.
  const real = mode === "try" && open && picked && openRound === picked.round - 1 && open.letter === picked.letter && !building ? mockup.real : null;
  const shown = open && (open.dismissed || ended ? { ...open, url: null } : real ? { ...open, url: real } : open);
  const takesOpen = Boolean(open && rules.takes(openRound, open));
  const reviewing = mockup.status.kind === "reviewing" && reviewRuns(mockup.review);
  const running = building || reviewing;
  // The steps, and the one it is in [new flow]: Build once picked, done once built.
  const steps = STEPS[mockup.kind ?? "app"];
  const stepAt = Math.max(0, steps.findIndex((s) => s.step === stepOf(mockup)));
  const done = mockup.status.kind === "built";
  // A flow being drawn, before a pick: the direction it went with, and its first screen, which Use picks with the rest.
  const wentWith = (r: number) => {
    const from = rounds[r]?.step === "flow" ? rounds[r]?.from : null;
    return from ? { letter: from.letter, name: rounds[from.round - 1]?.variants.find((v) => v.letter === from.letter)?.name ?? "" } : null;
  };
  const flowing = !picked && rounds[newest]?.step === "flow" ? wentWith(newest) : null;
  const firstScreen = rounds[newest]?.variants.find((v) => drawn(v) && !v.dismissed);
  // What it is doing, as its worker said for this round while it draws; else where it stands.
  const status = mockup.status.kind === "drawing" && mockup.doing?.round === rounds.length ? mockup.doing.text : statusOf(mockup);
  // Open large: its name and line, or a flow's screen, its place in the flow; its state, and the real screen in Try.
  const flowOpen = rounds[openRound]?.step === "flow";
  const dir = wentWith(openRound);
  const title = open ? (flowOpen && dir ? `${dir.letter} · ${dir.name || open.name}, every screen` : `${open.letter}${open.name ? ` · ${open.name}` : ""}`) : "";
  const line = open ? (open.why ?? "") : "";
  const where = open ? [stateWord(open, rules.picked(openRound), isStopped), real && `the real screen, ${URL.parse(real)?.host ?? real}`].filter(Boolean).join(" · ") : "";
  const confirmFlow = confirm ? wentWith(confirm.round) : null;
  const lastOne = closing ? rounds[closing.round]!.variants.filter((v) => !v.dismissed).length === 1 : false;
  const closed = closing?.v;
  const others = confirm && !confirmFlow ? (rounds[confirm.round]?.variants ?? []).filter((v) => v.letter !== confirm.letter && drawn(v) && !v.dismissed).map((v) => v.letter) : [];
  return (
    <section data-slot="mockup" aria-label={`Mockup: ${mockup.title}`} className="flex min-h-0 flex-1 flex-col bg-mockup-stage">
      <div className="flex h-12 shrink-0 items-center gap-2 px-3">
        <ol aria-label="Steps" className="flex shrink-0 items-center gap-1 rounded-capsule bg-popover p-0.5 text-xs shadow-mockup-control">
          {steps.map((s, i) => (
            <li key={s.step} title={s.line} aria-current={i === stepAt ? "step" : undefined} className="flex items-center gap-1">
              {i > 0 && <ChevronRight className="size-icon-xs text-faint-foreground" />}
              <span className={cx("flex items-center gap-1.5 rounded-capsule px-2 py-0.5", i === stepAt ? "bg-fill text-foreground" : "text-faint-foreground")}>
                {i < stepAt || done ? <Check className="size-icon-xs" /> : <span className="tabular-nums">{i + 1}</span>}
                {s.name}
              </span>
            </li>
          ))}
        </ol>
        <span className="min-w-0 truncate text-xs text-muted-foreground">{view.kind === "review" && mockup.review ? `${mockup.title} · ${reviewWords(mockup.review)}` : steps[stepAt]!.line}</span>
        <span className="flex-1" />
        {done && (
          <span className="flex shrink-0 items-center gap-1 text-xs text-success">
            <CheckCircle className="size-icon-sm" />
            Built into the app
          </span>
        )}
        {isStopped && (
          <Button variant="outline" size="xs" onClick={actions.askAgain}>
            Ask again
          </Button>
        )}
        {mockup.review && (
          <Button variant={view.kind === "review" ? "soft" : "ghost"} size="xs" aria-pressed={view.kind === "review"} onClick={() => show(view.kind === "review" ? { kind: "gallery" } : { kind: "review" })}>
            <ReviewTabIcon review={mockup.review} />
            Review
            {reviewing && <span className="rounded-capsule bg-success-wash px-1.5 text-2xs text-success">Live</span>}
          </Button>
        )}
        {view.kind !== "review" && <ZoomMenu zoom={zoom} onChange={zoomTo} />}
        {flowing && working && (
          <Button size="xs" disabled={!allIn(mockup) || !firstScreen || send === "sending"} onClick={() => firstScreen && setConfirm({ letter: firstScreen.letter, round: newest })}>
            <Check />
            Use {flowing.letter}
          </Button>
        )}
      </div>
      {view.kind === "review" && mockup.review && <ReviewView owner={owner} lead={mockup.lead === owner} worker={mockup.worker ?? ""} review={mockup.review} active={active} />}
      {/* Both views keep their pictures and frames; switching only changes which is visible [mockup-rebuild D100]. */}
      <div className={cx("relative min-h-0 flex-1", view.kind === "review" && "hidden")}>
        <div className={cx("absolute inset-0 flex", view.kind !== "gallery" && "invisible")} inert={view.kind !== "gallery"} aria-hidden={view.kind !== "gallery"}>
          <div ref={view.kind === "gallery" ? setStage : undefined} data-slot="mockup-stage" className={cx("relative min-h-0 flex-1 overflow-hidden", grabbing ? "cursor-grabbing" : space && "cursor-grab")} onPointerDownCapture={startPan}>
            <div data-slot="mockup-canvas" className="mockup-canvas flex size-full flex-col-reverse" data-pan-x={view.kind === "gallery" ? camera.x : 0} data-pan-y={view.kind === "gallery" ? camera.y : 0} data-scale={view.kind === "gallery" ? camera.s : 1}>
              <Gallery rounds={rounds} rules={rules} annotate={mode === "annotate"} onOpen={(round, letter) => show({ kind: "one", round, letter })} />
            </div>
          </div>
        </div>
        <div className={cx("absolute inset-0 flex", view.kind !== "one" && "invisible")} inert={view.kind !== "one"} aria-hidden={view.kind !== "one"}>
          <Thumbs round={openRound} variants={rounds[openRound]?.variants ?? []} open={individual.letter} rules={rules} onOpen={(letter) => show({ kind: "one", round: openRound, letter })} />
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex items-center gap-2 px-6">
              <Button size="xs" variant="ghost" onClick={() => show({ kind: "gallery" })}>
                <ArrowLeft />
                All
              </Button>
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{title}</span>
                <span className="truncate text-xs text-muted-foreground">{line}</span>
              </span>
              <span className="ms-auto shrink-0 text-xs text-muted-foreground">{where}</span>
            </div>
            <div ref={view.kind === "one" ? setStage : undefined} data-slot="mockup-stage" className={cx("relative min-h-0 flex-1 overflow-hidden", grabbing ? "cursor-grabbing" : space && "cursor-grab")} onPointerDownCapture={startPan}>
              <div data-slot="mockup-canvas" className="mockup-canvas flex size-full px-12 py-3" data-pan-x={view.kind === "one" ? camera.x : 0} data-pan-y={view.kind === "one" ? camera.y : 0} data-scale={view.kind === "one" ? camera.s : 1}>
                {shown && (
                    <div className="relative min-w-0 flex-1">
                      {(rounds[openRound]?.variants ?? []).map((v) => {
                        const one = v.letter === shown.letter ? shown : !ended && !v.dismissed && v.url && drawn(v) ? v : null;
                        if (!one || !stays(one)) return null;
                        const isOpen = one === shown;
                        return (
                          <div key={`${openRound}:${one.letter}:${one.url ?? one.shot ?? ""}`} className={cx("absolute inset-0 flex", !isOpen && "invisible")}>
                            <VariantColumn
                              // A new page or round starts the frame afresh, its screenshot fallback off.
                              variant={one}
                              label={one.name ? `${one.letter} · ${one.name}` : one.letter}
                              drawing={one.state === "drawing"}
                              stopped={isStopped}
                              fixing={drawingNow(mockup, mockup.rounds[openRound])}
                              load={loads[one.letter]}
                              zoom={view.kind === "one" ? zoom : "fit"}
                              page={(key, url, zoom, _round, _visible, fit) => page(key, url, zoom, isOpen && real ? 0 : openRound + 1, view.kind === "one" && isOpen, fit)}
                              notes={rules.pins(openRound)}
                              pointing={isOpen && mode === "annotate" && takesOpen}
                              cover={mode !== "try"}
                              visible={view.kind === "one" && isOpen}
                              onNotes={isOpen && takesOpen ? changePins : undefined}
                              onAsk={rules.asks(openRound) && rules.onAsk ? () => rules.onAsk?.(openRound, one.letter) : undefined}
                              onAgain={rules.asks(openRound) ? () => actions.again(one.letter, openRound + 1) : undefined}
                              onRetry={() => actions.retry(one.letter, openRound + 1)}
                            />
                          </div>
                        );
                      })}
                    </div>
                )}
              </div>
            </div>
            <div className="flex min-h-8 flex-wrap items-center gap-1.5 px-12 pb-1">
              {open && act(openRound, open)}
            </div>
          </div>
        </div>
      </div>
      {/* Review is the reviewer's real screen: notes are B's [mockup-rebuild D49]. */}
      {view.kind !== "review" && (
        <Bar
          model={model}
          status={status}
          busy={busy(mockup)}
          sendLabel={flowing ? "Send: redraw" : "Send: new round"}
          // None of them yet: ask for others, on a round of directions all in [new flow].
          asks={
            view.kind === "gallery" && working && !isStopped && rounds[newest]?.step === "direction" && allIn(mockup)
              ? { surprise: () => actions.send(newest + 1, { how: "surprise" }), none: (all) => actions.send(newest + 1, { how: "none", all }) }
              : null
          }
          mode={mode}
          // A picture with no page behind it (dismissed, or ended) takes no pin and has nothing to try: no modes.
          modes={view.kind === "one" && !shown?.url ? [] : [...(canNote ? (["annotate"] as const) : []), ...(view.kind === "one" ? (["try"] as const) : [])]}
          onMode={setMode}
          notes={notes}
          onNotes={onNotes}
          send={send}
          canSend={!isStopped && !ended}
          onSend={() => actions.send(noteRound + 1)}
          onDiscard={() => setDiscarding(true)}
          ready={hold !== null && lastDrawn > hold ? lastDrawn + 1 : null}
          onShow={() => {
            setHold(null);
            // Single on the held round moves to the drawn one, its letter if it has it.
            if (view.kind === "one") show({ kind: "one", round: lastDrawn, letter: rounds[lastDrawn]?.variants.some((v) => v.letter === view.letter && drawn(v) && stays(v)) ? view.letter : (rounds[lastDrawn]?.variants.find((v) => drawn(v) && stays(v))?.letter ?? rounds[lastDrawn]?.variants.find(stays)?.letter ?? view.letter) });
            else zoomTo("fit");
          }}
        />
      )}
      <ConfirmDialog
        open={Boolean(confirm)}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={confirm ? `Build ${confirmFlow?.letter ?? confirm.letter} into the app?` : null}
        // "Build B into the app? A and C are dismissed." [flow 30]
        description={[
          confirmFlow ? "Every screen of its flow is built." : "",
          others.length ? `${listed(others)} ${others.length === 1 ? "is" : "are"} dismissed.` : "",
          isStopped ? "Your session builds it, as its worker was stopped." : "",
          unsent ? `${unsent === 1 ? "1 unsent note goes" : `${unsent} unsent notes go`} with it.` : "",
        ].filter(Boolean).join(" ") || null}
        confirm={confirm ? `Build ${confirmFlow?.letter ?? confirm.letter}` : ""}
        onConfirm={() => {
          if (!confirm) return;
          actions.use(confirm.letter, confirm.round + 1);
          show({ kind: "one", round: confirm.round, letter: confirm.letter });
          setConfirm(null);
        }}
      />
      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        title={unsent === 1 ? "Discard this note?" : `Discard ${unsent} notes?`}
        description="They go without being sent."
        confirm="Discard"
        destructive
        onConfirm={() => {
          setDiscarding(false);
          onNotes({ ...NO_NOTES, round: noteRound + 1 });
        }}
      />
      <ConfirmDialog
        open={Boolean(closed)}
        onOpenChange={(open) => !open && setClosing(null)}
        title={!closed ? null : lastOne ? "End the mockup?" : drawn(closed) || closed.state === "failed" ? `Dismiss ${closed.letter}?` : `Stop drawing ${closed.letter}?`}
        description={!closed ? null : lastOne ? `${closed.letter} is its last variant. Its worker stops drawing and the tab closes.` : drawn(closed) || closed.state === "failed" ? "Its page and code are removed." : "Its worker stops drawing it, and what it made of it is removed."}
        confirm={lastOne ? "End mockup" : closed && (drawn(closed) || closed.state === "failed") ? "Dismiss" : "Stop drawing"}
        destructive
        onConfirm={() => {
          if (!closing) return;
          setClosing(null);
          if (lastOne) return actions.end();
          const { round, v } = closing;
          const key = `${round}:${v.letter}`;
          setDismissed((now) => new Set(now).add(key));
          // Single on the one closed moves to the round's next one left.
          const next = rounds[round]?.variants.find((each) => each.letter !== v.letter && stays(each));
          if (view.kind === "one" && view.round === round && view.letter === v.letter && next) show({ kind: "one", round, letter: next.letter });
          void actions.dismiss(v.letter, round + 1).then((ok) => ok || setDismissed((now) => new Set([...now].filter((each) => each !== key))));
        }}
      />
    </section>
  );
}
