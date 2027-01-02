import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import { cloneElement, memo, type MouseEvent, type ReactElement, type ReactNode, useInsertionEffect, useRef, useState, useSyncExternalStore } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { StateDot } from "../components/state-dot";
import { spacingPx, Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Chat, Comment, DotsHorizontal, HandRaised, Pin, SidebarClock, SidebarError, SidebarQuestion, SidebarSpinner, SidebarWorking, Unpin } from "../icons";
import { ArchiveRowAction } from "../sessions/archive";
import { useMark } from "../session/turn";
import { ModelLine } from "../session/model";
import { AskWords } from "./ask";
import { RowMenuItems } from "./menu";
import { grab } from "./motion";
import { hueOf, type Mark, type Project, projectInitials, type SessionRow, useStatusWords } from "./words";
import { markGlyph, tintOf as sharedTint } from "../../../shared/sidebar";
import { SIDEBAR_WORDS } from "../../../shared/words";
import { useProjectLogo } from "../daemon";
import { Clock } from "../icons/source";
import { snoozedWords } from "../../../shared/snooze";
import { PictureInPicture } from "../icons/note";
import { useElsewhere } from "../windows/windows";
import { useScheduledRun } from "../scheduled/store";
import { PAGES } from "../shell/tab-kinds";
import { runAt } from "../shell/tab-store";

const SLOT = "flex size-icon-lg shrink-0 items-center justify-center";
/** What a dragged session row carries: its id, dropped among the pinned or in its own list to go there. */
export const ROW_DRAG = "application/x-brigadier-session";
/** What a dragged favorite carries: its pin's id. A chat's is `held` too. */
export const PIN_DRAG = "application/x-brigadier-pin";
/** The row being dragged, which a drag's own data won't tell until it drops. */
export const held = { id: "" };

const onHash = (listener: () => void) => (window.addEventListener("hashchange", listener), () => window.removeEventListener("hashchange", listener));
/** Whether `chat`, a schedule's, is open in Scheduled. */
export const useRunOpen = (chat: string): boolean => useSyncExternalStore(onHash, () => runAt(window.location.hash) === chat);

/** A row's one mark, no words [D173]: spinner, what waits on you (`glyphOf`), blue dot, grey dot, or nothing. `label` names it. */
export function RowMark({ mark, label, row }: { mark: Mark; label: string; row?: SessionRow }) {
  switch (mark) {
    case "working":
      return (
        <span role="status" aria-label={label} className={SLOT}>
          <span className="inline-flex motion-safe:animate-row-spin will-change-transform">
            <SidebarWorking className="size-icon-md text-marker-foreground" />
          </span>
        </span>
      );
    case "needs":
    case "amber":
      return (
        <span role="img" aria-label={label} className={SLOT}>
          {glyphOf(mark, row)}
        </span>
      );
    case "unread":
      return (
        <span className={SLOT}>
          <StateDot tone="unread" label={label} />
        </span>
      );
    case "background":
      return (
        <span role="img" aria-label={label} className={SLOT}>
          <StateDot />
        </span>
      );
    default:
      return null;
  }
}

// Ten playful hues, one per project by its name's hash [D283], or the one picked in its settings.
export const TAGS = ["bg-tile-coral", "bg-tile-mint", "bg-tile-sunflower", "bg-tile-violet", "bg-tile-sky", "bg-tile-tangerine", "bg-tile-lime", "bg-tile-pink", "bg-tile-periwinkle", "bg-tile-rose"];

/** A project's colour, its place in `TAGS`: the one picked in its settings, else its name's (the window's tint, frame-ground). */
export const tintOf = sharedTint;

// Every badge's one square and corners, initials or logo, so none is wider than another [D62].
const BADGE = "shrink-0 overflow-hidden rounded-badge";

/**
 * A row's badge: its project's logo when Rust found one in its folder (the list's `logo`, sent as soon as it's found), else
 * its initials in its colour, `colour` (picked, `tintOf`), else its name's; an icon picked in its settings comes first.
 * `size` is its square and its initials' size, larger in the strip [D811].
 */
