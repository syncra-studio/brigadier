import { type ReactNode, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { ArrowDown, ChevronRightAlt, EditPencil, Trash } from "../../icons";
import { barBox, columnsAt, CORE_RADIUS, REST, SPECTRUM_STOPS, spinStep } from "../../../../shared/brand-mark";
import type { RewindOffer } from "./rewind";
import { useKept } from "../../thread/kept";
import { LinkTurn } from "../../thread/link-card";
import { Markdown } from "../../thread/markdown";
import { copiedReply } from "../../../../shared/markdown";
import { type Attachment, AttachmentsContext, ChipNumbers } from "../composer/attachments";
import { ChipContext, ComposerChip, type OpenKind } from "../composer/chip";
import type { Chip, Draft } from "../composer/draft";
import { numbersOf } from "../composer/field";
import { CopyButton } from "../copy-button";
import { cx } from "../cx";
import { ErrorLine } from "../error-line";
import { ScrollFade } from "../scroll-fade";
import { TooltipIconButton } from "../icon-button";
import { openChip } from "../../session/commands";
import { urlOf } from "../../session/files";
import { useSettings } from "../../settings/api";
import { SessionOfThread } from "../../accounts/limit";
import { SaveAsNote } from "../../note/save";
import type { Turn } from "../../thread/item";
import { ROW, Words } from "./activity-row";
import { MoreActions, SourcesButton } from "./answer-actions";
import { MadePictures } from "./made";
import { useReading } from "./read-aloud";
import { Replies } from "./replies";
import { LiveTurn, SwapIcon } from "./swap";
import { datedAfter, datedMessages, datedWords, sentAt } from "../../../../shared/words";
import { failedWords } from "../../../../shared/session/composer";
import { type liveLine, REFRESHING_MEMORY, STILL_STARTING, workingWord } from "../../../../shared/session/turn";
export { datedAfter, datedMessages, sentAt };


/** "Today 3:36 PM", else as the bubble's time says it: centred above a message, in the rows' grey [D106]. */
function TimeSeparator({ at }: { at: number }) {
  return <p className="self-stretch pb-3 text-center text-sm leading-5.25 text-row-foreground">{datedWords(at)}</p>;
}


/**
 * The user's message, on the right, its Markdown with every line break kept, in a bubble [D85]. Hovered or
 * focused, its time, Copy and Edit (our rewind) show under it [D86]; past 20 lines it folds with "Show more". `dated` puts when it was sent above it, centred. A message on its
 * way looks sent at once [D449]; one whose delivery can't be proven yet is `unconfirmed` and says so in place of
 * its time [D300]. One that failed keeps its actions in view, with Discard, and says why on an ErrorLine with Try
 * again. `dimmed` greys it (a message the turn hasn't reached).
 */
export function UserBubble({
  keep,
  text,
  copy = text,
  time,
  failed,
  signIn,
  maybe = false,
  onRetry,
  onDiscard,
  rewind,
  unconfirmed = false,
  dimmed = false,
  dated = false,
  older = true,
  under = false,
  steer = false,
  files,
  owner,
  parts,
  whole = false,
}: {
  /** Keeps its fold while it scrolls out of view. */
  keep: string;
  text: string;
  /** What Copy puts on the clipboard, when not `text`: a `!` command as typed [D316]. */
  copy?: string;
  /** When it was sent (ms). */
  time?: number;
  /** Why it wasn't sent. */
  failed?: string;
  /** It failed for want of a signed-in account: Sign in goes to Providers [C36]. */
  signIn?: boolean;
  /** It may have gone, though it can't be shown to have (PROPOSED). */
  maybe?: boolean;
  onRetry?: () => void;
  onDiscard?: () => void;
  /** Going back to this message, where it's offered [D384]. */
  rewind?: RewindOffer;
  /** Sent, but its delivery can't be proven until reconnected. */
  unconfirmed?: boolean;
  dimmed?: boolean;
  /** Its date and time above it (`datedMessages`). */
  dated?: boolean;
  /** Its actions only on hover; else in view, as a failed one's. */
  older?: boolean;
  /** Another message right under it: its actions show beside it, taking no row, so the two stack [D193]. */
  under?: boolean;
  /** Sent into a running turn: its actions take no row either, so the space over and under it is the same. */
  steer?: boolean;
  /** Its files, above the bubble. */
  files?: ReactNode;
  /** The session (or Home's draft) its files are kept in. */
  owner?: string;
  /** The draft it was sent from: its mentions, images and pastes drawn as the composer's chips, in place [D2107]. */
  parts?: Draft["parts"];
  /** Uncut, over the full width: a queued message read in its popover. */
  whole?: boolean;
}) {
  // An attachment its surroundings already hold keeps that look.
  const known = useContext(AttachmentsContext);
  const chips = useMemo(() => {
    if (!owner || !parts?.some((part) => typeof part !== "string")) return null;
    const list: Chip[] = [];
    const markdown = parts.map((part) => (typeof part === "string" ? part : `[@](chip:${list.push(part) - 1})`)).join("");
    const files = list.flatMap((chip): [string, Attachment][] => ("attachmentId" in chip ? [[chip.attachmentId, known.get(chip.attachmentId) ?? { id: chip.attachmentId, name: "", mime: "", state: "ready", url: urlOf(owner, chip.attachmentId) }]] : []));
    // shortcut: a sent /command chip opens nothing (its `/` list isn't kept with the message), until the message keeps its command's file.
    const open = { onOpen: (kind: OpenKind, id: string, name?: string) => openChip(owner, kind, id, undefined, undefined, name), commands: new Map() };
    return { markdown, numbers: numbersOf(parts), files: new Map(files), open, chip: (n: number) => list[n] && <ComposerChip chip={list[n]} /> };
  }, [owner, parts, known]);
  const [unfolded, setMore] = useKept(`${keep}:more`);
  const more = whole || unfolded;
  const box = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    // The cut is 20 lines down, or the end of a code block crossing it, so no block is cut through. Its edge lies under
    // the fade's solid foot, so a line it crosses never shows [D121].
    const measure = () => {
      delete element.dataset.cut;
      if (more) return setClipped(false);
      const cut = element.clientHeight;
      const top = element.getBoundingClientRect().top;
      let end = cut;
      for (const block of element.querySelectorAll("[data-look]")) {
        const edge = block.getBoundingClientRect();
        if (edge.top - top < cut && edge.bottom - top > cut) end = Math.max(end, Math.ceil(edge.bottom - top));
      }
      if (end > cut) element.dataset.cut = String(end);
      setClipped(element.scrollHeight > end + 1);
    };
    measure();
    // Its content grows under a fixed cut (a code block laid out late): watched as well.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    if (element.firstElementChild) observer.observe(element.firstElementChild);
    return () => observer.disconnect();
  }, [more]);
  // Stacked: the agent's full column, the bubble kept so it stands apart; files and actions stay left [D914, D915].
  const layout = useSettings().value?.message_layout;
  const stacked = whole || layout === "stacked";
  // Cut: the text runs to the bubble's foot and fades out under a Show more laid over it, no row of its own [D121].
  const collapsed = clipped && !more;
  const side = stacked ? "items-start" : "items-end";
  // Beside it only where there's room: the stacked layout's bubble takes the full column.
  const beside = under && !stacked;
  // A steer's lie in the gap under it; a failed one's in the flow, over why it failed.
  const gap = steer && !under && !failed;
  return (
    <div className={cx("group/user flex flex-col gap-y-1", side)}>
      {dated && time !== undefined && <TimeSeparator at={time} />}
      <div className={cx("relative flex min-w-0 flex-col gap-y-1", stacked ? "w-full" : "max-w-7/10", side)}>
        {files}
        {/* A message of only files (a paste, an image) has no bubble under them. */}
        {(text.trim() !== "" || chips || !files) && (
        <div className={cx("relative flex max-w-full min-w-0 flex-col rounded-bubble bg-bubble px-4 py-2.5 text-chat text-chat-foreground", collapsed && "pb-0", stacked && "self-stretch", dimmed && "opacity-row-disabled")}>
          <div ref={box} data-bubble className={cx(!more && "user-message-cut")}>
            {chips ? (
              <AttachmentsContext value={chips.files}>
                <ChipNumbers value={chips.numbers}>
                  <ChipContext value={chips.open}>
                    <Markdown text={chips.markdown} keep={keep} chip={chips.chip} />
                  </ChipContext>
                </ChipNumbers>
              </AttachmentsContext>
            ) : (
              <Markdown text={text} keep={keep} plain />
            )}
          </div>
          {collapsed && <ScrollFade surface="bubble" className="rounded-b-thread" />}
          {/* Show more's width, kept in the flow at no height, so a narrow bubble still holds it. */}
          {collapsed && (
            <span aria-hidden className="invisible flex h-0 items-center gap-0.5 overflow-hidden text-xs whitespace-nowrap">
              Show more
              <ChevronRightAlt className="size-icon-xs" />
            </span>
          )}
          {(clipped || unfolded) && (
            <button
              type="button"
              aria-expanded={more}
              data-kept={`${keep}:more`}
              onClick={() => setMore(!more)}
              className={cx("flex cursor-pointer items-center gap-0.5 self-start rounded-control text-xs whitespace-nowrap text-muted-foreground hover:text-foreground focus-visible:focus-ring", collapsed ? "absolute bottom-2.5 left-4 z-10" : "pt-1")}
            >
              {more ? "Show less" : "Show more"}
              <ChevronRightAlt className={cx("size-icon-xs transition-transform", more ? "-rotate-90" : "rotate-90")} />
            </button>
          )}
        </div>
        )}
        {/* Hover-only, its space kept so nothing shifts; a failed or unconfirmed message's stay in view. 26 squares 2 apart,
            4 under the bubble and 4 over the next row's gap, so the next row sits 46 under it [D84]; with a message right
            under it, beside the bubble, so that one sits 12 under it [D193, D194]; a steer's fill the 24 gap under it, and
            take no click while hidden. */}
        <div
          data-gap={gap || undefined}
          className={cx(
            "flex items-center gap-0.5 text-muted-foreground",
            beside ? "absolute end-full bottom-0 me-1 whitespace-nowrap" : gap ? cx("absolute top-full -mt-0.5 whitespace-nowrap", stacked ? "start-0" : "end-0") : "mb-1",
            older && !failed && !unconfirmed && "opacity-0 transition-opacity group-focus-within/user:opacity-100 group-hover/user:opacity-100",
            older && !unconfirmed && gap && "pointer-events-none group-focus-within/user:pointer-events-auto group-hover/user:pointer-events-auto",
          )}
        >
          {unconfirmed ? (
            <span role="status" className="pe-1.5 text-xs">
              Not confirmed yet · checked once reconnected
            </span>
          ) : (
            time !== undefined && <span className="pe-1.5 text-xs tabular-nums">{sentAt(time)}</span>
          )}
          <CopyButton text={copy} tooltip="Copy message" copiedDuration={1500} size="icon-answer" />
          {/* Editing goes back to this message, its words in the composer again: our rewind [D86]. */}
          {rewind && (
            <TooltipIconButton tooltip={rewind.blocked ?? "Edit message"} size="icon-answer" disabled={rewind.blocked !== undefined} onClick={rewind.open}>
              <EditPencil />
            </TooltipIconButton>
          )}
          {failed && onDiscard && (
            <TooltipIconButton tooltip="Discard message" size="icon-answer" onClick={onDiscard}>
              <Trash />
            </TooltipIconButton>
          )}
        </div>
        {!unconfirmed && (
          <ErrorLine
            size="sm"
            wrap
            error={failed && failedWords(maybe, failed)}
            className={side === "items-end" ? "text-end" : undefined}
            actions={
              <>
                {failed && signIn && (
                  <a href="#settings/providers" className="rounded-control text-link hover:text-link-hover focus-visible:focus-ring">
                    Sign in
                  </a>
                )}
                {onRetry && (
                  <button type="button" onClick={onRetry} className="cursor-pointer rounded-control text-link hover:text-link-hover focus-visible:focus-ring">
                    Try again
                  </button>
                )}
              </>
            }
          />
        )}
      </div>
    </div>
  );
}

