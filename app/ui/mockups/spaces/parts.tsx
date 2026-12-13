// Mockup only: the sidebar's column, header, switcher and foot (sidebar.tsx, space.tsx and bottom.tsx's markup, copied
// so their words and states can be set), and what the real sidebar has no part for yet: folders of chats, a space's
// project groups and badge row, its menus, a new space's empty list, and the composer's project list inside a space.
// Drawn with the kit; nothing is wired. Not the app.
import { type ReactNode, useEffect, useRef } from "react";
import { createPortal } from "react-dom";

import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, itemClasses, MenuRow } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/components/popover";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { SidebarPanel } from "../../src/components/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { ArrowRight, Chat, Check, ChevronUpDown, DotsHorizontal, ExternalLink, Folder, FolderPlus, Pencil, Plus, Settings, Stack, Trash, Tray, TrayFilled, X } from "../../src/icons";
import { SimpleSmile } from "../../src/icons/note";
import { PickerSearch } from "../../src/home/pills";
import { keysOf } from "../../src/shortcuts";
import { FootButton } from "../../src/sidebar/library";
import { Pins } from "../../src/sidebar/pins";
import { INBOX, SectionLabel, type Space, SpaceBadge, TopPill } from "../../src/sidebar/space";
import type { Project } from "../../../shared/rows";
import { ACTIVE, projectOf, ROWS } from "./fake";
import { badgeOf } from "./folders";

const noop = () => {};

/** The sidebar's column (AppSidebar's): the top pill, the pins, one space's slide (its header and list, or a page in
 *  its place), and the foot. `pull`: mid-swipe past the last space, the slide held back and the + ring armed. */
