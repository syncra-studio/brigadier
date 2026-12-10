import { type ComponentType, type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import type { ModelGroup } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { RowText, SettingsCard } from "../components/settings-card";
import { Bolt, ChevronRight, Code, Globe, type IconProps, ImageSquare, MagnifyingGlassSearch, Nodes, Pencil, Plus, ShieldExclamation, Sparkle } from "../icons";
import { FIXED_JOBS, IMAGES_JOB, REVIEW_JOB } from "../../../shared/routing";
import { SettingsSection } from "./parts";
import { type Job, type Now, ROUTING_ROWS } from "./routing";
import { OrderList } from "./routing-order";

/** A seed job keeps its icon by its name; any other job has the plain one [D392 P2]. */
const ICONS: Readonly<Record<string, ComponentType<IconProps>>> = {
  "Write code": Code,
  "Look into the codebase": MagnifyingGlassSearch,
  "Research the web": Globe,
  "Plan and orchestrate": Nodes,
  "Quick actions": Bolt,
  [REVIEW_JOB]: ShieldExclamation,
  [IMAGES_JOB]: ImageSquare,
};

const BLANK: Job = { name: "", for: "", entries: [] };

/**
 * Jobs: one card, each job a block: its header, then its editor when open and its order, which the header folds; all
 * start folded [D383, D425, D321]. New job adds a block with its editor; Rust's refusals show in the editor [D388 Q14].
 */
export function Jobs({
  jobs,
  now,
  groups,
  failed,
  editing,
  draft,
  onEditing,
  onDraft,
  onSave,
}: {
  jobs: Job[];
  now?: Now;
  groups: ModelGroup[];
  failed: string | null;
  editing: string | null;
  draft: Job | null;
  onEditing: (job: string | null) => void;
  onDraft: (job: Job | null) => void;
  onSave: (jobs: Job[], optimistic?: boolean) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const draftBlock = useRef<HTMLDivElement>(null);
  const draftOpen = draft !== null;
  useEffect(() => {
    if (draftOpen) draftBlock.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [draftOpen]);
  // Images picks only from the models that make images.
  const drawing = groups.map((group) => ({ ...group, models: group.models.filter((model) => model.draws) })).filter((group) => group.models.length > 0);
  const put = (name: string, next: Job, optimistic = true) => onSave(jobs.map((job) => (job.name === name ? next : job)), optimistic);
  const add = async (job: Job) => {
    if (busy) return;
    setBusy(true);
    const ok = await onSave([...jobs, job], false);
    setBusy(false);
    if (ok) onDraft(null);
  };
  const saveEdit = async (name: string, next: Job) => {
    if (busy) return;
    setBusy(true);
    const ok = await put(name, next, false);
    setBusy(false);
    if (ok) onEditing(null);
  };
  return (
    <SettingsSection
      title={ROUTING_ROWS.jobs.label}
      description={ROUTING_ROWS.jobs.description}
      setting={ROUTING_ROWS.jobs.label}
      actions={
        <Button
          variant="soft"
          size="sm"
          data-slot="new-job"
          disabled={busy}
          onClick={() => {
            onEditing(null);
            onDraft(BLANK);
          }}
        >
          <Plus aria-hidden />
          New job
        </Button>
      }
    >
      <SettingsCard inset data-slot="jobs">
        {jobs.map((job) => {
          const open = editing === job.name;
          return (
            <JobBlock
              key={job.name}
              job={job}
              setting={job.name === IMAGES_JOB ? ROUTING_ROWS.images.label : undefined}
              runs={now?.[job.name]?.runs}
              editing={open}
              onEdit={() => {
                onDraft(null);
                onEditing(open ? null : job.name);
              }}
            >
              {open && (
                <JobEditor
                  key={job.name}
                  job={job}
                  error={failed}
                  busy={busy}
                  onCommit={(next) => void saveEdit(job.name, next)}
                  onCancel={() => onEditing(null)}
                  actions={
                    !Object.hasOwn(FIXED_JOBS, job.name) && (
                      <Button
                        variant="soft-destructive"
                        size="sm"
                        disabled={busy}
                        onClick={() => {
                          onEditing(null);
                          void onSave(jobs.filter((other) => other !== job));
                        }}
                      >
                        Delete job
                      </Button>
                    )
                  }
                />
              )}
              <OrderList
                title={job.name}
                order={job.entries}
                minEntries={job.name === IMAGES_JOB ? 0 : 1}
                states={now?.[job.name]?.entries}
                groups={job.name === IMAGES_JOB ? drawing : groups}
                onSave={(entries) => void put(job.name, { ...job, entries })}
              />
            </JobBlock>
          );
        })}
        {draft && (
          <div ref={draftBlock} data-slot="job" className="flex flex-col">
            <JobHead job={draft} />
            <JobEditor
              job={draft}
              isNew
              formId="new-job-form"
              busy={busy}
              onType={onDraft}
              onCommit={(next) => void add(next)}
              onCancel={() => onDraft(null)}
            />
            <OrderList
              title={draft.name || "New job"}
              order={draft.entries}
              minEntries={0}
              emptyHint="Add at least one model so agents can run this job."
              groups={groups}
              onSave={(entries) => onDraft({ ...draft, entries })}
            />
            <div className="flex flex-col gap-2 ps-7.5 pt-1 pb-4">
              <ErrorLine error={failed} />
              <div className="flex items-center gap-2">
                <Button variant="soft" size="sm" type="submit" form="new-job-form" disabled={busy}>
                  {busy ? "Adding…" : "Add job"}
                </Button>
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => onDraft(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          </div>
        )}
      </SettingsCard>
    </SettingsSection>
  );
}

/** A job's header: its icon, name and line, and what it `runs` now; with `open`, it folds the block's body and its chevron shows which way. */
function JobHead({ job, runs, open, children }: { job: Job; runs?: string; open?: boolean; children?: ReactNode }) {
  const Icon = (Object.hasOwn(ICONS, job.name) && ICONS[job.name]) || Sparkle;
  const words = (
    <>
      <Icon aria-hidden className="size-4 shrink-0 text-quiet-foreground" />
      <RowText title={job.name || "New job"} line={job.for} />
      {runs && <span className="max-w-1/2 text-end text-xs text-muted-foreground">{runs}</span>}
    </>
  );
  return (
    <div data-slot="job-head" className="flex items-center gap-3.5 py-3.5">
      {open === undefined ? (
        <span className="flex min-w-0 flex-1 items-center gap-3.5">{words}</span>
      ) : (
        <CollapsibleTrigger className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-control text-start focus-visible:focus-ring">
          {words}
          <ChevronRight aria-hidden className={cx("size-icon-sm shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        </CollapsibleTrigger>
      )}
      {children}
    </div>
  );
}

/** A job in the card: its header folds its editor and order. An open editor keeps it unfolded; folding closes it [D425]. */
function JobBlock({ job, setting, runs, editing, onEdit, children }: { job: Job; setting?: string; runs?: string; editing: boolean; onEdit: () => void; children: ReactNode }) {
  const [shown, setShown] = useState(editing);
  const open = shown || editing;
  const fold = (next: boolean) => {
    setShown(next);
    if (!next && editing) onEdit();
  };
  return (
    <Collapsible open={open} onOpenChange={fold} data-slot="job" data-setting={setting} className="flex flex-col">
      <JobHead job={job} runs={runs} open={open}>
        <TooltipIconButton
          tooltip="Edit job"
          aria-label={`Edit ${job.name}`}
          aria-expanded={editing}
          onClick={() => {
            setShown(true);
            onEdit();
          }}
          className="shrink-0 text-muted-foreground"
        >
          <Pencil />
        </TooltipIconButton>
      </JobHead>
      <CollapsibleContent className="flex flex-col">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/**
 * The editor, in the block over its order: Name and "Use this for", with explicit Save/Add job and Cancel buttons
 * [D384, D387]. A default job's name can't change, and says why.
 */
function JobEditor({
  job,
  isNew = false,
  formId,
  error = null,
  busy = false,
  onType,
  onCommit,
  onCancel,
  actions,
}: {
  job: Job;
  isNew?: boolean;
  formId?: string;
  error?: string | null;
  busy?: boolean;
  onType?: (job: Job) => void;
  onCommit: (job: Job) => void;
  onCancel: () => void;
  actions?: ReactNode;
}) {
  const [typed, setTyped] = useState({ name: job.name, for: job.for });
  const fixed = !isNew && Object.hasOwn(FIXED_JOBS, job.name) ? FIXED_JOBS[job.name] : undefined;
  const changed = typed.name !== job.name || typed.for !== job.for;
  const type = (next: { name: string; for: string }) => {
    setTyped(next);
    onType?.({ ...job, ...next });
  };
  const commit = () => {
    if (busy || (!isNew && !changed)) return;
    onCommit({ ...job, name: typed.name, for: typed.for });
  };
  return (
    <form
      id={formId}
      data-slot="job-editor"
      className="flex flex-col gap-2 ps-7.5 pb-3"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      <label className="flex flex-col gap-2">
        <span className="text-label text-quiet-foreground">Name</span>
        <Input
          autoFocus={isNew}
          placeholder={isNew ? "e.g. Security audit" : undefined}
          value={typed.name}
          readOnly={Boolean(fixed)}
          disabled={busy}
          onValueChange={(name) => type({ ...typed, name })}
        />
      </label>
      {fixed && <p className="text-xs text-quiet-foreground">{fixed}</p>}
      <label className="flex flex-col gap-2 pt-2">
        <span className="text-label text-quiet-foreground">Use this for · what your agents read to pick it</span>
        <Input
          autoFocus={!isNew && Boolean(fixed)}
          placeholder={isNew ? "e.g. Reviewing auth, permissions, and secrets" : undefined}
          value={typed.for}
          disabled={busy}
          onValueChange={(line) => type({ ...typed, for: line })}
        />
      </label>
      {!isNew && (
        <>
          <ErrorLine error={error} />
          <div className="flex items-center gap-2 pt-2">
            <Button variant="soft" size="sm" type="submit" disabled={busy || !changed}>
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            {actions}
          </div>
        </>
      )}
      <p className="pt-4 text-label text-quiet-foreground">Models, tried in order · the next runs only when one is out of quota or can't run</p>
    </form>
  );
}
