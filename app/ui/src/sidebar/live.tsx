import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { Eye, Filter, Folder as FolderIcon, PullRequestOpen } from "../icons";
import { useKeptPulls } from "./live-pulls";
import { openPullsCreator, openPullsFilter } from "./live-pulls-filter";
import { useKeptRuns } from "./live-scheduled";
import { hideLive, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { autoShown } from "./live-parts";
import { PAGES } from "../shell/tab-kinds";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { PULL_PREFS } from "../../../shared/live-folders";
import { isPullsFiltered } from "../../../shared/live-pulls";
import type { Folder } from "../../../shared/spaces";

export { autoShown, Count, Drawer, LiveIcon, WaitsMark } from "./live-parts";
export { ScheduledFolder } from "./live-scheduled";
export { SessionPullsFolder } from "./live-pulls";
export { LivePullsEditor } from "./live-pulls-filter";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's chats, which Rust puts in as each starts
 * (live-scheduled.tsx), or pull requests (live-pulls.tsx), where several folders with different filters can sit side
 * by side. Both also show by themselves, no kept folder: one Scheduled for all schedules, only while a run of theirs
 * works, waits for you or ended unread, or always once picked in the sidebar's menu. A folder for one schedule is no
 * longer made; those from before stay.
 */

/**
 * What a live folder shows: its `count`, the `tip` on resting, the `items` open, the `mark` it
 * rolls up closed, and its menu's own items before Rename. `row` draws a chat `depth` steps in.
 */
export function useLive(folder: Folder, rows: SessionRow[], row: (each: SessionRow, badged: boolean, indent?: number) => ReactNode, depth: number) {
  const pulls = useKeptPulls(folder.id, folder.space, folder.name, folder.live.kind === "pulls", depth);
  const runs = useKeptRuns(folder, rows, row, depth);
  return (pulls ?? runs)!;
}

/** The space right-click's Live folder submenu: creates a Pull requests folder with its own filters, keeps the one Scheduled folder in sight, shows the space's hidden pull requests, or opens the filters that left it empty. */
export function LiveFolderItems({ space }: { space: string }) {
  const { list, folders, pullPrefs } = useSpaces();
  const own = list.find((one) => one.id === space);
  const hidden = own?.hidden_live?.includes("pulls");
  const runsHidden = own?.hidden_live?.includes("runs");
  const prefs = pullPrefs[space] ?? PULL_PREFS;
  const emptied = !autoShown.use().includes(`pulls:${space}`) && !folders.some((each) => each.live.kind === "pulls" && each.space === space) && (isPullsFiltered(prefs) || Object.keys(prefs.dismissed).length > 0);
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
        <DropdownMenuItem disabled={!own || Boolean(own.kept_live?.includes("runs") && !runsHidden)} onClick={() => void (own && hideLive(own, "runs", false))}>
          <PAGES.scheduled.icon className={PAGES.scheduled.ink} />
          {SCHEDULE_WORDS.title}
        </DropdownMenuItem>
        {!hidden && emptied && (
          <DropdownMenuItem onClick={() => openPullsFilter(space, space, "Pull requests")}>
            <Filter />
            Filters and dismissed…
          </DropdownMenuItem>
        )}
        {own && hidden && (
          <DropdownMenuItem onClick={() => void hideLive(own, "pulls", false)}>
            <Eye />
            Show hidden Pull requests
          </DropdownMenuItem>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
