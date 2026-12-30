import { type FocusEvent, useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Check, ChevronDown, DownloadSimple, Spinner, X } from "../icons";
import { BrigadierMark } from "../onboarding/mark";
import { MB } from "../settings/general";
import type { UpdateItem, Updates } from "./updates";

/*
 * The one update pill, over the sidebar's foot row while something has an update: it lands, says one thing with one
 * button, then draws in to its marks till it's pointed at or has something new to say. A click stands it up into a card
 * with a row per update. It never opens itself, and Brigadier restarts only from its Restart.
 */

type Step = "waiting" | "loading" | "updating" | "checking" | "ready" | "restarting" | "updated" | "failed";
type Status = "waiting" | "going" | "ready" | "restarting" | "failed" | "done";
type Mode = "none" | "home" | "pill" | "open";

/** In pixels: a mark's place in the pill, the line the marks share at the head of the rows, and a row's height. */
const SLOT = 17;
const SPINE = 19;
const HEAD = { app: 36, agent: 26 };
/** The card's foot, with its button. */
const FOOT = 36;
/** The most marks it shows beside its words, and drawn in. */
const MARKS = { pill: 3, home: 9 };
/** How long it stays whole when nobody points at it, before it draws in. */
const STAY: Record<Status, number> = { waiting: 8000, going: 1700, ready: 8000, restarting: Infinity, failed: 5000, done: 2400 };
const LEAVE_MS = 520;
const GOING: readonly Step[] = ["loading", "updating", "checking"];
const off = (is: boolean) => is || undefined;

function stepOf({ target, action, progress }: UpdateItem, restarting: boolean): Step {
  if (progress.type === "updated" || progress.type === "failed") return progress.type;
  if (progress.type === "updating") return target === "app" ? "loading" : progress.verifying ? "checking" : "updating";
  return action.type !== "restart" ? "waiting" : restarting ? "restarting" : "ready";
}
const stillLoading = ({ progress }: UpdateItem) => progress.type === "updating" && progress.percent !== undefined && progress.percent < 100;
const percentOf = (item: UpdateItem | null) => (item && stillLoading(item) && item.progress.type === "updating" ? Math.floor(item.progress.percent!) : null);
const versionOf = (item: UpdateItem) => item.latest.replace(/^v/, "");
/** A beta's version leaves no room for words beside it. */
const isLong = (item: UpdateItem) => versionOf(item).length > 8;

/** What Brigadier's own row says under its name. */
function appLine(item: UpdateItem, step: Step) {
  const { action, progress } = item;
  if (action.type === "restart" && action.waiting) return "Once computer use ends";
  if (step === "failed") return action.type === "restart" ? "Didn't install" : "Didn't download";
  if (progress.type !== "updating") return "Your chats keep working";
  const { total, transferred, speed } = progress;
  if (!total || transferred === undefined || transferred >= total) return "Getting the update ready…";
  const left = speed ? Math.ceil((total - transferred) / speed) : null;
  return `${Math.round(transferred / MB)} of ${Math.round(total / MB)} MB${left === null ? "" : left < 60 ? `, ${left} s left` : `, ${Math.ceil(left / 60)} min left`}`;
}

