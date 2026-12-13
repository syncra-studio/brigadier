// Mockup only: live folders, which fill themselves: a schedule's runs and a space's pull requests waiting on you, drawn
// with the kit, the real row and the Pull requests page's state marks; their menus, the sidebar's right-click with Live
// folder, and the Scheduled page's row menu with Keep runs in a folder. Not the app.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../src/components/menu";
import { NavRow } from "../../src/components/nav";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { ChatCompose, DotsHorizontal, ExternalLink, Folder, FolderPlus, PauseCircle, Pencil, PlayCircle, Trash, X } from "../../src/icons";
import { Clock, PullRequestOpen } from "../../src/icons/source";
import { StateIcon } from "../../src/landing/pr-parts";
import { SidebarMark } from "../../src/sidebar/row";
import { type Pull, SCHEDULES } from "./fake";

export const CLOCK = <Clock className="size-2.5" />;
export const PR = <PullRequestOpen className="size-2.5" />;

/** A line where a run should be and no chat started: late or skipped, and why, a step in as the folder's rows are. */
export function QuietLine({ children }: { children: string }) {
  return <li className="flex min-h-nav-row items-center ps-8 pe-2 text-xs text-faint-foreground"><span className="truncate">{children}</span></li>;
}

/** A pull request in its live folder: its state mark, title and number, a new one's unread dot; a click opens it as the
 *  Pull requests page does. */
export function PullRow({ pull }: { pull: Pull }) {
  return (
    <li className="group/row relative">
      <NavRow className="ps-8">
        <StateIcon state={pull.state} />
        <span className="min-w-0 flex-1 truncate">{pull.title}</span>
        <span className="shrink-0 text-xs tabular-nums text-faint-foreground">#{pull.number}</span>
        {pull.fresh && <SidebarMark mark="unread" label="New" />}
      </NavRow>
    </li>
  );
}

/** Morning triage's folder "…": the schedule, a run now, a pause, how many runs it keeps, and Remove, which keeps the schedule. */
export function RunsMenuItems() {
  return (
    <>
      <DropdownMenuItem>
        <Clock />
        Open schedule
      </DropdownMenuItem>
      <DropdownMenuItem>
        <PlayCircle />
        Run now
      </DropdownMenuItem>
      <DropdownMenuItem>
        <PauseCircle />
        Pause
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Keep</DropdownMenuLabel>
      <DropdownMenuRadioGroup value="30">
        <DropdownMenuRadioItem value="10">Last 10 runs</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="30">Last 30 runs</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="all">All runs</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <Trash />
        Remove folder
      </DropdownMenuItem>
      <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">The schedule stays, and its runs go up a level.</p>
    </>
  );
}

/** Pull requests' folder "…": the page, which ones it shows, its name, and Remove, which touches no pull request. */
export function PullsMenuItems() {
  return (
    <>
      <DropdownMenuItem>
        <ExternalLink />
        Open Pull requests
      </DropdownMenuItem>
      <DropdownMenuItem>
        <Pencil />
        Rename
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>Show</DropdownMenuLabel>
      <DropdownMenuRadioGroup value="waiting">
        <DropdownMenuRadioItem value="waiting">Waiting on you</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="mine">Yours</DropdownMenuRadioItem>
        <DropdownMenuRadioItem value="all">All open</DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <Trash />
        Remove folder
      </DropdownMenuItem>
      <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">No pull request is closed.</p>
    </>
  );
}

/** The right-click on a space's list where no row is: New chat, New folder, and Live folder open on what can fill one. */
export function SpaceRightClick() {
  return (
    <li aria-hidden className="relative h-0">
      <DropdownMenu modal={false} open>
        <DropdownMenuTrigger render={<span className="absolute start-16 top-2 size-0" />} />
        <DropdownMenuContent align="start" sideOffset={0}>
          <DropdownMenuItem>
            <ChatCompose />
            New chat
          </DropdownMenuItem>
          <DropdownMenuItem>
            <FolderPlus />
            New folder
          </DropdownMenuItem>
          <DropdownMenuSub open>
            <DropdownMenuSubTrigger>
              <Folder />
              Live folder
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuItem>
                <PullRequestOpen />
                Pull requests
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Schedules</DropdownMenuLabel>
              {SCHEDULES.map((name) => (
                <DropdownMenuItem key={name}>
                  <Clock />
                  {name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  );
}

/** The Scheduled page's Morning triage row with its "…" open, Keep runs in a folder in it: put into the drawn page's row. */
export function ScheduleRowMenu() {
  const [row, setRow] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const at = document.querySelector<HTMLElement>('nav[aria-label="Scheduled"] li');
      if (!at) return void (frame = requestAnimationFrame(look));
      at.classList.add("menu-held");
      setRow(at);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    row &&
    createPortal(
      <RowActionsSlot thread className="end-1 opacity-100!">
        <DropdownMenu modal={false} open>
          <DropdownMenuTrigger render={<RowAction thread aria-label="Morning triage actions" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuItem>
              <PlayCircle />
              Run now
            </DropdownMenuItem>
            <DropdownMenuItem>
              <PauseCircle />
              Pause
            </DropdownMenuItem>
            <DropdownMenuItem>
              <Pencil />
              Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem checked={false}>
              <Folder />
              Keep runs in a folder
            </DropdownMenuCheckboxItem>
            <p className="max-w-56 px-2 pt-0.5 pb-1.5 text-2xs text-faint-foreground">Its runs gather in a folder in Work, where brigadier is.</p>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive">
              <X />
              Delete schedule
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </RowActionsSlot>,
      row,
    )
  );
}