/**
 * The agent's message: `children` is the rendered reply, in the thread's text [D87]. Under a turn's `final` answer
 * its actions. Commentary between the turn's steps, a steer's too, has none.
 */
export function AssistantMessage({
  id,
  text,
  drew,
  final,
  time,
  turn,
  fork,
  older,
  children,
}: {
  id?: string;
  text: string;
  drew?: string;
  final: boolean;
  time?: number;
  turn?: Turn;
  fork?: ReactNode;
  /** Not the thread's latest answer: its actions only on hover. */
  older?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="group/answer flex flex-col gap-1.5">
      <div data-chat className="text-chat wrap-break-word text-chat-foreground"><LinkTurn value={turn}>{children}</LinkTurn></div>
      {final && <AnswerMarks id={id} text={text} drew={drew} time={time} turn={turn} fork={fork} older={older} />}
    </div>
  );
}

/** Under a finished answer: what its turn made, then its actions: copy, save as a note, fork where offered [D1069], its sources, More, and its time [D102]; under the latest, the replies its agent suggests. */
export function AnswerMarks({ id = "", text, drew, time, turn, fork, older = false }: { id?: string; text: string; drew?: string; time?: number; turn?: Turn; fork?: ReactNode; older?: boolean }) {
  const owner = useContext(SessionOfThread)?.id;
  const reading = useReading() === id;
  return (
    <div className="group/answer flex min-w-0 flex-col gap-1.5">
      {owner && turn && <MadePictures owner={owner} keep={`${id}:made`} results={turn.results} />}
      {/* Only the latest answer keeps them in view; an older one's show on hover or focus [D82], and while its menu is open or it's read aloud. */}
      <div className={cx("-ms-1 flex items-center gap-0.5 text-faint-foreground", older && !reading && "opacity-0 group-focus-within/answer:opacity-100 group-hover/answer:opacity-100 has-data-popup-open:opacity-100")}>
        <CopyButton text={copiedReply(text, drew)} tooltip="Copy response" size="icon-answer" />
        <SaveAsNote text={text} />
        {fork}
        {owner && turn?.sources && <SourcesButton owner={owner} turn={turn.id} count={turn.sources.length} />}
        <MoreActions id={id} text={text} reading={reading} />
        {time !== undefined && (
          <span className="ps-1.5 text-xs tabular-nums">{sentAt(time)}</span>
        )}
      </div>
      {!older && turn?.replies && <Replies replies={turn.replies} />}
    </div>
  );
}