/** There only while something has an update, and as long as it takes to leave. */
export function UpdatePill({ updates }: { updates: Updates }) {
  const items = [...(updates.app ? [updates.app] : []), ...updates.tools];
  const live = items.length > 0;
  const last = useRef(items);
  if (live) last.current = items;
  const [kept, setKept] = useState(live);
  useEffect(() => {
    if (live) return setKept(true);
    const timer = setTimeout(() => setKept(false), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [live]);
  return live || kept ? <Pill items={live ? items : last.current} live={live} updates={updates} /> : null;
}

/** Brigadier's is the app's logo: one colour at rest, its spectrum running through it while it moves. `size`: drawn at, for the small cut where the full one blurs. */
function Mark({ item, step, lit, size }: { item: UpdateItem; step: Step; lit: boolean; size: number }) {
  const done = step === "updated";
  return (
    <>
      <span data-off={off(done)}>
        {item.target === "app" ? (
          <>
            <span className="update-logo text-foreground" data-off={off(lit)} data-lit={off(lit)}>
              <BrigadierMark round under2x={size} spinning={lit} />
            </span>
            <span className="update-logo" data-off={off(!lit)} data-lit={off(lit)}>
              <BrigadierMark round spectrum spinning={lit} />
            </span>
          </>
        ) : (
          <ProviderMark mark={item.mark} className="size-full" />
        )}
      </span>
      <Check aria-hidden className="text-success" data-off={off(!done)} />
    </>
  );
}

function Pill({ items, live, updates }: { items: UpdateItem[]; live: boolean; updates: Updates }) {
  const [mode, setMode] = useState<Mode>("none");
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const [peek, setPeek] = useState(false);
  /** The row unfolded, or none; till one is picked, the one with something to say. */
  const [fold, setFold] = useState<string | null | undefined>();
  const [moving, setMoving] = useState(true);
  const [act, setAct] = useState(0);
  const [folds, setFolds] = useState<Record<string, number>>({});
  const [, setWidth] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const whole = useRef<HTMLButtonElement>(null);
  const word = useRef<HTMLSpanElement>(null);
  const details = useRef<Record<string, HTMLDivElement | null>>({});

  const rowsOf = items.map((item) => ({ item, step: stepOf(item, updates.restarting) }));
  const only = (...steps: Step[]) => rowsOf.filter(({ step }) => steps.includes(step)).map(({ item }) => item);
  const app = rowsOf.find(({ item }) => item.target === "app");
  const waiting = only("waiting");
  const going = only(...GOING);
  const failed = only("failed");
  const status: Status =
    app?.step === "restarting" ? "restarting" : app?.step === "updated" ? "done" : app?.step === "ready" ? "ready" : failed.length ? "failed" : going.length || !waiting.length ? "going" : "waiting";
  const percent = percentOf(app?.item ?? null);
  const held = status === "ready" && app!.item.action.type === "restart" && app!.item.action.waiting;

  // It lands over the foot and opens out into the pill, once it's really in view and the launch screen is gone.
  useEffect(() => {
    if (!live) return setMode("none");
    let timer: number | undefined;
    const land = () => {
      if (document.getElementById("splash")) timer = window.setTimeout(land, 100);
      else setMode((now) => (now === "none" ? "pill" : now));
    };
    const seen = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      seen.disconnect();
      timer = window.setTimeout(land, 60);
    });
    seen.observe(root.current!);
    return () => {
      seen.disconnect();
      clearTimeout(timer);
    };
  }, [live]);
  // Drawn in, it opens out again only when there's something to say.
  const before = useRef(status);
  useEffect(() => {
    if (before.current === status) return;
    before.current = status;
    if (status === "going" || status === "waiting") return;
    setPeek(false);
    setMode((now) => (now === "none" || (now === "open" && (status === "ready" || status === "failed")) ? now : "pill"));
  }, [status]);
  // And draws in by itself, never while it's pointed at or has the keyboard.
  const pointed = over || focused;
  const seen = useRef(updates.seen);
  seen.current = updates.seen;
  useEffect(() => {
    if (mode !== "pill" || pointed || status === "restarting") return;
    const timer = setTimeout(() => {
      if (status === "done") return seen.current();
      setMode("home");
      setPeek(false);
    }, peek && status !== "done" ? 900 : STAY[status]);
    return () => clearTimeout(timer);
  }, [mode, pointed, status, peek]);
  useEffect(() => {
    if (mode !== "home" || !pointed) return;
    const timer = setTimeout(() => {
      setMode("pill");
      setPeek(true);
    }, 90);
    return () => clearTimeout(timer);
  }, [mode, pointed]);
  // The logo takes its colours for each move, and a little longer as it first lands.
  const landed = useRef(false);
  useLayoutEffect(() => {
    if (mode === "none") return;
    setMoving(true);
    const timer = setTimeout(() => setMoving(false), landed.current ? 900 : 1300);
    landed.current = true;
    return () => clearTimeout(timer);
  }, [mode]);

  const refocus = useRef(false);
  const close = (back: boolean) => {
    refocus.current = back;
    setMode("pill");
    setPeek(true);
    setFold(undefined);
  };
  useLayoutEffect(() => {
    if (mode === "open") return frame.current!.focus({ preventScroll: true });
    list.current!.scrollTop = 0;
    if (refocus.current) whole.current!.focus({ preventScroll: true });
    refocus.current = false;
  }, [mode]);
  useEffect(() => {
    if (mode !== "open") return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // This card's alone: nothing behind it stops or closes too.
      event.stopPropagation();
      event.preventDefault();
      close(true);
    };
    const press = (event: PointerEvent) => {
      if (!frame.current?.contains(event.target as Node)) close(false);
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", press, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", press, true);
    };
  }, [mode]);
  const blur = (event: FocusEvent) => {
    if (frame.current!.contains(event.relatedTarget)) return;
    setFocused(false);
    if (mode === "open" && event.relatedTarget) close(false);
  };

  // A narrower sidebar wraps the unfolded words anew.
  useEffect(() => {
    const sized = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width));
    sized.observe(root.current!);
    return () => sized.disconnect();
  }, []);
  useLayoutEffect(() => {
    setAct(word.current?.offsetWidth ?? act);
    const next = Object.fromEntries(items.map(({ target }) => [target, details.current[target]?.offsetHeight ?? 0]));
    if (JSON.stringify(next) !== JSON.stringify(folds)) setFolds(next);
  });

  const update = (item: UpdateItem) => {
    setFold(undefined);
    void updates.update(item);
  };
  // A double click on the pill must not land on the button as it grows past.
  const opened = useRef(0);
  const press = () => {
    if (mode === "open" && Date.now() - opened.current < 350) return;
    if (status === "ready") update(app!.item);
    else waiting.forEach(update);
    if (mode === "open") close(true);
    setPeek(false);
  };

  const open = mode === "open";
  const pill = mode === "pill";
  const shown =
    status === "waiting" ? waiting : status === "going" ? items.filter((item) => !waiting.includes(item)) : status === "failed" ? (pill ? failed : [...going, ...failed]) : [app!.item, ...(status === "ready" ? failed : [])];
  const marks = shown.slice(0, pill ? MARKS.pill : MARKS.home);
  const first = shown[0]!;
  const says = {
    waiting: waiting.length > 1 ? `${waiting.length} updates` : isLong(first) ? first.name : `${first.name} ${versionOf(first)}`,
    going: going.length ? "Updating" : "Updated",
    ready: `${isLong(first) ? first.name : versionOf(first)} is ready`,
    restarting: "Restarting",
    failed: failed.length > 1 ? `${failed.length} didn't update` : `${failed[0]?.name} didn't update`,
    done: `You're on ${versionOf(first)}`,
  }[status];
  const does = status === "ready" ? "Restart" : waiting.length > 1 ? "Update all" : "Update";
  const button = status === "ready" || (open ? waiting.length > 0 : status === "waiting");
  const counts = percent !== null && (status === "going" || (status === "failed" && !pill));
  const unfoldedRow = fold === undefined ? items.find(({ progress }) => progress.type === "available" && progress.note)?.target : fold;

  let tall = 4;
  const rows = rowsOf.map(({ item, step }) => {
    const top = tall;
    const head = item.target === "app" ? HEAD.app : HEAD.agent;
    const unfolded = step === "failed" || (step === "waiting" && unfoldedRow === item.target);
    const height = head + (unfolded ? (folds[item.target] ?? 0) : 0);
    tall += height;
    return { item, step, top, head, height, unfolded };
  });
  if (!button) tall += 4;
  const foot = button ? FOOT : 0;
  const width = mode === "none" ? 22 : mode === "home" ? 12 + marks.length * SLOT + (counts ? 28 : 0) : undefined;

  return (
    <div ref={root} className="update-pill">
      <div
        ref={frame}
        role="group"
        aria-label="Updates"
        tabIndex={-1}
        inert={mode === "none"}
        className="update-frame glass"
        data-mode={mode}
        data-width={width}
        data-height={open ? tall + foot : pill ? 28 : 22}
        onPointerEnter={() => setOver(true)}
        onPointerLeave={() => setOver(false)}
        onFocus={(event) => setFocused(event.target.matches(":focus-visible"))}
        onBlur={blur}
      >
        <span className="update-fill" data-percent={percent ?? undefined} data-in={off(!open && counts)} />

        <div ref={list} className="update-list" data-open={off(open)} data-height={tall} data-foot={foot}>
          {rows.map((row, i) => (
            <Row
              key={row.item.target}
              {...row}
              open={open}
              late={i * 40}
              detail={(el) => {
                details.current[row.item.target] = el;
              }}
              onFold={() => setFold(row.unfolded ? null : row.item.target)}
              onUpdate={() => update(row.item)}
              onCancel={() => updates.cancel(row.item)}
              onSkip={() => {
                updates.skip(row.item);
                setFold(undefined);
              }}
            />
          ))}
          {/* Side by side in the pill, each at the head of its own row once it stands. */}
          {rows.map(({ item, step, top, head }, i) => {
            const isApp = item.target === "app";
            const at = marks.indexOf(item);
            const size = isApp ? (open ? 22 : 16) : 14;
            return (
              <span
                key={item.target}
                className="update-mark"
                data-size={size}
                data-left={open ? SPINE - size / 2 : (pill ? 7 : 6) + Math.max(at, 0) * SLOT + (SLOT - size) / 2}
                data-top={open ? top + (head - size) / 2 : ((pill ? 28 : 22) - size) / 2}
                data-late={open ? i * 25 : 0}
                data-off={off(!open && (at < 0 || mode === "none"))}
              >
                <Mark item={item} step={step} size={size} lit={isApp && (moving || step === "loading" || step === "restarting")} />
                {step === "failed" && !open && <i />}
              </span>
            );
          })}
        </div>

        {/* What it says, and the whole of it a button: the pill stands up. */}
        <button
          ref={whole}
          type="button"
          aria-label={says}
          aria-expanded={open}
          aria-disabled={status === "restarting" || status === "done" || undefined}
          inert={open || mode === "none"}
          onClick={() => {
            if (status === "restarting" || status === "done") return;
            opened.current = Date.now();
            setMode("open");
          }}
          className="update-whole absolute inset-0 cursor-pointer text-start focus-visible:focus-ring"
        >
          <span className="update-words" data-in={off(pill)} data-left={12 + Math.min(shown.length, MARKS.pill) * SLOT} data-button={off(button)}>
            <span key={says} className="min-w-0 flex-1 truncate text-xs font-medium text-chat-title">
              {says}
            </span>
            {/* The button's own words, holding its room. */}
            {button && (
              <span ref={word} aria-hidden className="invisible ms-1 shrink-0 px-2 text-2xs font-semibold">
                {does}
              </span>
            )}
            {status === "going" && going.length > 0 && <span className="ms-1 shrink-0 text-xs text-muted-foreground tabular-nums">{percent !== null ? `${percent}%` : <Spinner aria-hidden className="size-icon-xs animate-spin" />}</span>}
          </span>
          <span className="update-words" data-home data-in={off(mode === "home" && counts)}>
            <span className="text-2xs font-medium text-foreground tabular-nums">{percent}%</span>
          </span>
        </button>

        <button
          type="button"
          onClick={press}
          disabled={held}
          aria-label={held ? "Restart, once computer use ends" : undefined}
          inert={!button || !(open || pill)}
          className="update-act cursor-pointer overflow-hidden bg-primary font-semibold whitespace-nowrap text-primary-fg hover:bg-primary-hover focus-visible:focus-ring"
          data-in={off(button && (open || pill))}
          data-open={off(open)}
          data-width={pill ? act : undefined}
          data-height={pill ? 20 : undefined}
        >
          {does}
        </button>
      </div>
    </div>
  );
}

