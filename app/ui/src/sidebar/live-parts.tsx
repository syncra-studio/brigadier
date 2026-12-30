import { createContext, type DragEvent, type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { spacingPx } from "../components/tooltip";
import { DotsHorizontal, Folder as FolderIcon, FolderOpen, HandRaised, PullRequestOpen } from "../icons";
import { Clock } from "../icons/source";
import { countIn, fit, fold, glideSoon, place, settle } from "./motion";
import { HIDE_ON_HOVER, stepIn } from "./row";
import { foldLive, openLive } from "./spaces";
import { store } from "../onboarding/api";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import type { Live } from "../../../shared/spaces";

/* What every live folder is drawn with: its drawer, count and icon, its quiet lines, and the folder that shows by itself. */

/**
 * What's in a folder, folding out from under it and back, or a whole folder coming and going: closed, only `rest` shows
 * (the open chat, `id`). `under`: a hair below the folder's row, as a list's rows are.
 */
export function Drawer({ open, rest, under = false, children }: { open: boolean; rest?: { id: string; list: ReactNode }; under?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(open);
  // What was in it stays drawn while it closes.
  const last = useRef(children);
  if (open) last.current = children;
  const [shut, setShut] = useState(!open);
  if (open && shut) setShut(false);
  useLayoutEffect(() => {
    if (was.current !== open) fold(box.current!, (was.current = open), rest?.id ?? null, () => setShut(true));
    else if (shut) settle(box.current!);
  }, [open, shut, rest?.id]);
  // Its rows came, went or moved, as the page changed them: open, it eases to its new height and notes where they sit,
  // and the list glides. Not on a redraw that changed nothing.
  useLayoutEffect(() => {
    const el = box.current!;
    const list = el.firstElementChild as HTMLElement;
    let tall: number | null = null;
    const look = () => {
      const open = !el.inert && !el.hasAttribute("data-shut");
      if (open && tall !== null) fit(el, tall);
      // One with folders in it leaves their rows to them.
      tall = open && !el.querySelector("[data-drawer]") ? list.offsetHeight : null;
      if (tall !== null) place(el);
      glideSoon();
    };
    look();
    const changes = new MutationObserver(look);
    changes.observe(el, { childList: true, subtree: true, attributeFilter: ["inert", "data-shut"] });
    return () => (changes.disconnect(), settle(el));
  }, []);
  const shown = shut ? rest?.list : last.current;
  return (
    <div ref={box} data-drawer data-shut={shut || undefined} inert={!open && !shut} className="shrink-0">
      <div className={cx(under && Boolean(shown) && "pt-px")}>{shown}</div>
    </div>
  );
}

/** A folder's count, dropping into place as it changes. */
export function Count({ children }: { children: number | string }) {
  const at = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => countIn(at.current!), [children]);
  return (
    <span ref={at} className="shrink-0 text-2xs text-faint-foreground tabular-nums">
      {children}
    </span>
  );
}

/** A folder's icon, its closed and open shapes one over the other: opening, its flap tips open and pops; closing, it tucks back. */
export const FolderShape = ({ open }: { open: boolean }) => (
  <span data-open={open || undefined} className="folder-flap shrink-0 text-muted-foreground">
    <FolderIcon />
    <FolderOpen />
  </span>
);

/** Whether a live folder's rows are drawn in its card, not in a peek. */
export const InCard = createContext(false);

/** A live folder's icon, the same open and closed: the folder with its corner cut away for a small mark of what fills it. */
export function LiveIcon({ live }: { live: Pick<Live, "kind"> }) {
  const Mark = live.kind === "runs" ? Clock : PullRequestOpen;
  return (
    <span className="relative flex shrink-0 text-muted-foreground">
      <span className="live-cut flex">
        <FolderIcon />
      </span>
      <span className="absolute -end-0.5 -bottom-0.5 flex">
        <Mark className="size-2.5" />
      </span>
    </span>
  );
}

/** A quiet line among a folder's rows, a step in as they are: a run that started no chat, none waiting, load more, or a read that failed (`onClick`: try again). */
export function QuietLine({ id, depth, title, onClick, children }: { id: string; depth: number; title?: string; onClick?: () => void; children: string }) {
  return (
    // It has no menu, and a right-click on it isn't on the space behind it.
    <li data-flip={`q:${id}`} data-keep-peek={onClick ? "" : undefined} title={title} onContextMenu={(event) => (event.preventDefault(), event.stopPropagation())}>
      {onClick ? (
        <NavRow {...stepIn(depth)} onClick={onClick}>
          <span className="truncate text-xs text-faint-foreground">{children}</span>
        </NavRow>
      ) : (
        <p {...stepIn(depth)} className="flex min-h-nav-row items-center pe-2 text-xs text-faint-foreground">
          <span className="truncate">{children}</span>
        </p>
      )}
    </li>
  );
}

/** On a schedule, a run of it waits for you, or the chat setting one up (`label`): the sidebar's raised hand. */
export const WaitsMark = ({ label = SCHEDULE_WORDS.waits }: { label?: string }) => (
  <span role="img" aria-label={label} title={label} className="flex shrink-0">
    <HandRaised className="size-icon-md text-group-yellow" />
  </span>
);

export const openChat = (id: string) => void (window.location.hash = `#thread/${encodeURIComponent(id)}`);

/** A closed live folder's rows beside it, on resting on it; a click on one closes it (except inline actions like Load more). */
export function LivePeek({ title, anchor, onOpen, children }: { title: string; anchor: RefObject<HTMLDivElement | null>; onOpen: () => void; children: ReactNode }) {
  return (
    <PopoverContent anchor={anchor} side="right" align="center" sideOffset={() => spacingPx() * 4} padded={false} aria-label={title} className="flex max-h-96 w-72 flex-col p-1.5">
      <ul
        className="peek-rows flex min-h-0 flex-col gap-px overflow-y-auto"
        onClickCapture={(event) => {
          if ((event.target as HTMLElement | null)?.closest("[data-keep-peek]")) return;
          onOpen();
        }}
      >
        {children}
      </ul>
    </PopoverContent>
  );
}

/** Whether a closed folder peeks: on resting, not after a click closed it till the pointer leaves and comes back. */
export function usePeek(open: boolean, onToggle: () => void) {
  const [peek, setPeek] = useState(false);
  const quiet = useRef(false);
  return {
    peek: peek && !open,
    onOpenChange: (next: boolean, details: { reason: string; cancel: () => void }) => (next && (details.reason !== "trigger-hover" || open || quiet.current) ? details.cancel() : setPeek(next)),
    onPointerLeave: () => (quiet.current = false),
    close: () => setPeek(false),
    toggle: (event: { stopPropagation: () => void }) => {
      // Not to the popover: a click there would count as opening it and keep hover from ever doing so.
      event.stopPropagation();
      quiet.current = open;
      setPeek(false);
      onToggle();
    },
  };
}

/** The folders that have shown by themselves before, `kind:space`: only a first time opens one. */
const SEEN = "sidebar.liveSeen";

/** The folders that show by themselves now, each `kind:space`. */
export const autoShown = store<string[]>([]);

/**
 * A folder no one made, there by itself in `space` while `shown`: it can't be moved or renamed. Folded unless it just came
 * for the first time (Scheduled's starts open); folded, `mark` rolls up what's in it, and resting on it peeks. It comes and goes as a folder made or
 * deleted does, but comes as new only once what fills it (`ready`) had it hidden, not as that loads.
 */
export function AutoFolder({ kind, space, title, shown, ready, count, mark, menu, onDragStart, onDragEnd, children }: { kind: Live["kind"]; space: string; title: string; shown: boolean; ready: boolean; count: number | string | null; mark?: ReactNode; menu: ReactNode; onDragStart?: (event: DragEvent) => void; onDragEnd?: () => void; children: ReactNode }) {
  const head = useRef<HTMLDivElement>(null);
  const key = `${kind}:${space}`;
  const open = openLive.use().includes(key);
  const { peek, onOpenChange, onPointerLeave, close, toggle } = usePeek(open, () => foldLive(key, !open));
  const hid = useRef(false);
  useLayoutEffect(() => {
    if (!shown) hid.current ||= ready;
    else {
      const seen = (localStorage.getItem(SEEN) ?? "").split(" ");
      if (!seen.includes(key)) {
        localStorage.setItem(SEEN, [...seen, key].join(" ").trim());
        if (hid.current || kind === "runs") foldLive(key, true);
      }
      if (hid.current) head.current?.setAttribute("data-new", "");
      hid.current = false;
    }
    glideSoon();
  }, [shown, ready, key]);
  useLayoutEffect(() => {
    if (!shown) return;
    autoShown.set([...autoShown.get(), key]);
    return () => autoShown.set(autoShown.get().filter((each) => each !== key));
  }, [shown, key]);
  return (
    shown && (
      <section aria-label={title} data-live={onDragStart ? "" : undefined} className="live-card flex flex-col">
        <Popover open={peek} onOpenChange={onOpenChange}>
          <ContextMenu>
            <ContextMenuTrigger
              render={
                <PopoverTrigger
                  openOnHover
                  delay={350}
                  nativeButton={false}
                  render={
                    <div
                      ref={head}
                      data-folder-head={onDragStart ? "" : undefined}
                      data-auto-pulls={kind === "pulls" ? space : undefined}
                      data-flip={`auto:${kind}`}
                      draggable={Boolean(onDragStart)}
                      onDragStart={onDragStart}
                      onDragEnd={onDragEnd}
                      onPointerLeave={onPointerLeave}
                      className="group/row relative"
                    />
                  }
                />
              }
            >
              <NavRow aria-expanded={open} onClick={toggle} className="group-hover/row:pe-8 group-has-data-popup-open/row:pe-8">
                <LiveIcon live={{ kind }} />
                <span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
                <span className={cx("me-0.5 flex shrink-0 items-center gap-1 empty:hidden", HIDE_ON_HOVER)}>
                  {!open && mark}
                  {count != null && <Count>{count}</Count>}
                </span>
              </NavRow>
              <RowActionsSlot thread className="end-1">
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<RowAction thread aria-label={`${title} actions`} />}>
                    <DotsHorizontal />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
                </DropdownMenu>
              </RowActionsSlot>
            </ContextMenuTrigger>
            <ContextMenuContent>{menu}</ContextMenuContent>
          </ContextMenu>
          <LivePeek title={title} anchor={head} onOpen={close}>
            {peek && children}
          </LivePeek>
        </Popover>
        <Drawer open={open} under>
          <ul className="flex flex-col">
            <InCard value>{children}</InCard>
          </ul>
        </Drawer>
      </section>
    )
  );
}
