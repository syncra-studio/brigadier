import { type ComponentProps, type ReactNode, useRef, useState } from "react";

import { cx } from "../components/cx";
import { EffortMenu } from "../components/composer/effort-menu";
import { ModelPicker } from "../components/composer/model-picker";
import { Input } from "../components/input";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Select, SelectTrigger } from "../components/select";
import { Switch } from "../components/switch";
import { SettingsCard } from "../components/settings-card";
import { BranchList, branchLabel } from "../home/branch";
import { ProjectList } from "../home/pills";
import type { FormDraft } from "../home/view";
import { Check, Folder } from "../icons";
import { ProjectBadge } from "../sidebar/row";
import { MODEL_WORDS } from "../../../shared/session/composer";
import { SCHEDULE_WORDS as W } from "../../../shared/scheduled";

/** One row of the form: its name, with a line under it where one helps, and its pick at the end. */
export function FormRow({ label, line, children }: { label: ReactNode; line?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-6 px-4 py-2.25">
      <div className="flex min-w-0 shrink-0 flex-col gap-0.5">
        <span className="text-label font-medium">{label}</span>
        {line && <span className="text-xs text-quiet-foreground">{line}</span>}
      </div>
      <div className="flex min-w-0 items-center justify-end gap-2">{children}</div>
    </div>
  );
}

// The effort menu hands its trigger the bars and the word: one line of them in a select's pill.
const EffortTrigger = ({ children, ...props }: Omit<ComponentProps<typeof SelectTrigger>, "label" | "children"> & { children?: ReactNode }) => (
  <SelectTrigger {...props} label={MODEL_WORDS.effort}>
    <span className="flex items-center gap-1.5">{children}</span>
  </SelectTrigger>
);

const LIMITS = [
  { value: "0", label: W.noLimit },
  ...[15, 30, 60, 120, 240].map((minutes) => ({ value: String(minutes), label: W.limitOf(minutes) })),
];

/** While nobody watches: how long a run may work, and whether it decides itself once a question waits `decide` minutes. */
export function Away({ limit, onLimit, deciding, onDeciding, decide, onDecide }: { limit: number; onLimit: (minutes: number) => void; deciding: boolean; onDeciding: (on: boolean) => void; decide: string; onDecide: (minutes: string) => void }) {
  const limits = LIMITS.some((each) => each.value === String(limit)) ? LIMITS : [...LIMITS, { value: String(limit), label: W.limitOf(limit) }];
  return (
    <SettingsCard>
      <FormRow
        label={
          <span className="flex items-center gap-1.5">
            {W.decideBefore}
            <span className="w-12">
              <Input aria-label="Minutes" inputMode="numeric" value={decide} disabled={!deciding} onValueChange={(minutes) => onDecide(minutes.replace(/\D/g, "").slice(0, 4))} />
            </span>
            {W.decideAfter}
          </span>
        }
        line={W.decideLine}
      >
        <Switch aria-label={`${W.decideBefore} ${decide} ${W.decideAfter}`} checked={deciding} onCheckedChange={onDeciding} />
      </FormRow>
      <FormRow label={W.limit} line={W.limitLine}>
        <Select label={W.limit} value={String(limit)} options={limits} onChange={(minutes) => onLimit(Number(minutes))} />
      </FormRow>
    </SettingsCard>
  );
}

/** What a schedule rarely needs changed: where its runs work, on what, and its name. */
export function Advanced({ draft, same, onSame, name, onName }: { draft: FormDraft; same: boolean; onSame: (same: boolean) => void; name: string; onName: (name: string) => void }) {
  const { project, pickerModel: model, modelDisabled: disabled, level } = draft;
  const groups = draft.groups ?? [];
  const [picking, setPicking] = useState(false);
  const has = groups.find((group) => group.provider === model?.provider)?.models.find((each) => each.id === model?.model);
  return (
    <SettingsCard>
      <FormRow label={W.project}>
        <Popover open={picking} onOpenChange={setPicking}>
          <PopoverTrigger
            render={
              <SelectTrigger label={W.project} icon={project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <ProjectBadge name={null} />}>
                {project?.name ?? W.noProject}
              </SelectTrigger>
            }
          />
          <PopoverContent side="bottom" align="end" className="w-80 max-w-full">
            <ProjectList projects={draft.projects ?? []} value={project} onChange={draft.onProject} onAdd={draft.onAddProject} onNone={draft.onNoProject} onPicked={() => setPicking(false)} />
          </PopoverContent>
        </Popover>
      </FormRow>
      {/* A folder of repositories has no one branch: each run claims the copies it needs. */}
      {project && project.kind !== "folder" && (
        <FormRow label={W.worksIn} line={draft.scratch && (same ? W.noCheckoutSame : W.noCheckoutTip)}>
          <WorksIn draft={draft} project={project} />
        </FormRow>
      )}
      <FormRow label={W.eachRun}>
        <Segmented
          label={W.eachRun}
          fill
          value={same ? "same" : "new"}
          options={[
            { value: "new", label: W.newChat },
            { value: "same", label: W.sameChat },
          ]}
          onChange={(next) => onSame(next === "same")}
        />
      </FormRow>
      <FormRow label={MODEL_WORDS.title}>
        {model ? (
          <ModelPicker
            groups={groups}
            value={model}
            onChange={draft.onModel}
            onSetUp={draft.onSetUp}
            asksSwitch={false}
            disabled={disabled}
            asked={draft.asked}
            usageFor={draft.usageFor}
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
            {draft.groups ? "No models yet" : "Reading models…"}
          </SelectTrigger>
        )}
      </FormRow>
      {model && has && (has.efforts.length > 0 || has.fast) && (
        <FormRow label={MODEL_WORDS.effort}>
          <EffortMenu groups={groups} value={model} onChange={draft.onModel} disabled={disabled} trigger={<EffortTrigger />} />
        </FormRow>
      )}
      {level && (
        <FormRow label={W.permissions} line={draft.asks && W.asks}>
          {level}
        </FormRow>
      )}
      <FormRow label={W.name}>
        <div className="w-64">
          <Input aria-label={W.name} value={name} placeholder={W.named} onValueChange={onName} />
        </div>
      </FormRow>
    </SettingsCard>
  );
}

/** Each run's own copy of a branch, or no checkout at all. */
export function WorksIn({ draft, project }: { draft: FormDraft; project: NonNullable<FormDraft["project"]> }) {
  const { repo, scratch } = draft;
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const pick = () => setOpen(false);
  return (
    <Popover open={open} onOpenChange={(next) => (setOpen(next), next && repo.refresh())}>
      <PopoverTrigger
        render={
          <SelectTrigger label={W.worksIn} className={cx(!scratch && repo.loading && "invisible")}>
            {scratch ? W.noCheckout : W.copyOf(branchLabel(draft))}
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