export function ProjectBadge({ id, name, icon, colour, size = "size-icon-md text-badge" }: { id?: string; name: string | null; icon?: string | null; colour?: number | null; size?: string }) {
  const logo = useProjectLogo(id);
  // An image that won't load, its file gone: drawn as with no icon.
  const [broken, setBroken] = useState<string>();
  // Picked in its settings (Rust's projects/icon.rs): `emoji:<it>` or `image:<file>`.
  const [kind, value = ""] = icon && name !== null && icon !== broken ? [icon.slice(0, icon.indexOf(":")), icon.slice(icon.indexOf(":") + 1)] : [];
  if (kind === "image")
    return <img aria-hidden alt="" src={`/project-icon/${encodeURIComponent(id ?? "")}/${encodeURIComponent(value)}`} onError={() => setBroken(icon!)} className={cx(BADGE, size, "object-cover")} />;
  if (kind === "emoji")
    return (
      <span aria-hidden className={cx(BADGE, size, "flex items-center justify-center bg-fill")}>
        {/* Its own size, as `size`'s is the initials': the glyph fills the badge. */}
        <span className="text-base leading-none">{value}</span>
      </span>
    );
  if (logo && name !== null && logo !== broken)
    return <img aria-hidden alt="" src={`/project-icon/${encodeURIComponent(id!)}?at=${encodeURIComponent(logo)}`} onError={() => setBroken(logo)} className={cx(BADGE, size, "object-cover")} />;
  return (
    <span aria-hidden className={cx(BADGE, size, "flex items-center justify-center font-bold", name === null ? "bg-fill text-marker-foreground" : cx("text-tile-ink", TAGS[colour ?? hueOf(name, TAGS.length)]))}>
      {name === null ? <Comment className="size-icon-xs" /> : projectInitials(name)}
    </span>
  );
}

/** How long a pointer rests on a row before its card shows; on to the next row it shows at once. */
const CARD_DELAY_MS = 300;
const CARD_LINE = "flex min-h-6 min-w-0 items-center gap-2 text-label text-strip-foreground";

/**
 * A sidebar row's and Chat tab's one trailing mark [D63]: a spinner while it (or its workers/subagents) runs,
 * a glyph when it needs you (`glyphOf`), a small blue dot for a new reply (and with no row), a small grey dot for
 * background processes or monitorings when nothing else is happening, or nothing. `label` names it.
 */
export function SidebarMark({ mark, label, row }: { mark: Mark; label: string; row?: SessionRow }) {
  if (mark === "working")
    return (
      <span role="status" aria-label={label} className={ROW_SLOT}>
        <span className="inline-flex motion-safe:animate-row-spin will-change-transform">
          <SidebarSpinner className="size-icon-sm text-foreground" />
        </span>
      </span>
    );
  if (mark === "needs" || mark === "amber" || mark === "unread")
    return (
      <span role="img" aria-label={label} className={ROW_SLOT}>
        {!row || mark === "unread" ? <span className="size-1.5 rounded-capsule bg-link" /> : glyphOf(mark, row)}
      </span>
    );
  if (mark === "background")
    return (
      <span className={ROW_SLOT}>
        <span role="img" aria-label={label} className="size-1.5 rounded-capsule bg-muted-foreground" />
      </span>
    );
  return null;
}

/**
 * What waits on you, each its own glyph, so none is told by colour alone: a question a yellow question mark, an approval a
 * yellow raised hand, a failure a red exclamation, a usage limit a grey clock. Red is a failure's only.
 */
function glyphOf(mark: Mark, row?: SessionRow) {
  const glyph = row ? markGlyph(mark, row) : mark === "amber" ? "failed" : "question";
  if (glyph === "limit") return <SidebarClock className="size-icon-md text-muted-foreground" />;
  // Turned over, its ring's i reads as an exclamation.
  if (glyph === "failed") return <SidebarError className="size-icon-md rotate-180 text-destructive" />;
  return glyph === "approval" ? <HandRaised className="size-icon-md text-group-yellow" /> : <SidebarQuestion className="size-icon-md text-group-yellow" />;
}

export const ROW_SLOT = "flex h-5 w-5.25 shrink-0 items-center justify-center";
/** A row `depth` steps into a space's list (a group's chats one): its start (theme.css), its fill still the list's width. */
export const stepIn = (depth: number) => ({ "data-step-in": depth || undefined });
/** A row's Pin, or Unpin once pinned, over its end: a chat's, a folder's, a project's. */
export function PinAction({ pinned, onClick }: { pinned: boolean; onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<RowAction thread aria-label={pinned ? "Unpin" : "Pin"} onClick={onClick} />}>{pinned ? <Unpin /> : <Pin />}</TooltipTrigger>
      <TooltipContent side="bottom">{pinned ? "Unpin" : "Pin"}</TooltipContent>
    </Tooltip>
  );
}

// Hovered or focused, a row's mark gives way to its actions over its end, the title making room for them.
export const HIDE_ON_HOVER = "group-hover/row:hidden group-has-focus-visible/row:hidden group-has-data-popup-open/row:hidden";
// A session row's menu and Archive, two 22 squares 6 apart, 8 from the end [D302] (iKtFT).
const ROOM_FOR_THREAD = "group-hover/row:pe-16 group-has-focus-visible/row:pe-16 group-has-data-popup-open/row:pe-16";

