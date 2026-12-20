import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { Folder as FolderIcon, PullRequestOpen } from "../icons";
import { useKeptPulls } from "./live-pulls";
import { openPullsCreator } from "./live-pulls-filter";
import { useKeptRuns } from "./live-scheduled";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

export { autoShown, Count, Drawer, LiveIcon, WaitsMark } from "./live-parts";
export { SessionPullsFolder } from "./live-pulls";
export { LivePullsEditor } from "./live-pulls-filter";
export { ScheduledFolder } from "./live-scheduled";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's runs, which Rust puts in as each starts
 * (live-scheduled.tsx; none is made by hand any more), or pull requests (live-pulls.tsx), where several folders with
 * different filters can sit side by side. Pull requests also show by themselves, no kept folder, and schedules while a
 * run waits on you.
 */

/**
 * What a live folder shows (null for one that isn't): its `count`, the `tip` on resting, the `items` open, the `mark` it
 * rolls up closed, and its menu's own items before Rename. `row` draws a chat `depth` steps in.
 */
export function useLive(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const pulls = useKeptPulls(folder.id, folder.space, folder.name, folder.live?.kind === "pulls", depth);
  const runs = useKeptRuns(folder, rows, row, depth);
  return pulls ?? runs;
}

/** The space right-click's and bottom +'s Live folder submenu: creates a Pull requests folder with its own filters. */
export function LiveFolderItems({ space }: { space: string }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderIcon />
        Live folder
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem onClick={() => openPullsCreator(space)}>
          <PullRequestOpen />
          Pull requests…
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
