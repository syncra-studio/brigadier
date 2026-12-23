import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { Eye, Folder as FolderIcon, PullRequestOpen } from "../icons";
import { useKeptPulls } from "./live-pulls";
import { openPullsCreator } from "./live-pulls-filter";
import { useKeptRuns } from "./live-scheduled";
import { hideLive, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

export { autoShown, Count, Drawer, LiveIcon, WaitsMark } from "./live-parts";
export { SessionPullsFolder } from "./live-pulls";
export { LivePullsEditor } from "./live-pulls-filter";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's runs, which Rust puts in as each starts
 * (live-scheduled.tsx; none is made by hand any more), or pull requests (live-pulls.tsx), where several folders with
 * different filters can sit side by side. Pull requests also show by themselves, no kept folder; schedules are the
 * Scheduled page's, and its favorite counts the runs waiting on you.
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

/** The space right-click's and bottom +'s Live folder submenu: creates a Pull requests folder with its own filters, or shows the space's hidden one. */
export function LiveFolderItems({ space }: { space: string }) {
  const own = useSpaces().list.find((one) => one.id === space);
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
        {own?.hidden_live?.includes("pulls") && (
          <DropdownMenuItem onClick={() => void hideLive(own, "pulls", false)}>
            <Eye />
            Show hidden folder
          </DropdownMenuItem>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