/**
 * A session on one line [D31]: with `badged` (the one list) its project's badge first, or without one the chat
 * badge View's menu shows; `indent`, the steps it sits in (stepIn); then its title and its mark. Resting on
 * it, or focusing it, opens a card beside the sidebar with the title, the mark in plain words and the project. The row you
 * are looking at (`active`) draws its thread's mark (`useMark`), its title bold. Hovered or keyboard-focused, its menu (Pin is in it) then
 * Archive show over its end, in place of the mark (iKtFT); right-click opens the same menu. A live row drags (ROW_DRAG).
 */
export const SessionRowItem = memo(function SessionRowItem({
  row,
  project,
  active: inFront,
  badged = false,
  indent = 0,
  offline = false,
  picked = false,
  menu,
  onOpen,
  onClick,
  onRename,
  keycap,
}: {
  row: SessionRow;
  project: Project | undefined;
  active: boolean;
  badged?: boolean;
  /** Steps in, under its group's name. */
  indent?: number;
  /** The daemon is gone: the mark is its last known one, dimmed. */
  offline?: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  /** One of several picked with ⌘- or Shift-click [D185]. */
  picked?: boolean;
  /** Its menu, in place of the live row's (an archived row's Restore and Delete). */
  menu?: ReactNode;
  /** A click with its keys, in place of opening it. */
  onClick?: (event: MouseEvent, row: SessionRow) => void;
  /** ⌘ held: its ⌘1–9, in the mark's slot. */
  keycap?: string | undefined;
}) {
  const runOpen = useRunOpen(row.id);
  const active = inFront || runOpen;
  const mark = useMark(row, active);
  const words = useStatusWords(row);
  const scheduled = useScheduledRun(row.id);
  // Open in another window: its mark says so, and a click brings that window forward (windows/windows.ts).
  const elsewhere = useElsewhere().has(row.id);
  const title = row.title || SIDEBAR_WORDS.untitled;
  // Archived rows bring their own menu (Restore, Delete), and no menu button or Archive.
  const live = !menu && !row.archived;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<li data-row-id={row.id} draggable={live} onDragStart={(event) => {
              event.dataTransfer.setData(ROW_DRAG, row.id);
              held.id = row.id;
            }} className="group/row relative" />}
      >
        <Tooltip>
          <TooltipTrigger
            delay={CARD_DELAY_MS}
            render={
              <NavRow
                aria-current={active ? "page" : undefined}
                data-picked={picked || undefined}
                className={cx("pe-1.5 data-picked:bg-picked data-picked:group-hover/row:bg-picked data-picked:group-has-data-popup-open/row:bg-picked data-picked:text-foreground", live && ROOM_FOR_THREAD)}
                {...stepIn(indent)}
                onClick={(event) => {
                  if (onClick) onClick(event, row);
                  else onOpen(row.id);
                }}
              />
            }
          >
            {/* A chat with no project: the OpenAI SDK Chat icon, as its tab [D218 D214]. */}
            {badged && (project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat aria-hidden className="size-icon-md shrink-0" />)}
            {/* A pinned chat in its project's list, under its pin (iKtFT). */}
            {!badged && row.pinned && <Pin aria-hidden className="size-icon-md shrink-0 text-muted-foreground" />}
            {/* A schedule's run: its Clock where a pinned row has its pin. */}
            {!badged && !row.pinned && scheduled && <PAGES.scheduled.icon aria-hidden className={cx("size-icon-md shrink-0", PAGES.scheduled.ink)} />}
            <span className={cx("min-w-0 flex-1 truncate", Boolean(row.archived) && "text-marker-foreground")}>{title}</span>
            {/* On Archive's square, so the actions take the mark's place [D302]. */}
            <span className={cx("flex shrink-0 empty:hidden", live && cx("me-0.5", HIDE_ON_HOVER), offline && "opacity-disabled")}>
              {keycap ? (
                <span className={cx(ROW_SLOT, "text-2xs text-faint-foreground")}>{keycap}</span>
              ) : elsewhere ? (
                <span role="img" aria-label="Open in another window" className={cx(ROW_SLOT, "text-muted-foreground")}>
                  <PictureInPicture className="size-icon-sm" />
                </span>
              ) : row.snoozed && !mark ? (
                // Snoozed, it keeps its place in a space, with this.
                <span role="img" aria-label={snoozedWords(row.snoozed)} className={cx(ROW_SLOT, "text-faint-foreground")}>
                  <Clock className="size-icon-sm" />
                </span>
              ) : (
                <SidebarMark mark={mark} label={words ?? ""} row={row} />
              )}
            </span>
          </TooltipTrigger>
          <BaseTooltip.Portal>
            <RowCard row={row} project={project} title={title} words={words} />
          </BaseTooltip.Portal>
        </Tooltip>
        {live && (
          <RowActionsSlot thread>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger render={<RowAction thread aria-label={`${title} actions`} />}>
                <DotsHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <RowMenu row={row} project={project} menu={menu} onRename={onRename} />
              </DropdownMenuContent>
            </DropdownMenu>
            <ArchiveRowAction row={row} />
          </RowActionsSlot>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <RowMenu row={row} project={project} menu={menu} onRename={onRename} />
      </ContextMenuContent>
    </ContextMenu>
  );
});

