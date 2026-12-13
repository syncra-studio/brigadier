// Mockup only: the sidebar's column, header, switcher and foot (sidebar.tsx, space.tsx and bottom.tsx's markup, copied
// so their words and states can be set), and what the real sidebar has no part for yet: folders of sessions, a space's
// project groups, the menus of a space of several, and New space as a form. Drawn with the kit; nothing is wired. Not the app.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { CheckboxMark } from "../../src/components/checkbox";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { Kbd } from "../../src/components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/components/popover";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { SidebarPanel } from "../../src/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { ArrowRight, Check, ChevronDown, ChevronLeft, ChevronUpDown, DotsHorizontal, ExternalLink, Folder, FolderOpen, FolderPlus, Pencil, Plus, Settings, Stack, Tray, TrayFilled, X } from "../../src/icons";
import { SimpleSmile, SquarePlus } from "../../src/icons/note";
import { IconPicker } from "../../src/projects/icon-picker";
import { ColourDots } from "../../src/projects/next-space";
import { keysOf } from "../../src/shortcuts";
import { FootButton } from "../../src/sidebar/library";
import { Pins } from "../../src/sidebar/pins";
import { HIDE_ON_HOVER, ProjectBadge, SessionRowItem } from "../../src/sidebar/row";
import { INBOX, type Space, SpaceBadge, TopPill } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import type { Project } from "../../../shared/rows";
import { PROJECTS, projectOf, ROWS, rowsIn } from "./fake";

const noop = () => {};
const ACTIVE = "s1";

/** The sidebar's column (AppSidebar's): the top pill, the pins, one space's slide (its header and list, or a page in
 *  its place), and the foot. */
export function Column({ header, page = false, foot, children }: { header?: ReactNode; page?: boolean; foot: ReactNode; children: ReactNode }) {
  const row = ROWS.find((each) => each.id === ACTIVE)!;
  return (
    <SidebarPanel>
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div className="sidebar-column col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5">
          <TopPill active={ACTIVE} row={row} project={projectOf(row.project!)} onRename={noop} />
          <Pins active={ACTIVE} rows={ROWS} />
          <div className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip">
            <div data-space-active className={cx("flex h-full w-full shrink-0 flex-col gap-1.5", page ? "px-2.5" : "px-4")}>
              {header}
              {page ? children : <div className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>}
            </div>
          </div>
          {foot}
        </div>
      </div>
    </SidebarPanel>
  );
}

/** A space's header (SpaceHeader's markup): its badge and name, the switcher open when given, its "…" when given. */
export function Header({ space, menu, menuOpen = false, switcher }: { space: Space; menu?: ReactNode; menuOpen?: boolean; switcher?: ReactNode }) {
  const name = space.project?.name ?? INBOX;
  return (
    <div data-space-header className="group/row relative shrink-0">
      <Popover open={switcher ? true : undefined}>
        <PopoverTrigger render={<NavRow className={cx("aria-expanded:bg-fill", Boolean(menu) && "pe-8")} />}>
          <SpaceBadge space={space} />
          <span className="min-w-0 truncate text-xs font-semibold">{name}</span>
          <ChevronUpDown className="size-icon-xs! text-faint-foreground opacity-0 transition-opacity group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 group-has-aria-expanded/row:opacity-100" />
        </PopoverTrigger>
        {switcher && (
          <PopoverContent side="bottom" align="start" padded={false} className="flex w-67 flex-col p-1.5">
            {switcher}
          </PopoverContent>
        )}
      </Popover>
      {menu && (
        <RowActionsSlot thread className="end-1">
          <DropdownMenu modal={false} open={menuOpen || undefined}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${name} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      )}
    </div>
  );
}

/** A switcher row: a space, or a project under its space (`under`). */
export type SwitchRow = { space: Space; count: string; under?: boolean; here?: boolean; dot?: boolean; key?: number };

