// Mockup only: the foot's + as our menu, proposed: everything you can make, or only what makes something in the
// sidebar; and today's space menu (space-menu.tsx's items, copied) to set beside them. Drawn with the kit's menu;
// nothing is wired. Not the app.
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../../src/components/menu";
import { ChatCompose, ExternalLink, Folder, FolderOpen, FolderPlus, Pencil, PullRequestOpen, StickyNote, Trash } from "../../src/icons";
import { SimpleSmile, SquarePlus } from "../../src/icons/note";
import { Clock } from "../../src/icons/source";
import { keysOf } from "../../src/shortcuts";

const Keys = ({ id }: { id: string }) => <DropdownMenuShortcut>{keysOf(id)[0]}</DropdownMenuShortcut>;

/** The Live folder's choices (live.tsx's), its pull requests or a schedule's runs. `open`: held open. */
function Live({ open = false }: { open?: boolean }) {
  return (
    <DropdownMenuSub open={open || undefined}>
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
        <DropdownMenuItem>
          <Clock />
          Morning triage
        </DropdownMenuItem>
        <DropdownMenuItem>
          <Clock />
          Update dependencies
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** What makes something in the sidebar: a space, a project, a folder. */
function Sidebar({ live }: { live?: boolean }) {
  return (
    <>
      <DropdownMenuItem>
        <SquarePlus />
        New space
      </DropdownMenuItem>
      <DropdownMenuItem>
        <FolderOpen />
        Add project…
        <Keys id="open-folder" />
      </DropdownMenuItem>
      <DropdownMenuItem>
        <FolderPlus />
        New folder
      </DropdownMenuItem>
      <Live open={live} />
    </>
  );
}

/** 4a: everything you can make, the things you write first, then what makes the sidebar; one line between. */
export function PlusItems({ live }: { live?: boolean }) {
  return (
    <>
      <DropdownMenuItem>
        <ChatCompose />
        New chat
        <Keys id="new-session" />
      </DropdownMenuItem>
      <DropdownMenuItem>
        <StickyNote />
        New note
        <Keys id="new-note" />
      </DropdownMenuItem>
      <DropdownMenuItem>
        <Clock />
        New schedule…
      </DropdownMenuItem>
      <DropdownMenuItem>
        <ExternalLink />
        New window
        <Keys id="new-window" />
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <Sidebar live={live} />
    </>
  );
}

/** 4b: only what makes something in the sidebar. */
export function TightItems({ live }: { live?: boolean }) {
  return <Sidebar live={live} />;
}

/** 3c: today's space menu, the header's "…" (space-menu.tsx's SpaceMenuItems), copied, to compare. */
export function TodayItems() {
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
        Change icon and colour
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive">
        <Trash />
        Delete space…
      </DropdownMenuItem>
    </>
  );
}
