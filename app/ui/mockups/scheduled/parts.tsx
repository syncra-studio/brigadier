// Mockup only: the Scheduled page's cards, the When picker, the composer's Schedule chip, the New schedule form and the
// Library's rail with Scheduled in it, drawn with the kit. Nothing is wired. Not the app.
import { useState } from "react";

import { Button } from "../../src/components/button";
import { ComposerPill, PillDivider } from "../../src/components/composer/composer";
import { cx } from "../../src/components/cx";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "../../src/components/dialog";
import { EmptyState } from "../../src/components/empty-state";
import { TooltipIconButton } from "../../src/components/icon-button";
import { Input } from "../../src/components/input";
import { Kbd } from "../../src/components/kbd";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../../src/components/menu";
import { NavList, NavRow, NavSection } from "../../src/components/nav";
import { Popover, PopoverContent, PopoverTrigger } from "../../src/components/popover";
import { Segment, Segmented, SegmentedRoot } from "../../src/components/segmented";
import { Select } from "../../src/components/select";
import { Switch } from "../../src/components/switch";
import { Textarea } from "../../src/components/textarea";
import { Archive, ArrowLeft, DotsHorizontal, Pencil, Play, Plugin, Plus, PullRequestOpen, Settings } from "../../src/icons";
import { Clock } from "../../src/icons/source";
import { Stack, StickyNote } from "../../src/icons/tab";
import { Trash } from "../../src/icons/thread";
import { FootButton } from "../../src/sidebar/library";
import { ProjectBadge, SidebarMark } from "../../src/sidebar/row";
import type { SessionRow } from "../../src/sidebar/words";
import { PROJECTS, RUNS, type Schedule, SCHEDULES, STARTERS } from "./fake";

// A run waiting on a question, so its dot is the sidebar's amber one.
const ASKING = { state: "waiting_answer", reason: "Close issue 412 as a duplicate?" } as unknown as SessionRow;

const badge = (id: string) => {
  const each = PROJECTS.find((one) => one.id === id)!;
  return <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />;
};

/** The list card, as Notes' (notes/nav.tsx): its title and New schedule, then a row per schedule. */
export function ScheduledList({ picked, empty = false }: { picked?: string; empty?: boolean }) {
  return (
    <nav aria-label="Scheduled" className="page-card w-68 shrink-0 gap-2.5 px-2 pt-2 pb-3">
      <div className="flex h-9 shrink-0 items-center ps-2">
        <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">Scheduled</h1>
        <TooltipIconButton look="bar" className="rounded-capsule" tooltip="New schedule">
          <Plus />
        </TooltipIconButton>
      </div>
      {empty ? (
        <p className="px-2 py-1 text-sm text-faint-foreground">No schedules yet</p>
      ) : (
        <NavList>
          {SCHEDULES.map((each) => (
            <li key={each.id} className="group/row relative">
              <NavRow aria-current={each.id === picked ? "page" : undefined} className="gap-2.5 py-2">
                {badge(each.project)}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate">{each.name}</span>
                  <span className="truncate text-xs text-faint-foreground">{each.when}</span>
                </span>
                <span className="shrink-0 text-xs text-faint-foreground">{each.next ?? "Paused"}</span>
              </NavRow>
            </li>
          ))}
        </NavList>
      )}
    </nav>
  );
}