/** The running turn's live line by Rust's state: its working word, a calm "Still starting" or "Refreshing memory…", or none [D148, D170]. */
export function LiveLine({ line, ...rest }: { line: ReturnType<typeof liveLine> } & Parameters<typeof ThinkingLine>[0]) {
  if (line === "refreshing") return <p className="w-fit max-w-full truncate text-sm leading-5.25 text-quiet-foreground shimmer">{REFRESHING_MEMORY}</p>;
  if (line === "starting") return <p className="w-fit max-w-full truncate text-sm leading-5.25 text-quiet-foreground">{STILL_STARTING}</p>;
  return line && <ThinkingLine {...rest} />;
}

/** Brigadier's 14px spinning spectrum mark, in a step icon's 16, on a tiny canvas (zero SVG DOM mutations or layout invalidations) [D187]. */
export function WorkingMark() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const style = getComputedStyle(canvas);
    const stops = SPECTRUM_STOPS.map((colour) => style.getPropertyValue(`--color-tile-${colour.toLowerCase()}`).trim());
    const scale = canvas.width / 256;
    const draw = (s: typeof REST) => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.scale(scale, scale);
      const shift = -((s.elapsed * 96) % 256);
      const grad = ctx.createLinearGradient(shift, 0, shift + 512, 0);
      stops.forEach((colour, i) => grad.addColorStop(i / (stops.length - 1), colour));
      ctx.fillStyle = grad;
      const bar = (x: number, w: number, h: number) => {
        const b = barBox(x, w, h);
        if (b.width <= 0) return;
        ctx.beginPath();
        ctx.roundRect(b.x, b.y, b.width, b.height, b.rx);
        ctx.fill();
      };
      for (const { x, stripe, core } of columnsAt(s, true)) {
        bar(x, 4.4, stripe);
        bar(x, 9.6, core);
      }
      ctx.beginPath();
      ctx.arc(128, 128, CORE_RADIUS, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return draw(REST);
    const state = { ...REST };
    let last = 0;
    let raf = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let visible = true;
    const schedule = () => {
      if (timer !== undefined || raf || !visible || document.hidden) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (!visible || document.hidden) return;
        raf = requestAnimationFrame(step);
        // In step with the stepped spinners (daemon-hooks.ts), so both share a redraw.
      }, document.hasFocus() ? 34 - (performance.now() % (100 / 3)) : 100);
    };
    const step = (now: number) => {
      raf = 0;
      if (!visible || document.hidden) return;
      const dt = Math.min(now - last, 120) / 1000;
      last = now;
      spinStep(state, dt, true);
      draw(state);
      schedule();
    };
    const start = () => {
      if (raf || timer !== undefined || !visible || document.hidden) return;
      last = performance.now();
      raf = requestAnimationFrame(step);
    };
    const stop = () => {
      if (timer !== undefined) (clearTimeout(timer), (timer = undefined));
      if (!raf) return;
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onVis = () => (document.hidden ? stop() : start());
    document.addEventListener("visibilitychange", onVis);
    const io = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      if (visible) start();
      else stop();
    });
    io.observe(canvas);
    draw(state);
    start();
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      io.disconnect();
      stop();
    };
  }, []);
  return <canvas ref={ref} width={28} height={28} aria-hidden className="mx-px size-3.5 shrink-0 contain-strict" />;
}