/** Whether a chat's row is pointed at, focused, dragged or has its menu open, so it can't be made again. */
const inUse = (id: string) =>
  [...document.querySelectorAll(`li[data-row-id="${CSS.escape(id)}"]`)].some((row) => row === grab.el || row.matches(":hover, :focus-within, [data-popup-open], :has([data-popup-open])"));

/**
 * A list's chats and folders, each keyed by its id. For a row that comes up past others React takes out and puts back
 * every one it passed, all drawn anew; a chat that comes up past many is made again instead, unless it's in use.
 */
export function Rows({ children }: { children: ReactElement[] }) {
  const last = useRef({ at: new Map<string, number>(), made: new Map<string, number>() }).current;
  const ids = children.map((each) => String(each.key));
  // What React would move: those now after one they were before.
  let [most, passed] = [-1, 0];
  for (const id of ids) {
    const was = last.at.get(id) ?? most;
    if (was < most) passed++;
    else most = was;
  }
  // Those that came up instead.
  const up: string[] = [];
  if (passed) {
    let least = Infinity;
    for (const id of ids.toReversed()) {
      const was = last.at.get(id) ?? least;
      if (was > least) up.push(id);
      else least = was;
    }
  }
  const again = up.length * 4 <= passed ? up.filter((id) => !inUse(id)) : [];
  for (const id of again) last.made.set(id, (last.made.get(id) ?? 0) + 1);
  // Scrolled down, the list stays there and its rows slide past, as when all were put back: the browser would hold them still.
  // Before any layout effect, as one may lay the list out.
  useInsertionEffect(() => {
    const list = again.length && document.querySelector(`li[data-row-id="${CSS.escape(again[0]!)}"]`)?.closest<HTMLElement>("[data-space-list]");
    if (!list) return;
    list.toggleAttribute("data-unanchored", true);
    requestAnimationFrame(() => requestAnimationFrame(() => list.toggleAttribute("data-unanchored", false)));
  });
  last.at = new Map(ids.map((id, at) => [id, at]));
  return children.map((each, at) => (each.type === SessionRowItem && last.made.has(ids[at]!) ? cloneElement(each, { key: `${ids[at]}:${last.made.get(ids[at]!)}` }) : each));
}

function RowCard({ row, project, title, words }: { row: SessionRow; project: Project | undefined; title: string; words: string | null }) {
  const ask = row.mark === "needs" && row.ask;
  return (
    /* Past the row's own inset, clear of the sidebar's edge. */
    <BaseTooltip.Positioner
      side="right"
      align="start"
      sideOffset={() => spacingPx() * 4}
      className="z-popup"
    >
      <BaseTooltip.Popup className={cx("pointer-events-none flex flex-col gap-2.5 rounded-surface border border-popover-edge bg-popover px-3.5 py-3 text-start text-sm text-foreground shadow-overlay backdrop-blur-popover popup-motion", ask ? "w-80" : "w-65")}>
        <p className="line-clamp-3 font-semibold wrap-anywhere">{title}</p>
        {words && (
          <div className={cx(CARD_LINE, row.mark && "-ms-0.5", ask && "text-sm")}>
            <RowMark mark={row.mark} label={words} row={row} />
            <span className={cx(row.mark && "-ms-0.5")}>{words}</span>
          </div>
        )}
        {ask && <AskWords ask={ask} />}
        <ModelLine row={row} className={cx(CARD_LINE, "text-sm")} />
        {project && (
          <>
            <div className="border-t border-border" />
            <div className={cx(CARD_LINE, "text-sm")}>
              <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />
              <span className="min-w-0 wrap-anywhere">{project.name}</span>
            </div>
          </>
        )}
      </BaseTooltip.Popup>
    </BaseTooltip.Positioner>
  );
}

function RowMenu({ row, project, menu, onRename }: { row: SessionRow; project: Project | undefined; menu?: ReactNode; onRename: (row: SessionRow) => void }) {
  return menu ?? <RowMenuItems row={row} project={project} onRename={() => onRename(row)} />;
}
