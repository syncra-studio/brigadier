import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { Folder as FolderIcon, PullRequestOpen } from "../icons";
import { useSettings } from "../settings/api";
import { useKeptPulls } from "./live-pulls";
import { useKeptRuns } from "./live-scheduled";
import { hideLive, newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import type { Folder } from "../../../shared/spaces";

export { autoShown, Count, Drawer, LiveIcon, WaitsMark } from "./live-parts";
export { SessionPullsFolder } from "./live-pulls";
export { ScheduledFolder } from "./live-scheduled";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's runs, which Rust puts in as each starts
 * (live-scheduled.tsx; none is made by hand any more), or a space's pull requests (live-pulls.tsx). Pull requests also show
 * by themselves, no kept folder, and schedules while a run waits on you.
 */

/**
 * What a live folder shows (null for one that isn't): its `count`, the `tip` on resting, the `items` open, the `mark` it
 * rolls up closed, and its menu's own items before Rename. `row` draws a chat `depth` steps in.
 */
export function useLive(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const pulls = useKeptPulls(folder.id, folder.space, folder.live?.kind === "pulls", depth);
  const runs = useKeptRuns(folder, rows, row, depth);
  return pulls ?? runs;
}

/** The space right-click's Live folder: its pull requests, offered while it has none or hides its own. */
export function LiveFolderItems({ space }: { space: string }) {
  const { list, folders } = useSpaces();
  const own = list.find((each) => each.id === space);
  const auto = Boolean(useSettings().value?.live_pr_folders);
  if (folders.some((each) => each.live?.kind === "pulls" && each.space === space)) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderIcon />
        Live folder
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem onClick={() => void (own && auto && own.hidden_live?.includes("pulls") ? hideLive(own, "pulls", false) : newFolder({ space, project: null, parent: null, place: Date.now() }, [], { name: "Pull requests", live: { kind: "pulls" } }))}>
          <PullRequestOpen />
          Pull requests
        </DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