/** The picked schedule: its name and controls, one line of what it runs, its prompt, then its runs. */
export function ScheduledDetail({ schedule = SCHEDULES[0]! }: { schedule?: Schedule }) {
  return (
    <main className="page-card flex-1">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-reading flex-col gap-5 px-8 pt-6 pb-8">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-3">
              <h1 className="min-w-0 flex-1 truncate text-lg font-semibold">{schedule.name}</h1>
              <Switch aria-label="On" defaultChecked />
              <Button variant="outline" size="sm">
                <Play />
                Run now
              </Button>
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger render={<TooltipIconButton look="bar" tooltip="More" />}>
                  <DotsHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem>
                    <Pencil />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive">
                    <Trash />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
            <p className="text-sm text-faint-foreground">brigadier · {schedule.when} · next tomorrow 09:00 · Opus · Auto</p>
          </div>
          <p className="rounded-settings border border-divider bg-fill-faint px-4 py-3 text-sm whitespace-pre-wrap">{schedule.prompt}</p>
          <NavSection title="Runs">
            <NavList>
              {RUNS.map((run) =>
                run.quiet ? (
                  <li key={run.at} className="flex min-h-nav-row items-center gap-2 ps-2 pe-1.5 text-sm text-faint-foreground">
                    <span className="w-5.25 shrink-0" />
                    <span className="w-30 shrink-0">{run.at}</span>
                    <span className="min-w-0 flex-1 truncate">{run.line}</span>
                  </li>
                ) : (
                  <li key={run.at}>
                    <NavRow>
                      <span className="flex w-5.25 shrink-0 justify-center">{run.mark && <SidebarMark mark={run.mark} label={run.mark} row={ASKING} />}</span>
                      <span className="w-30 shrink-0 text-quiet-foreground">{run.at}</span>
                      <span className="min-w-0 flex-1 truncate">{run.line}</span>
                      <span className="shrink-0 text-xs text-faint-foreground">{run.took}</span>
                    </NavRow>
                  </li>
                ),
              )}
            </NavList>
          </NavSection>
          <p className="text-xs text-faint-foreground">Runs while Brigadier is open or in the menu bar. A run missed while the computer slept runs once when it wakes.</p>
        </div>
      </div>
    </main>
  );
}

/** No schedules yet: what one is, New schedule, and three to start from. */
export function ScheduledEmpty() {
  return (
    <main className="page-card flex-1">
      <div className="m-auto flex w-full max-w-lg flex-col items-center gap-5 px-6">
        <EmptyState variant="centered" icon={Clock} title="Nothing scheduled" detail="Give an agent a prompt and a time. It starts a new chat each run." className="py-0" />
        <Button>
          <Plus />
          New schedule
        </Button>
        <div className="flex w-full flex-col gap-2">
          {STARTERS.map((each) => (
            <button key={each} type="button" className="flex cursor-pointer items-center gap-3 rounded-settings border border-divider bg-card px-4 py-3 text-start text-sm hover:bg-fill focus-visible:focus-ring">
              <Clock aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
              {each}
            </button>
          ))}
        </div>
      </div>
    </main>
  );
}

const OFTEN = ["Once", "Hourly", "Daily", "Weekdays", "Weekly"] as const;
type Often = (typeof OFTEN)[number];
const DAYS = ["M", "T", "W", "T", "F", "S", "S"];
// Segmented's own pill, for the days, where more than one is picked.
const DAY = cx(
  "h-6 w-6 shrink-0 cursor-pointer rounded-capsule border border-transparent text-label text-faint-foreground transition-colors",
  "hover:text-foreground focus-visible:focus-ring data-pressed:bg-fill-subtle data-pressed:text-foreground",
);

/** How often and when: the same in the chip's popover and the form. */
function When({ often: initial }: { often: Often }) {
  const [often, setOften] = useState<Often>(initial);
  const [days, setDays] = useState(["0", "2", "4"]);
  return (
    <div className="flex flex-col gap-2.5">
      <Segmented label="How often" value={often} options={OFTEN.map((value) => ({ value, label: value }))} onChange={setOften} fill />
      <div className="flex items-center gap-2">
        <div className="w-20 shrink-0">
          <Input aria-label="Time" defaultValue="09:00" />
        </div>
        {often === "Weekly" && (
          <SegmentedRoot aria-label="Days" multiple value={days} onValueChange={setDays} className="flex items-center gap-0.5">
            {DAYS.map((day, at) => (
              <Segment key={at} value={String(at)} className={DAY}>
                {day}
              </Segment>
            ))}
          </SegmentedRoot>
        )}
      </div>
      <p className="text-sm text-quiet-foreground">{often === "Weekly" ? "Mondays, Wednesdays and Fridays at 09:00. First run Monday." : "Weekdays at 09:00. First run tomorrow."}</p>
    </div>
  );
}