/** The switcher's body (SpaceHeader's popover): its field, a row per space, New space. */
export function Switcher({ placeholder, rows }: { placeholder: string; rows: SwitchRow[] }) {
  const ctrl = keysOf("show-space")[0]!;
  return (
    <>
      <input autoFocus placeholder={placeholder} aria-label={placeholder} className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground" />
      <span aria-hidden className="my-1 h-px bg-border" />
      {rows.map((each) => (
        <button
          key={each.space.id}
          type="button"
          className={cx("flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs hover:bg-fill focus-visible:focus-ring", each.here && "bg-fill-hover font-semibold", each.under && "ps-7.5 text-muted-foreground")}
        >
          <SpaceBadge space={each.space} />
          <span className="min-w-0 truncate">{each.space.project?.name ?? INBOX}</span>
          <span className="shrink-0 text-2xs text-faint-foreground">{each.count}</span>
          <span className="flex-1" />
          {each.here ? <Check className="size-icon-xs shrink-0" /> : each.dot && <span className="size-1.5 shrink-0 rounded-capsule bg-link" />}
          {each.key !== undefined && <span className="shrink-0 text-2xs text-quiet-foreground">{ctrl.replace("1–9", String(each.key))}</span>}
        </button>
      ))}
      <span aria-hidden className="my-1 h-px bg-border" />
      <button type="button" className="flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring">
        <Plus className="size-icon-sm" />
        New space
      </button>
    </>
  );
}

/** A foot icon: a space, lit when showing; a dot (a project's) or a count (the Inbox's) where something waits. */
export type FootIcon = { space: Space; pressed?: boolean; dot?: boolean; count?: number };

/** The foot (SidebarBottom's markup): the Library, the spaces' icons, +. `newTint`: the New space page is open, its
 *  icon at the end. `drag`: one icon lifted and held over another, ringed, with what letting go does. */
export function Foot({ icons, newTint, drag }: { icons: FootIcon[]; newTint?: number; drag?: { held: string; over: string; label: string } }) {
  const target = useRef<HTMLButtonElement>(null);
  const [at, setAt] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (drag) setAt(target.current!.getBoundingClientRect());
  }, []);
  const held = drag && icons.find((each) => each.space.id === drag.held)!.space;
  return (
    <div className="-mx-2 flex h-7.5 shrink-0 items-center">
      <FootButton tip="Library" shortcut={keysOf("library")[0]}>
        <Stack />
      </FootButton>
      <span className="min-w-2.5 flex-1" />
      <div className="hide-scrollbar scroll-edge-fade-x flex h-7.5 min-w-0 items-center gap-0.75 overflow-x-auto">
        {icons.map((each) => {
          const name = each.space.project?.name ?? INBOX;
          const over = drag?.over === each.space.id;
          return (
            <Tooltip key={each.space.id} open={over || undefined}>
              <TooltipTrigger
                render={
                  <button
                    ref={over ? target : undefined}
                    type="button"
                    aria-label={name}
                    aria-pressed={Boolean(each.pressed)}
                    data-drop={over ? "join" : undefined}
                    className={cx("sidebar-space-icon", drag?.held === each.space.id && "opacity-30")}
                  />
                }
              >
                {each.space.project ? <SpaceBadge space={each.space} size="size-4.25 text-badge" /> : each.pressed ? <TrayFilled className="size-4.25" /> : <Tray className="size-4.25" />}
                {each.dot && <span aria-hidden className="sidebar-space-dot" />}
                {each.count ? <span className="sidebar-space-count">{each.count}</span> : null}
              </TooltipTrigger>
              <TooltipContent side="top">{over ? drag.label : name}</TooltipContent>
            </Tooltip>
          );
        })}
        {newTint !== undefined && (
          <button type="button" aria-label="New space" aria-pressed className="sidebar-space-icon">
            <ProjectBadge name="N" colour={newTint} size="size-4.25 text-badge" />
          </button>
        )}
      </div>
      <span className="min-w-2.5 flex-1" />
      <FootButton tip="New space" data-hidden={newTint !== undefined || undefined} className="sidebar-plus-btn">
        <Plus />
      </FootButton>
      {/* The held icon, a little larger and lifted, over the one it would join. */}
      {held &&
        at &&
        createPortal(
          <span className="pointer-events-none fixed z-popup rounded-badge shadow-overlay" style={{ left: at.left + at.width / 2 - 6, top: at.top + at.height / 2 - 14 }}>
            <SpaceBadge space={held} size="size-5 text-badge" />
          </span>,
          document.body,
        )}
    </div>
  );
}

