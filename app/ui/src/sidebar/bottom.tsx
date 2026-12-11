import { type ComponentProps, type ReactNode, useEffect, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Archive, FolderPlus, Plus, X } from "../icons";
import { Globe, Terminal } from "../icons/thread";
import { Stack, StickyNote } from "../icons/tab";
import { openAddProject } from "../projects/store";
import { newId } from "../session/store";
import { openSettings } from "../settings/shell";
import { openTab } from "../shell/tab-store";
import { keysOf, matches } from "../shortcuts";
import { StripFoot } from "./foot";
import { type Space, SpaceBadge } from "./space";
import { attentionOf } from "../../../shared/rows";

/*
 * The sidebar's foot (oRRjI, erUtr, aE7YA): the Library, every space's icon, and the plus menu. Until the Library page
 * exists, its icon opens what the old foot had: Archive, then Settings, Feedback, Keep awake, Usage and updates (kgdsG).
 */

/** A 28 foot button with its tip; pressed, it gives a little (sidebar-foot-button). */
function FootButton({ tip, shortcut, ...props }: ComponentProps<"button"> & { tip: string; shortcut?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={tip} className="sidebar-foot-button" {...props} />} />
      <TooltipContent side="top">
        {tip}
        {shortcut && <span className="ms-2 text-faint-foreground">{shortcut}</span>}
      </TooltipContent>
    </Tooltip>
  );
}

/** The Library: for now Archive and the old foot's buttons, Settings' gear among them; ⇧⌘L opens it. */
function Library({ off }: { off: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (off || !matches(event, "library")) return;
      event.preventDefault();
      setOpen((now) => !now);
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [off]);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<FootButton tip="Library" shortcut={keysOf("library")[0]} />}>
        <Stack />
      </PopoverTrigger>
      <PopoverContent side="top" align="start" padded={false} className="flex flex-col gap-1 p-1.5">
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            openSettings("archived");
          }}
          className="flex h-7.5 cursor-pointer items-center gap-2 rounded-menu-item px-2 text-sm hover:bg-fill focus-visible:focus-ring"
        >
          <Archive className="size-icon-md text-muted-foreground" />
          Archive
        </button>
        <StripFoot row onPick={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** Each space's icon, the one showing pressed; a blue dot where something waits on you (erUtr). */
function SpaceIcons({ spaces, current, active, onSpace }: { spaces: Space[]; current: string; active: string | null; onSpace: (id: string) => void }) {
  return (
    <div className="hide-scrollbar flex min-w-0 items-center gap-0.75 overflow-x-auto">
      {spaces.map((each) => (
        <Tooltip key={each.id}>
          <TooltipTrigger
            render={<button type="button" aria-label={each.project?.name ?? "All sessions"} aria-pressed={each.id === current} className="sidebar-space-icon" onClick={() => onSpace(each.id)} />}
          >
            <SpaceBadge space={each} size="size-4.25 text-badge" />
            {each.id !== current && attentionOf(each.rows, active) && <span aria-hidden className="sidebar-space-dot" />}
          </TooltipTrigger>
          <TooltipContent side="top">{each.project?.name ?? "All sessions"}</TooltipContent>
        </Tooltip>
      ))}
    </div>
  );
}

/** + : what to make, each with its keys (aE7YA); open, it turns to ✕. `owner`, where new tabs go. */
function PlusMenu({ owner, onNewSession }: { owner: string; onNewSession: () => void }) {
  const [open, setOpen] = useState(false);
  const item = (label: string, icon: ReactNode, id: string, run: () => void) => (
    <DropdownMenuItem onClick={run}>
      {icon}
      {label}
      <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu modal={false} open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger render={<FootButton tip="New" />}>{open ? <X /> : <Plus />}</DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="min-w-56">
        {item("New session", <Plus />, "new-session", onNewSession)}
        {item("New project", <FolderPlus />, "open-folder", () => openAddProject())}
        {item("New note", <StickyNote />, "new-note", () => openTab(owner, "note", newId()))}
        {item("New terminal", <Terminal />, "terminal", () => openTab(owner, "terminal"))}
        {item("New browser tab", <Globe />, "new-tab", () => openTab(owner, "new"))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function SidebarBottom({ spaces, current, active, owner, off, onSpace, onNewSession }: {
  spaces: Space[];
  current: string;
  active: string | null;
  owner: string;
  /** Settings or Notes hold the sidebar: the foot is hidden. */
  off: boolean;
  onSpace: (id: string) => void;
  onNewSession: () => void;
}) {
  return (
    <div className="flex h-7.5 shrink-0 items-center gap-1 px-0.5">
      <Library off={off} />
      <span className="flex-1" />
      <SpaceIcons spaces={spaces} current={current} active={active} onSpace={onSpace} />
      <span className="flex-1" />
      <PlusMenu owner={owner} onNewSession={onNewSession} />
    </div>
  );
}
