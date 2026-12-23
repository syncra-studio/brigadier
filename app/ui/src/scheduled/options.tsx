import { type ComponentProps, type ReactNode, useRef, useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { EffortMenu } from "../components/composer/effort-menu";
import { ModelPicker } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Select, SelectTrigger } from "../components/select";
import { SettingsCard } from "../components/settings-card";
import { BranchList, branchLabel } from "../home/branch";
import { ProjectList } from "../home/pills";
import type { FormDraft } from "../home/view";
import { Check, ChevronDown, Folder } from "../icons";
import { ProjectBadge } from "../sidebar/row";
import { SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import type { Schedule } from "../../../shared/schedules";
import { LEVEL_WORDS, MODEL_WORDS } from "../../../shared/session/composer";

/** One row of the options: its name, with a line under it where one helps, and its pick at the end. */
const FormRow = ({ label, line, children }: { label: string; line?: ReactNode; children: ReactNode }) => (
  <div className="flex items-center justify-between gap-6 px-4 py-2.25">
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="text-label font-medium">{label}</span>
      {line && <span className="text-xs text-quiet-foreground">{line}</span>}
    </div>
    <div className="flex shrink-0 items-center">{children}</div>
  </div>
);

// The effort menu hands its trigger the bars and the word: one line of them in a select's pill.
const EffortTrigger = ({ children, ...props }: Omit<ComponentProps<typeof SelectTrigger>, "label" | "children"> & { children?: ReactNode }) => (
  <SelectTrigger {...props} label={MODEL_WORDS.effort}>
    <span className="flex items-center gap-1.5">{children}</span>
  </SelectTrigger>
);

/** Minutes to pick from, and what's set where it isn't one of them. */
const minutes = (all: number[], now: number, label: (minutes: number) => string) => (all.includes(now) ? all : [...all, now]).map((each) => ({ value: String(each), label: label(each) }));
const limitName = (limit: number) => (limit ? W.limitOf(limit) : W.noLimit);
const waitName = (decide: number) => (decide ? `Decide after ${W.limitOf(decide)}` : "Wait for me");

/** Where its runs work: the chip at the end of the bar, as a note's. */
export function ProjectPick({ form }: { form: FormDraft }) {
  const [open, setOpen] = useState(false);
  const { project } = form;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button type="button" aria-label={`${W.project}: ${project?.name ?? W.noProject}`} className="note-capsule note-file-button max-w-48">
            {project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <ProjectBadge name={null} />}
            <span className="min-w-0 truncate text-label @max-card-one-row/schedule:hidden">{project?.name ?? W.noProject}</span>
          </button>
        }
      />
      <PopoverContent side="bottom" align="end" className="w-80 max-w-full">
        <ProjectList projects={form.projects ?? []} value={project} onChange={form.onProject} onAdd={form.onAddProject} onNone={form.onNoProject} onPicked={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

type Set = Pick<Schedule, "same" | "limit" | "decide">;

/** What a schedule rarely needs changed, in one line till it's opened. */
export function MoreOptions({ open, onOpen, form, same, limit = 0, decide = 0, onChange }: Set & { open: boolean; onOpen: (open: boolean) => void; form: FormDraft; onChange: (change: Partial<Set>) => void }) {
  const { project, pickerModel: model, modelDisabled: disabled, levelNow } = form;
  const groups = form.groups ?? [];
  const has = groups.find((group) => group.provider === model?.provider)?.models.find((each) => each.id === model?.model);
  const level = LEVEL_WORDS.find((each) => each.level === levelNow)?.label;
  const set = [
    has?.name ?? model?.model,
    model?.effort && `${model.effort} effort`,
    levelNow === "full" ? "full access" : level && `permissions on ${level}`,
    same ? "one chat that goes on" : "a new chat each time",
    limit ? `${W.limitOf(limit)} limit` : "no time limit",
    decide ? `decides after ${W.limitOf(decide)}` : "waits for you",
  ]
    .filter(Boolean)
    .join(", ");
  return (
    <Collapsible open={open} onOpenChange={onOpen} className="mt-5">
      <div className="-mx-2">
        <CollapsibleTrigger className="flex w-full cursor-pointer items-start gap-2 rounded-control px-2 py-1.5 text-start hover:bg-fill-faint focus-visible:focus-ring">
          <span className="min-w-0 flex-1">
            <span className="block text-label font-medium">More options</span>
            {!open && (
              <span title={set} className="block truncate text-xs text-quiet-foreground">
                {set}
              </span>
            )}
          </span>
          <ChevronDown aria-hidden className={cx("mt-0.5 size-icon-sm shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", !open && "-rotate-90")} />
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="pt-2">
          <SettingsCard>
            <FormRow label={MODEL_WORDS.title}>
              {model ? (
                <ModelPicker
                  groups={groups}
                  value={model}
                  onChange={form.onModel}
                  onSetUp={form.onSetUp}
                  asksSwitch={false}
                  disabled={disabled}
                  usageFor={form.usageFor}
                  providerNames
                  apart
                  align="end"
                  trigger={({ children, ...props }) => (
                    <SelectTrigger {...props} label={MODEL_WORDS.title}>
                      {children}
                    </SelectTrigger>
                  )}
                />
              ) : (
                <SelectTrigger label={MODEL_WORDS.title} disabled>
                  {form.groups ? "No models yet" : "Reading models…"}
                </SelectTrigger>
              )}
            </FormRow>
            {model && has && (has.efforts.length > 0 || has.fast) && (
              <FormRow label={MODEL_WORDS.effort}>
                <EffortMenu groups={groups} value={model} onChange={form.onModel} disabled={disabled} trigger={<EffortTrigger />} />
              </FormRow>
            )}
            {form.level && (
              <FormRow label={W.permissions} line={form.asks && W.asks}>
                {form.level}
              </FormRow>
            )}
            {/* A folder of repositories has no one branch: each run claims the copies it needs. */}
            {project && project.kind !== "folder" && (
              <FormRow label={W.worksIn} line={form.scratch && (same ? W.noCheckoutSame : W.noCheckoutTip)}>
                <WorksIn draft={form} project={project} />
              </FormRow>
            )}
            <FormRow label={W.eachRun} line={same && W.cleared}>
              <Segmented
                label={W.eachRun}
                value={same ? "same" : "new"}
                options={[
                  { value: "same", label: W.sameChat },
                  { value: "new", label: W.newChat },
                ]}
                onChange={(next) => onChange({ same: next === "same" })}
              />
            </FormRow>
            <FormRow label={W.limit} line={W.limitLine}>
              <Select label={W.limit} value={String(limit)} options={minutes([0, 15, 30, 60, 120, 240], limit, limitName)} onChange={(next) => onChange({ limit: Number(next) })} />
            </FormRow>
            <FormRow label={W.noAnswer}>
              <Select label={W.noAnswer} value={String(decide)} options={minutes([0, 10, 30, 60], decide, waitName)} onChange={(next) => onChange({ decide: Number(next) })} />
            </FormRow>
          </SettingsCard>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** Each run's own copy of a branch, or no checkout at all. */
function WorksIn({ draft, project }: { draft: FormDraft; project: NonNullable<FormDraft["project"]> }) {
  const { repo, scratch } = draft;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const pick = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={(next) => (setOpen(next), next && repo.refresh())}>
      <PopoverTrigger
        render={
          <SelectTrigger label={W.worksIn} className={cx(!scratch && repo.loading && "invisible")}>
            {scratch ? W.noCheckout : draft.base || repo.info?.current ? W.copyOf(branchLabel(draft)) : branchLabel(draft)}
          </SelectTrigger>
        }
      />
      <PopoverContent side="bottom" align="end" initialFocus={box} className="w-80 max-w-full">
        {/* With no checkout, no branch has the ✓. */}
        <BranchList workIn="worktree" repo={repo} project={project.id} name={project.name} base={scratch ? "" : draft.base} worktree={null} onBase={draft.onBase} onWorktree={draft.onWorktree} onPicked={pick} box={box} />
        <div className="mt-1 border-t border-divider pt-1">
          <button type="button" aria-pressed={scratch ?? false} title={W.noCheckoutTip} onClick={() => (draft.onScratch?.(), pick())} className={cx(itemClasses, "w-full text-start hover:bg-fill focus-visible:bg-fill")}>
            <MenuRow icon={<Folder />} title={W.noCheckout} hint={scratch && <Check aria-hidden />} />
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
