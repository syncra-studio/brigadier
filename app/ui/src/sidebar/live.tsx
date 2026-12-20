import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { useDaemonProjects } from "../daemon";
import { Folder as FolderIcon, PullRequestOpen } from "../icons";
import { Clock } from "../icons/source";
import { useScheduled } from "../scheduled/store";
import { useSettings } from "../settings/api";
import { useKeptPulls } from "./live-pulls";
import { keepRuns, useKeptRuns } from "./live-scheduled";
import { hideLive, newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { flagValue, SCHEDULE_WORDS } from "../../../shared/scheduled";
import type { Folder, Live } from "../../../shared/spaces";

export { autoShown, Count, Drawer, LiveIcon, WaitsMark } from "./live-parts";
export { SessionPullsFolder } from "./live-pulls";
export { keepRuns, ScheduledFolder } from "./live-scheduled";

/*
 * Live folders fill themselves, and nothing else goes in: a schedule's runs, which Rust puts in as each starts
 * (live-scheduled.tsx), or a space's pull requests (live-pulls.tsx). Each of the two also shows by itself, no kept folder.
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

/** The space right-click's Live folder: its pull requests, or a schedule's runs, each offered while it has none, or hides its own. */
export function LiveFolderItems({ space }: { space: string }) {
  const { schedules } = useScheduled();
  const projects = useDaemonProjects();
  const { list, folders, ofProject } = useSpaces();
  const own = list.find((each) => each.id === space);
  const hides = (kind: Live["kind"]) => Boolean(own?.hidden_live?.includes(kind));
  const auto = Boolean(useSettings().value?.live_pr_folders);
  const kept = (live: Live) => folders.some((each) => each.live?.kind === live.kind && (live.kind === "pulls" ? each.space === space : each.live?.kind === "runs" && each.live.schedule === live.schedule));
  const free = (schedules ?? []).filter((each) => !each.archived && !kept({ kind: "runs", schedule: each.id }));
  const pulls = !kept({ kind: "pulls" });
  if (!pulls && !free.length && !hides("runs")) return null;
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <FolderIcon />
        Live folder
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {pulls && (
          <DropdownMenuItem onClick={() => void (own && auto && hides("pulls") ? hideLive(own, "pulls", false) : newFolder({ space, project: null, parent: null, place: Date.now() }, [], { name: "Pull requests", live: { kind: "pulls" } }))}>
            <PullRequestOpen />
            Pull requests
          </DropdownMenuItem>
        )}
        {own && hides("runs") && (
          <DropdownMenuItem onClick={() => void hideLive(own, "runs", false)}>
            <Clock />
            {SCHEDULE_WORDS.title}
          </DropdownMenuItem>
        )}
        {(pulls || hides("runs")) && free.length > 0 && <DropdownMenuSeparator />}
        {free.length > 0 && <DropdownMenuLabel>Schedules</DropdownMenuLabel>}
        {free.map((each) => {
          const project = projects?.find((one) => one.id === flagValue(each.start, "--project"));
          return (
            <DropdownMenuItem key={each.id} onClick={() => void keepRuns(each, project ? ofProject(project) : space, project?.id ?? null)}>
              <Clock />
              {each.name}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