/** Home's composer's Schedule chip, beside the moon; open, its When over it; set, lit with what it says. */
export function ScheduleChip({ open, often, done }: { open: boolean; often: Often; done: boolean }) {
  return (
    <>
      <PillDivider />
      <Popover open={open}>
        <PopoverTrigger render={<ComposerPill aria-pressed={done} className="aria-pressed:bg-picked-row aria-pressed:text-foreground" />}>
          <Clock />
          <span>{done ? "Weekdays 09:00" : "Schedule"}</span>
        </PopoverTrigger>
        <PopoverContent side="top" align="end" className="flex w-96 flex-col gap-3 p-3">
          <When often={often} />
          <Button className="self-end">
            Schedule
            <Kbd>↵</Kbd>
          </Button>
        </PopoverContent>
      </Popover>
    </>
  );
}

/** A form's field: its label over it. */
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-label text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** Way B: New schedule as a form over the page. */
export function NewScheduleDialog() {
  const [project, setProject] = useState("brigadier");
  const [model, setModel] = useState("opus");
  const [level, setLevel] = useState("auto");
  return (
    <Dialog open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New schedule</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3.5">
          <Field label="Name">
            <Input defaultValue="Morning triage" />
          </Field>
          <Field label="Prompt">
            <Textarea defaultValue="Triage new issues and label them" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Project">
              <Select label="Project" value={project} onChange={setProject} icon={badge(project)} align="start" className="w-full" options={PROJECTS.map((each) => ({ value: each.id, label: each.name }))} />
            </Field>
            <Field label="Model">
              <Select label="Model" value={model} onChange={setModel} align="start" className="w-full" options={[{ value: "opus", label: "Opus" }, { value: "sonnet", label: "Sonnet" }, { value: "gpt", label: "GPT-5.5" }]} />
            </Field>
          </div>
          <Field label="Level">
            <Segmented label="Level" value={level} onChange={setLevel} fill options={[{ value: "ask", label: "Ask" }, { value: "auto", label: "Auto" }, { value: "full", label: "Full" }]} />
          </Field>
          <Field label="When">
            <When often="Weekdays" />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost">Cancel</Button>
          <Button>
            Schedule
            <Kbd>↵</Kbd>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// The Library's parts (sidebar/library.tsx), Scheduled between Notes and Extensions.
const PARTS = [
  { label: "Projects", icon: <Stack /> },
  { label: "Pull requests", icon: <PullRequestOpen /> },
  { label: "Notes", icon: <StickyNote /> },
  { label: "Scheduled", icon: <Clock /> },
  { label: "Extensions", icon: <Plugin /> },
  { label: "Archive", icon: <Archive /> },
];

/** The Library's rail, its markup copied, with Scheduled lit. */
export function LibraryRail() {
  return (
    <nav aria-label="Library" className="app-drag library-rail flex h-full shrink-0 flex-col items-center gap-3.5">
      {PARTS.map((each) => (
        <button key={each.label} type="button" aria-current={each.label === "Scheduled" ? "page" : undefined} className="app-no-drag library-tile">
          {each.icon}
          {each.label}
        </button>
      ))}
      <span className="flex-1" />
      <div className="app-no-drag flex h-12.5 w-full shrink-0 items-center justify-between px-3.5">
        <FootButton tip="Back to the sidebar">
          <ArrowLeft />
        </FootButton>
        <FootButton tip="Settings">
          <Settings />
        </FootButton>
      </div>
    </nav>
  );
}
