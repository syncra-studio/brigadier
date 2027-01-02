import type { ReactNode } from "react";

import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { Eye, Filter, Folder as FolderIcon, PullRequestOpen } from "../icons";
import { useKeptPulls } from "./live-pulls";
import { openPullsCreator, openPullsFilter } from "./live-pulls-filter";
import { useInside, useKeptRuns } from "./live-scheduled";
import { hideLive, newFolder, useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { autoShown } from "./live-parts";
import { useDaemonProjects } from "../daemon";
import { Badge, useBriefs } from "../scheduled/state";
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
 * (live-scheduled.tsx), one folder a schedule, or pull requests (live-pulls.tsx), where several folders with
 * different filters can sit side by side. Both also show by themselves, no kept folder: the schedules only while a run
 * of theirs works, waits for you or ended unread.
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

/** The space right-click's Live folder submenu: creates a Pull requests folder with its own filters or a schedule's, shows the space's hidden one, or opens the filters that left it empty. */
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
        <ScheduledItems space={space} />
        {!hidden && emptied && (
          <DropdownMenuItem onClick={() => openPullsFilter(space, space, "Pull requests")}>
            <Filter />
            Filters and dismissed…
          </DropdownMenuItem>
        )}
        {own && hidden && (
          <DropdownMenuItem onClick={() => void hideLive(own, "pulls", false)}>
            <Eye />
            {runsHidden ? "Show hidden Pull requests" : "Show hidden folder"}
          </DropdownMenuItem>
        )}
        {own && runsHidden && (
          <DropdownMenuItem onClick={() => void hideLive(own, "runs", false)}>
            <Eye />
            {hidden ? "Show hidden Scheduled" : "Show hidden folder"}
          </DropdownMenuItem>
        )}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

/** The space's schedules with no folder yet, by name, paused ones too, a project's while that's in the sidebar: picking one keeps its chats in a folder. */
function ScheduledItems({ space }: { space: string }) {
  const briefs = useBriefs();
  const projects = useDaemonProjects();
  const { folders } = useSpaces();
  const inside = useInside(space);
  const shows = (id: string) => !id || projects?.some((project) => project.id === id && !project.out_of_sidebar);
  const own = (briefs ?? []).filter((brief) => !brief.each.archived && shows(brief.project) && inside(brief));
  const free = own
    .filter(({ each }) => !folders.some(({ live }) => live.kind === "runs" && live.schedule === each.id))
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger disabled={!briefs || !projects}>
        <PAGES.scheduled.icon className={PAGES.scheduled.ink} />
        {SCHEDULE_WORDS.title}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {free.map(({ each, name, project }) => (
          <DropdownMenuItem key={each.id} onClick={() => void newFolder({ space, project: project || null, place: Date.now() }, { name, live: { kind: "runs", schedule: each.id } })}>
            <Badge project={project} />
            <span className="max-w-56 truncate">{name}</span>
          </DropdownMenuItem>
        ))}
        {!free.length && <DropdownMenuItem disabled>{own.length ? "Every schedule has a folder" : "No schedules yet"}</DropdownMenuItem>}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