const ROUND = "absolute inset-e-2 top-1/2 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded-capsule bg-fill-hover text-chat-title opacity-0 transition-opacity group-focus-within/row:opacity-100 group-hover/row:opacity-100 focus-visible:focus-ring";

type RowProps = {
  item: UpdateItem;
  step: Step;
  top: number;
  head: number;
  height: number;
  unfolded: boolean;
  open: boolean;
  late: number;
  detail: (el: HTMLDivElement | null) => void;
  onFold: () => void;
  onUpdate: () => void;
  onCancel: () => void;
  onSkip: () => void;
};

/** One thing with an update: its name, its version or what it's doing, and under it what's new or why it failed. */
function Row({ item, step, top, head, height, unfolded, open, late, detail, onFold, onUpdate, onCancel, onSkip }: RowProps) {
  const isApp = item.target === "app";
  const works = GOING.includes(step);
  const percent = percentOf(item);
  const right = step === "loading" ? (percent === null ? "" : `${percent}%`) : step === "updating" ? "Updating" : step === "checking" ? "Checking" : step === "failed" ? "" : step === "updated" ? "Updated" : versionOf(item);
  const swaps = step === "waiting" || works;
  const note = item.progress.type === "available" ? item.progress.note : undefined;
  const news = item.changelog && item.notes.length === 0 && step === "waiting";
  return (
    <div className="update-row" data-in={off(open)} inert={!open} data-top={top} data-height={height} data-late={late}>
      <div className="update-head group/row relative flex items-center ps-9.25 pe-2.5" data-height={head}>
        {step === "waiting" && (
          <button
            type="button"
            aria-label={`${item.name} ${versionOf(item)}`}
            aria-expanded={unfolded}
            onClick={onFold}
            className="update-press absolute inset-x-1 inset-y-0 cursor-pointer transition-colors group-hover/row:bg-fill-subtle focus-visible:focus-ring"
          />
        )}
        <span className="pointer-events-none relative min-w-0 flex-1">
          <span className={cx("block truncate text-chat-title", isApp ? "text-label leading-4 font-semibold" : "text-xs font-medium")}>{item.name}</span>
          {isApp && (
            <span className="flex items-center gap-0.5 text-2xs leading-3.5 whitespace-nowrap text-muted-foreground tabular-nums">
              {step === "waiting" ? (
                <>
                  What's new
                  <ChevronDown aria-hidden className={cx("size-icon-xs transition-transform", unfolded && "rotate-180")} />
                </>
              ) : (
                appLine(item, step)
              )}
            </span>
          )}
        </span>
        <span className={cx("pointer-events-none relative shrink-0 text-2xs text-muted-foreground tabular-nums transition-opacity", isApp && "self-start pt-0.75", swaps && "group-focus-within/row:opacity-0 group-hover/row:opacity-0")}>{right}</span>
        {step === "waiting" && (
          <button type="button" aria-label={`Update ${item.name}`} onClick={onUpdate} className={cx(ROUND, "hover:bg-primary hover:text-primary-fg")}>
            <DownloadSimple aria-hidden className="size-icon-xs" />
          </button>
        )}
        {works && (
          <button type="button" aria-label={`Cancel ${item.name}'s update`} onClick={onCancel} className={ROUND}>
            <X aria-hidden className="size-icon-xs" />
          </button>
        )}
      </div>
      {(step === "waiting" || step === "failed") && (
        <div ref={detail} inert={!unfolded} className="update-detail" data-in={off(unfolded)}>
          {item.progress.type === "failed" && <ErrorLine error={item.progress.error} className="ps-9.25 pe-2.5 pb-1.5 wrap-anywhere" />}
          {note && <p className="ps-9.25 pe-2.5 pb-1.5 text-2xs text-muted-foreground wrap-anywhere">{note}</p>}
          {step === "waiting" && item.notes.length > 0 && (
            <ul className="flex flex-col gap-1.5 ps-9.25 pe-2.5 pt-1 pb-2 text-2xs leading-3.5 text-foreground">
              {item.notes.map((each, i) => (
                <li key={i} className="wrap-anywhere">
                  {each}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-x-1 ps-9.25 pe-1 pb-2 text-2xs whitespace-nowrap text-muted-foreground">
            {step === "failed" && (
              <Button size="xs" variant="soft" onClick={onUpdate}>
                Try again
              </Button>
            )}
            {news && (
              <>
                <a href={item.changelog!} target="_blank" rel="noreferrer" className="font-medium text-link hover:underline focus-visible:focus-ring">
                  What's new
                </a>
                <span aria-hidden>·</span>
              </>
            )}
            {item.action.type !== "restart" && (
              <button type="button" onClick={onSkip} className="cursor-pointer hover:text-foreground hover:underline focus-visible:focus-ring">
                Skip this version
              </button>
            )}
            {isApp && step === "waiting" && item.size !== undefined && <span className="ms-auto pe-1.5 tabular-nums">{Math.round(item.size / MB)} MB</span>}
          </div>
        </div>
      )}
      {works && <span className="update-ring" data-left={SPINE - (isApp ? 15 : 10)} data-size={isApp ? 30 : 20} data-percent={percent ?? undefined} />}
    </div>
  );
}