/** The live line while the agent works: the thought's newest heading if there is one, else its turn's working word [D177]. */
export function ThinkingLine({ heading, turn, block = turn, waits }: { heading?: string | null; turn: string | undefined; /** The first turn of its block, whose word it says. */ block?: string; /** What the block waits on. */ waits?: string | null }) {
  const words = heading || workingWord(block);
  return (
    <LiveTurn value={turn ?? ""}>
      <p data-slot="working" className={ROW}>
        {/* Brigadier's colourful intro mark turning while the agent works [D187]. */}
        <SwapIcon name="mark" live><WorkingMark /></SwapIcon>
        <Words verb={words} live />
        {waits && <span className="-ms-1 min-w-0 shrink-999 truncate text-muted-foreground tabular-nums">· {waits}</span>}
      </p>
    </LiveTurn>
  );
}

/**
 * The jump-to-latest button's face: an arrow, or three dots in a wave while the reply streams below it, the arrow again on hover
 * or focus (the old app's). Its button is `group/jump`.
 */
export function JumpSign({ running }: { running: boolean }) {
  if (!running) return <ArrowDown className="size-icon-md" />;
  return (
    <>
      <span aria-hidden className="flex items-center justify-center gap-1 group-hover/jump:hidden group-focus-visible/jump:hidden">
        <span className="size-1 rounded-full bg-shell-foreground wave-dot" />
        <span className="size-1 rounded-full bg-shell-foreground wave-dot" />
        <span className="size-1 rounded-full bg-shell-foreground wave-dot" />
      </span>
      <ArrowDown className="hidden size-icon-md group-hover/jump:block group-focus-visible/jump:block" />
    </>
  );
}