export function Column({ header, page = false, pull = false, foot, children }: { header?: ReactNode; page?: boolean; pull?: boolean; foot: ReactNode; children: ReactNode }) {
  const row = ROWS.find((each) => each.id === ACTIVE)!;
  return (
    <SidebarPanel>
      <div className="grid min-h-0 flex-1 grid-rows-1">
        <div className="sidebar-column col-start-1 row-start-1 flex min-h-0 min-w-0 flex-col gap-2.5">
          <TopPill active={ACTIVE} row={row} project={row.project ? projectOf(row.project) : undefined} onRename={noop} />
          <Pins active={ACTIVE} rows={ROWS} />
          <div className="relative -mx-4 flex min-h-0 flex-1 overflow-x-clip">
            <div data-space-active className={cx("flex h-full w-full shrink-0 flex-col gap-1.5", page ? "px-2.5" : "px-4", pull && "pulled")}>
              {header}
              {page ? children : <div className="scroll-edge-fade hide-scrollbar relative flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>}
            </div>
            {/* sidebar.tsx's edge and + ring, held where swipe.ts leaves them at the arming pull. */}
            <div aria-hidden className={cx("sidebar-new-edge", pull && "pulled-edge")} />
            <div aria-hidden data-armed={pull || undefined} className={cx("sidebar-new-band", pull && "pulled-band")}>
              <svg viewBox="0 0 28 28" fill="none" className="sidebar-new-svg">
                <circle cx="14" cy="14" r="12.25" className={cx("sidebar-new-arc", pull && "pulled-arc")} />
                <path d="M14 9.5v9M9.5 14h9" className="sidebar-new-cross" />
              </svg>
            </div>
          </div>
          {foot}
        </div>
      </div>
    </SidebarPanel>
  );
}

const nameOf = (space: Space) => space.project?.name ?? INBOX;

/** A space's header (SpaceHeader's markup): its badge and name, the switcher open when given, its "…" when given.
 *  `naming`: just made, its name in a field and selected, to type over. */
export function Header({ space, menu, menuOpen = false, switcher, naming = false }: { space: Space; menu?: ReactNode; menuOpen?: boolean; switcher?: ReactNode; naming?: boolean }) {
  const name = nameOf(space);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => void (naming && setTimeout(() => field.current?.select(), 300)), [naming]);
  if (naming)
    return (
      <div data-space-header className="flex min-h-nav-row shrink-0 items-center gap-2 rounded-control bg-fill ps-2 pe-1.5">
        <SpaceBadge space={space} />
        <input ref={field} defaultValue={name} spellCheck={false} aria-label="Name the space" className="h-full min-w-0 flex-1 bg-transparent text-xs font-semibold outline-none" />
      </div>
    );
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

/** A switcher row: a space, what's in it, lit if showing, a dot where something waits. */
export type SwitchRow = { space: Space; count: string; here?: boolean; dot?: boolean; key?: number };

/** The switcher's body (SpaceHeader's popover): its field, a row per space, New space. */
export function Switcher({ rows }: { rows: SwitchRow[] }) {
  const ctrl = keysOf("show-space")[0]!;
  return (
    <>
      <input autoFocus placeholder="Jump to a space" aria-label="Jump to a space" className="h-7.5 rounded-control bg-transparent px-2 text-xs outline-none placeholder:text-faint-foreground" />
      <span aria-hidden className="my-1 h-px bg-border" />
      {rows.map((each) => (
        <button
          key={each.space.id}
          type="button"
          className={cx("flex h-7.5 cursor-pointer items-center gap-2.25 rounded-menu-item px-2 text-xs hover:bg-fill focus-visible:focus-ring", each.here && "bg-fill-hover font-semibold")}
        >
          <SpaceBadge space={each.space} />
          <span className="min-w-0 truncate">{nameOf(each.space)}</span>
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

/** A foot icon: a space, lit when showing; a dot (a space's) or a count (the Inbox's) where something waits. */
export type FootIcon = { space: Space; pressed?: boolean; dot?: boolean; count?: number };
/** Mid-drag: what's held (a chat's title or a project's badge), over which space's icon, and what letting go does. */
export type Drag = { held: ReactNode; over: string; label: string };

/** The foot (SidebarBottom's markup): the Library, the spaces' icons, + New space. `fresh`: a space just made by +,
 *  its icon lit at the end where New project's was, the + gone as today. `plusTip`: the +'s tooltip shown. */
export function Foot({ icons, fresh, drag, plusTip = false }: { icons: FootIcon[]; fresh?: Space; drag?: Drag; plusTip?: boolean }) {
  return (
    <div className="-mx-2 flex h-7.5 shrink-0 items-center">
      <FootButton tip="Library" shortcut={keysOf("library")[0]}>
        <Stack />
      </FootButton>
      <span className="min-w-2.5 flex-1" />
      <div className="hide-scrollbar scroll-edge-fade-x flex h-7.5 min-w-0 items-center gap-0.75 overflow-x-auto">
        {icons.map((each) => {
          const name = nameOf(each.space);
          const over = drag?.over === each.space.id;
          return (
            <Tooltip key={each.space.id} open={over || undefined}>
              <TooltipTrigger render={<button type="button" aria-label={name} aria-pressed={Boolean(each.pressed)} data-drop={over ? "join" : undefined} className={cx("sidebar-space-icon", over && "drop-anchor")} />}>
                {each.space.project ? <SpaceBadge space={each.space} size="size-4.25 text-badge" /> : each.pressed ? <TrayFilled className="size-4.25" /> : <Tray className="size-4.25" />}
                {each.dot && <span aria-hidden className="sidebar-space-dot" />}
                {each.count ? <span className="sidebar-space-count">{each.count}</span> : null}
              </TooltipTrigger>
              <TooltipContent side="top">{over ? drag.label : name}</TooltipContent>
            </Tooltip>
          );
        })}
        {fresh && (
          <button type="button" aria-label={nameOf(fresh)} aria-pressed className="sidebar-space-icon">
            <SpaceBadge space={fresh} size="size-4.25 text-badge" />
          </button>
        )}
      </div>
      <span className="min-w-2.5 flex-1" />
      <Tooltip open={plusTip || undefined}>
        <TooltipTrigger render={<button type="button" aria-label="New space" data-hidden={fresh ? true : undefined} className="sidebar-foot-button sidebar-plus-btn" />}>
          <Plus />
        </TooltipTrigger>
        <TooltipContent side="top">New space</TooltipContent>
      </Tooltip>
      {/* What's held, lifted over the icon it would go to. */}
      {drag &&
        createPortal(
          <span className="drop-held pointer-events-none fixed z-popup flex max-w-48 items-center gap-1.5 rounded-control bg-popover px-2 py-1 text-xs shadow-overlay">{drag.held}</span>,
          document.body,
        )}
    </div>
  );
}

/** What a drag holds: a project's badge, or a loose chat's mark, and its name. */
export function HeldChat({ project, title }: { project?: Project; title: string }) {
  return (
    <>
      {project ? badgeOf(project) : <Chat aria-hidden className="size-icon-md shrink-0" />}
      <span className="truncate">{title}</span>
    </>
  );
}

/** The quiet row a list starts or ends with: New chat, Add project. */
export function QuietRow({ children }: { children: string }) {
  return (
    <NavRow className="shrink-0 text-faint-foreground">
      <Plus />
      {children}
    </NavRow>
  );
}

/** The list layout's filter: the space's projects as badges (one picked shows only its chats), then + Add project. */
export function BadgeRow({ projects }: { projects: Project[] }) {
  const button = "flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-control hover:bg-fill aria-pressed:bg-fill-active focus-visible:focus-ring";
  return (
    <div role="group" aria-label="Show one project's chats" className="flex shrink-0 items-center gap-0.5 px-1 pt-1 pb-1.5">
      {projects.map((each) => (
        <Tooltip key={each.id}>
          <TooltipTrigger render={<button type="button" aria-label={each.name} aria-pressed={false} className={button} />}>{badgeOf(each)}</TooltipTrigger>
          <TooltipContent side="bottom">Only {each.name}</TooltipContent>
        </Tooltip>
      ))}
      <Tooltip>
        <TooltipTrigger render={<button type="button" aria-label="Add project" className={cx(button, "text-faint-foreground hover:text-foreground svg:size-icon-sm")} />}>
          <Plus />
        </TooltipTrigger>
        <TooltipContent side="bottom">Add project</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** A space's "…": add a project, its own name, icon and tint, a window of its own, then Delete unless it's the only one. */
export function SpaceMenuItems({ only = false }: { only?: boolean }) {
  return (
    <>
      <DropdownMenuItem>
        <FolderPlus />
        Add a project…
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem>
        <Pencil />
        Rename space
      </DropdownMenuItem>
      <DropdownMenuItem>
        <SimpleSmile />
        Change icon and tint
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ExternalLink />
        Open in new window
      </DropdownMenuItem>
      {!only && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive">
            <Trash />
            Delete space…
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

/** A project group's "…", Move to another space open on the user's other spaces. */
export function ProjectMenuItems({ to }: { to: Project[] }) {
  return (
    <>
      <DropdownMenuItem>
        <Settings />
        Project settings
      </DropdownMenuItem>
      <DropdownMenuSub open>
        <DropdownMenuSubTrigger>
          <ArrowRight />
          Move to another space
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          {to.map((each) => (
            <DropdownMenuItem key={each.id}>
              {badgeOf(each)}
              {each.name}
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem>
            <Plus />
            New space
          </DropdownMenuItem>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <X />
        Remove from Brigadier
      </DropdownMenuItem>
    </>
  );
}

/** A new space's list while it holds nothing: its one next step, Add a project, with the projects in other spaces to
 *  move in (each saying where it is now), then a folder of the user's. */
export function EmptyNewSpace({ from }: { from: { project: Project; space: string }[] }) {
  return (
    <div className="flex flex-col gap-px">
      <SectionLabel>Add a project</SectionLabel>
      {from.map(({ project, space }) => (
        <NavRow key={project.id}>
          {badgeOf(project)}
          <span className="min-w-0 flex-1 truncate">{project.name}</span>
          <span className="shrink-0 text-2xs text-faint-foreground">from {space}</span>
        </NavRow>
      ))}
      <NavRow className="text-muted-foreground">
        <Folder />
        Choose a folder…
      </NavRow>
      <p role="status" className="px-2 pt-1.5 text-2xs text-faint-foreground">Or just start a chat on the right: it stays here, no project needed.</p>
    </div>
  );
}

/** A one-time hint under the list's first row, where the sidebar's quiet lines go (EmptySpace's), with ✕. */
export function Hint({ children }: { children: string }) {
  return (
    <div role="status" className="flex shrink-0 items-start gap-1 ps-2 pe-0.5 pt-0.5 pb-1.5">
      <p className="min-w-0 flex-1 pt-0.5 text-2xs text-faint-foreground">{children}</p>
      <TooltipIconButton tooltip="Dismiss" size="icon-xs" className="text-faint-foreground">
        <X />
      </TooltipIconButton>
    </div>
  );
}

/** The composer's project pill open inside a space (WherePicker's Project column, its rows): a search, this space's
 *  projects with the last used ticked, No project, Add a project…. Anchored to the real pill once it's drawn. */
export function SpaceProjectSheet({ projects, picked }: { projects: Project[]; picked: string }) {
  const anchor = useRef<HTMLElement | null>(null);
  const pill = () => (anchor.current ??= document.querySelector<HTMLElement>('[aria-label^="Where:"]'));
  const row = (content: ReactNode, selected = false) => (
    <button type="button" role="option" aria-selected={selected} className={cx(itemClasses, "w-full text-start hover:bg-fill")}>
      {content}
    </button>
  );
  return (
    <Popover open>
      <PopoverContent anchor={pill} side="bottom" align="start" padded={false} className="flex max-w-full">
        <div role="group" aria-label="Project" className="flex w-64 flex-col p-1">
          <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">Project in Work</p>
          <PickerSearch list="space-projects" label="Search projects" value="" onChange={noop} />
          <div id="space-projects" role="listbox" aria-label="Projects">
            {projects.map((each) => (
              <span key={each.id} className="contents">
                {row(<MenuRow icon={badgeOf(each)} title={each.name} hint={each.id === picked && <Check aria-hidden />} />, each.id === picked)}
              </span>
            ))}
          </div>
          <div className="mt-1 border-t border-divider pt-1">
            {row(<MenuRow icon={<Chat />} title="No project" />)}
            {row(<MenuRow icon={<Plus />} title="Add a project…" />)}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** What the drawing shows, at the window's foot. */
export function Caption({ children }: { children: string }) {
  return <p className="pointer-events-none fixed inset-x-0 bottom-1 z-popup text-center text-2xs text-quiet-foreground">{children}</p>;
}
