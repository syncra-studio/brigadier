import { type ReactNode, useEffect } from "react";

import { ComposerPill } from "../components/composer/composer";
import { cx } from "../components/cx";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Switch } from "../components/switch";
import { itemClasses, MenuRow } from "../components/menu";
import { Check, ChevronDown, Folder } from "../icons";
import { store } from "../onboarding/api";
import { ALL, useSpaceHere } from "../sidebar/here";
import { ProjectBadge } from "../sidebar/row";
import { useSpaces } from "../sidebar/spaces";
import { useDaemon } from "../daemon";
import { BranchList, branchLabel, type RepoState } from "./branch";
import { WORK_IN_WORDS } from "../../../shared/projects";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { HOME_WORDS } from "../../../shared/words";
import { type DraftProject, ProjectList, RepoCount, type WorkIn, WorkInList } from "./pills";

/** One column of the sheet: its name over its list. */
function Column({ title, className, children }: { title: string; className: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={title} className={cx("flex flex-col p-1", className)}>
      <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

/** Focus the user didn't move: nowhere, or the field or the bar that took it as Home drew again, not under a press. */
const grabbed = (to: EventTarget | null) => !(to instanceof Element) || to.matches(":is([contenteditable], [data-slot=dialog-content]):not(:active)");

/** Which picker's sheet is open: kept outside it, as picking a project draws Home again for that project. */
const opened = store<string | null>(null);
const shown = new Map<string, number>();

/**
 * Where the session works, one pick under Home's field: "[badge] project / work in / branch", plain as the level and model
 * beside it. It opens one sheet of three columns, Project, Work in and Branch, the three pickers' own lists, open while
 * each is picked, so one visit sets all three; No project, which leaves nothing more to set, shuts it. A form's
 * (a schedule's) has no Work in: each run gets a new worktree from the branch, or no checkout.
 */
export function WherePicker(props: {
  /** Home's, the bar's or a form's: the one whose sheet stays open while Home redraws. */
  place: string;
  projects: readonly DraftProject[];
  value: DraftProject | null;
  onProject: (id: string) => void;
  onAdd: (path: string) => void;
  onNone?: () => void;
  workIn: WorkIn;
  onWorkIn: (next: WorkIn) => void;
  repo: RepoState;
  base: string | null;
  worktree: string | null;
  worktreeName?: string;
  onBase: (branch: string) => void;
  scratch?: boolean;
  onScratch?: () => void;
  onWorktree: (path: string) => void;
  /** Whether a new worktree brings the checkout's uncommitted work; `onCarry` only while it may. */
  carry?: boolean;
  onCarry?: (on: boolean) => void;
}) {
  const open = opened.use() === props.place;
  // Home's and the bar's in a space of the user's: its projects only, titled with it.
  const here = useSpaceHere();
  const seen = useSpaces();
  const { projects: listed } = useDaemon();
  const space = props.place !== "form" && here !== ALL ? seen.list.find((each) => each.id === here) : undefined;
  const ofSpace = (each: DraftProject) => {
    const full = listed?.find((one) => one.id === each.id);
    return !full || seen.ofProject(full) === space!.id;
  };
  const setOpen = (next: boolean) => opened.set(next ? props.place : null);
  // Gone, not drawn again (the bar closed): its sheet is shut.
  useEffect(() => {
    const { place } = props;
    shown.set(place, (shown.get(place) ?? 0) + 1);
    return () => {
      shown.set(place, shown.get(place)! - 1);
      setTimeout(() => !shown.get(place) && opened.get() === place && opened.set(null));
    };
  }, []);
  // A pick draws Home again, whose field or the bar takes the focus as it loads: while the sheet is open, it's the sheet's.
  useEffect(() => {
    if (!open) return;
    const keep = (event: FocusEvent) => void (grabbed(event.target) && document.querySelector<HTMLElement>("[data-where] input")?.focus());
    document.addEventListener("focusin", keep);
    return () => document.removeEventListener("focusin", keep);
  }, [open]);
  const { value: project, repo } = props;
  const inRepo = project && project.kind !== "folder";
  const form = props.place === "form";
  const branch = inRepo ? (props.scratch ? SCHEDULE_WORDS.noCheckout : branchLabel(props)) : undefined;
  const mode = inRepo && !form ? WORK_IN_WORDS[props.workIn].toLowerCase() : undefined;
  const name = project?.name ?? "Choose project";
  return (
    <Popover
      open={open}
      onOpenChange={(next, { reason, event, cancel }) => {
        // Not shut as a pick's redraw puts the focus on the field or the bar: the keep above brings it back. Cancelled, or
        // the popover takes it as shut and misses the click there that should shut it.
        if (reason === "focus-out" && grabbed((event as FocusEvent).relatedTarget)) return cancel();
        setOpen(next);
        if (next && inRepo) repo.refresh();
      }}
    >
      <PopoverTrigger render={<ComposerPill aria-label={`Where: ${[name, mode, branch].filter(Boolean).join(", ")}`} title={form ? "Where each run works: its project and branch" : "Where this chat works: its project, worktree and branch"} className="max-w-96" />}>
        {project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Folder />}
        <span className="truncate text-foreground">{name}</span>
        {branch && (
          <>
            <span aria-hidden className="text-faint-foreground">/</span>
            {mode && (
              <>
                <span className="shrink-0">{mode}</span>
                <span aria-hidden className="text-faint-foreground">/</span>
              </>
            )}
            {/* Never a placeholder for the branch: held unseen, in its place, until the first read. */}
            <span className={cx("truncate", repo.loading && "invisible")}>{branch}</span>
          </>
        )}
        {project?.kind === "folder" && project.folder && <RepoCount folder={project.folder} />}
        <ChevronDown aria-hidden className="text-faint-foreground" />
      </PopoverTrigger>
      <PopoverContent initialFocus={() => document.querySelector<HTMLElement>("[data-where] input") ?? true} data-where side="bottom" align="start" padded={false} className="flex max-w-full divide-x divide-divider">
        <Column title={space ? `Project in ${space.name}` : "Project"} className="w-64">
          <ProjectList projects={space ? props.projects.filter(ofSpace) : props.projects} value={project} onChange={props.onProject} onAdd={(path) => (setOpen(false), props.onAdd(path))} onNone={props.onNone && (() => (setOpen(false), props.onNone!()))} />
        </Column>
        {inRepo && (
          <>
            {!form && (
              <Column title="Work in" className="w-52">
                <WorkInList value={props.workIn} onChange={props.onWorkIn} repo={project.name} />
              </Column>
            )}
            <Column title="Branch" className="w-64">
              {/* With no checkout, no branch has the ✓. */}
              <BranchList workIn={props.workIn} repo={repo} project={project.id} name={project.name} base={props.scratch ? "" : props.base} worktree={props.worktree} worktreeName={props.worktreeName} onBase={props.onBase} onWorktree={props.onWorktree} />
              {props.onScratch && (
                <div className="mt-1 border-t border-divider pt-1">
                  <button type="button" aria-pressed={props.scratch ?? false} title={SCHEDULE_WORDS.noCheckoutTip} onClick={props.onScratch} className={cx(itemClasses, "w-full text-start hover:bg-fill focus-visible:bg-fill")}>
                    <MenuRow icon={<Folder />} title={SCHEDULE_WORDS.noCheckout} hint={props.scratch && <Check aria-hidden />} />
                  </button>
                </div>
              )}
              {props.onCarry && (
                <label className="mt-1 flex items-center gap-1.5 border-t border-divider px-2 pt-2 pb-1 text-sm text-muted-foreground">
                  <Switch checked={props.carry ?? false} onCheckedChange={props.onCarry} />
                  {HOME_WORDS.carry}
                </label>
              )}
            </Column>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}