/** A folder's or a closed group's mark: something in it waits on you, the switcher's blue dot. */
function Waiting() {
  return (
    <span className="flex h-5 w-5.25 shrink-0 items-center justify-center">
      <span className="size-1.5 rounded-capsule bg-link" />
    </span>
  );
}

/** Pointed at, a folder's or group's chevron: down open, right closed. */
function Chevron({ open }: { open: boolean }) {
  return (
    <ChevronDown
      className={cx(
        "size-icon-xs! text-faint-foreground opacity-0 transition-all group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 motion-reduce:transition-none",
        !open && "-rotate-90",
      )}
    />
  );
}

/** A session's row, the real one; `indent` under a folder, `badged` with its project's badge. */
export function Row({ row, badged = false, indent = false }: { row: SessionRow; badged?: boolean; indent?: boolean }) {
  return <SessionRowItem row={row} project={row.project ? projectOf(row.project) : undefined} active={row.id === ACTIVE} badged={badged} indent={indent} onOpen={noop} onRename={noop} />;
}

/** A folder of sessions: a row with its icon and name; open, its sessions under it a step in; closed, only what runs,
 *  and a dot where something in it waits on you. */
export function FolderRow({ name, open, rows, badged = false }: { name: string; open: boolean; rows: SessionRow[]; badged?: boolean }) {
  const shown = open ? rows : rows.filter((each) => each.mark === "working");
  const waiting = !open && rows.some((each) => each.id !== ACTIVE && (each.mark === "needs" || each.mark === "amber" || each.mark === "unread"));
  return (
    <li className="flex flex-col gap-px">
      <div className="group/row relative">
        <NavRow aria-expanded={open}>
          {open ? <FolderOpen className="text-muted-foreground" /> : <Folder className="text-muted-foreground" />}
          <span className="min-w-0 truncate">{name}</span>
          <Chevron open={open} />
          <span className="flex-1" />
          {waiting && <span className="me-0.5 flex shrink-0"><Waiting /></span>}
        </NavRow>
      </div>
      {shown.length > 0 && (
        <ul className="flex flex-col gap-px">
          {shown.map((each) => (
            <Row key={each.id} row={each} badged={badged} indent />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A project's group in a space of several: its header (badge, name, how many, and pointed at, + and "…"), then its
 *  sessions; closed, only what runs, and a dot where something waits. `badge` and `name` stand in for a project's. */
export function Group({ project, badge, name, open, menu, menuOpen = false, children }: { project?: Project; badge?: ReactNode; name?: string; open: boolean; menu?: ReactNode; menuOpen?: boolean; children?: ReactNode }) {
  const rows = rowsIn(project?.id ?? null);
  const title = name ?? project!.name;
  const waiting = !open && rows.some((each) => each.id !== ACTIVE && (each.mark === "needs" || each.mark === "amber" || each.mark === "unread"));
  return (
    <section className="flex flex-col gap-px">
      <div className="group/row relative">
        <NavRow aria-expanded={open} className="group-hover/row:pe-15 group-has-data-popup-open/row:pe-15 group-has-focus-visible/row:pe-15">
          {badge ?? <ProjectBadge id={project!.id} name={project!.name} icon={project!.icon} colour={project!.colour} />}
          <span className="min-w-0 truncate text-xs font-semibold">{title}</span>
          <Chevron open={open} />
          <span className="flex-1" />
          <span className={cx("me-0.5 flex shrink-0 items-center gap-1", HIDE_ON_HOVER)}>
            <span className="text-2xs text-faint-foreground">{rows.length}</span>
            {waiting && <Waiting />}
          </span>
        </NavRow>
        <RowActionsSlot thread className="end-1">
          <Tooltip>
            <TooltipTrigger render={<RowAction thread aria-label={`New session in ${title}`} />}>
              <Plus />
            </TooltipTrigger>
            <TooltipContent side="bottom">New session in {title}</TooltipContent>
          </Tooltip>
          <DropdownMenu modal={false} open={menuOpen || undefined}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`${title} actions`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">{menu}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </div>
      {children && <ul className="flex flex-col gap-px">{children}</ul>}
    </section>
  );
}

/** The New session row a list starts or ends with. */
export function NewSessionRow() {
  return (
    <NavRow className="shrink-0 text-faint-foreground">
      <Plus />
      New session
    </NavRow>
  );
}

/** A space of several's "…": its own actions, then Remove. */
export function SpaceMenuItems({ name }: { name: string }) {
  return (
    <>
      <DropdownMenuItem>
        <Plus />
        New session
      </DropdownMenuItem>
      <DropdownMenuItem>
        <FolderPlus />
        Add a project to {name}…
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem>
        <Pencil />
        Rename space
      </DropdownMenuItem>
      <DropdownMenuItem>
        <SimpleSmile />
        Change icon
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ExternalLink />
        Open in new window
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <X />
        Remove space
      </DropdownMenuItem>
    </>
  );
}

/** A project group's "…", Move to space open on its spaces. */
export function GroupMenuItems({ to }: { to: Space[] }) {
  return (
    <>
      <DropdownMenuItem>
        <Settings />
        Project settings
      </DropdownMenuItem>
      <DropdownMenuSub open>
        <DropdownMenuSubTrigger>
          <ArrowRight />
          Move to space
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {to.map((each) => (
            <DropdownMenuItem key={each.id}>
              <SpaceBadge space={each} />
              {each.project!.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem>
            <Plus />
            New space
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem>
        <SquarePlus />
        Make its own space
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <X />
        Remove project
      </DropdownMenuItem>
    </>
  );
}

/** C's New space, a small page in the list's place (as New project's): its name, icon and colour, the projects it
 *  shows ticked, Create space. */
export function NewSpaceForm({ tint, onTint, ticked }: { tint: number; onTint: (tint: number) => void; ticked: string[] }) {
  const [name, setName] = useState("");
  const [picked, setPicked] = useState(() => new Set(ticked));
  const toggle = (id: string) => setPicked((was) => (was.has(id) ? new Set([...was].filter((each) => each !== id)) : new Set([...was, id])));
  return (
    <div className="flex h-full min-h-0 flex-col gap-2">
      <div className="flex h-nav-row shrink-0 items-center gap-2 pe-0.5">
        <TooltipIconButton tooltip="Back" shortcut="esc" tabIndex={-1} className="-me-1">
          <ChevronLeft />
        </TooltipIconButton>
        <IconPicker id="new-space" name={name || "Work"} colour={tint} hideColours onChange={noop} />
        <input
          autoFocus
          value={name}
          spellCheck={false}
          placeholder="Work"
          aria-label="Name the space"
          onChange={(event) => setName(event.target.value)}
          className="h-full min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none placeholder:text-faint-foreground"
        />
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 px-2 pb-1">
        <p className="text-2xs font-semibold text-faint-foreground">Colour</p>
        <ColourDots value={tint} onPick={onTint} />
      </div>
      <p className="px-2 text-2xs font-semibold text-faint-foreground">Projects</p>
      <ul className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-col gap-px overflow-y-auto">
        {PROJECTS.map((each) => (
          <li key={each.id}>
            <NavRow aria-pressed={picked.has(each.id)} onClick={() => toggle(each.id)}>
              <CheckboxMark checked={picked.has(each.id)} />
              <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
              <span className="min-w-0 flex-1 truncate">{each.name}</span>
              <span className="shrink-0 text-2xs text-faint-foreground">{rowsIn(each.id).length}</span>
            </NavRow>
          </li>
        ))}
      </ul>
      <button type="button" disabled={picked.size === 0} className="new-project-go mx-2 mt-1 flex h-7.5 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-capsule text-xs font-semibold">
        Create space
        <Kbd>↵</Kbd>
      </button>
    </div>
  );
}

/** Which model the drawing is, at the window's foot. */
export function Caption({ children }: { children: string }) {
  return <p className="pointer-events-none fixed inset-x-0 bottom-1 z-popup text-center text-2xs text-quiet-foreground">{children}</p>;
}
