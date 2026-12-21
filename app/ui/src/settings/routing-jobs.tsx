import { DragDropProvider } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { useEffect, useRef, useState } from "react";

import {
  fixedReason,
  IMAGES_ID,
  isSystemJob,
  type Job,
  JOB_TEMPLATES,
  MAX_JOBS,
  type Now,
  type NowJob,
  ORCHESTRATE_ID,
  REVIEW_ID,
  ROUTING_ROWS,
} from "../../../shared/routing";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import type { ModelGroup } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { grab } from "../components/grab";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Plus } from "../icons";
import { DragDots } from "../icons/note";
import { SettingsSection } from "./parts";
import { JobBlock, JobEditor } from "./routing-job";
import { OrderList } from "./routing-order";

const BLANK: Job = { id: "", name: "", for: "", instructions: "", entries: [] };

/** Picks a sensible starter model for a 1-click template from the user's enabled models. */
function defaultEntry(groups: ModelGroup[]) {
  const usable = groups.find((group) => !group.unavailable && group.models.length > 0);
  const model = usable?.models.find((each) => each.default) ?? usable?.models[0];
  return usable && model ? [{ agent: usable.provider, model: model.id, effort: null }] : [];
}

/**
 * Work jobs + System jobs (Adversarial review with integrated switch, and Images), styled to match
 * `Providers` and `AccountRow`: hoverable accordion rows with live active-model pills, drag-to-reorder
 * work jobs, 1-click starter templates on `+ New job`, and confirmed delete for custom jobs.
 */
export function Jobs({
  jobs,
  now,
  review,
  reviewNote,
  groups,
  failed,
  editing,
  draft,
  onEditing,
  onDraft,
  onSave,
  onReview,
}: {
  jobs: Job[];
  now?: Now;
  review: boolean;
  reviewNote: string;
  groups: ModelGroup[];
  failed: { text: string; target: string } | null;
  editing: string | null;
  draft: Job | null;
  onEditing: (id: string | null) => void;
  onDraft: (job: Job | null) => void;
  onSave: (apply: (jobs: Job[]) => Job[], target: string, optimistic?: boolean) => Promise<boolean>;
  onReview: (on: boolean) => Promise<boolean>;
}) {
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<Job | null>(null);
  const [templateSeq, setTemplateSeq] = useState(0);
  const draftBlock = useRef<HTMLDivElement>(null);
  const draftOpen = draft !== null;
  useEffect(() => {
    if (draftOpen) draftBlock.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [draftOpen]);

  const workJobs = jobs.filter((job) => !isSystemJob(job));
  const systemJobs = jobs.filter(isSystemJob);
  const atLimit = jobs.filter((job) => job.id !== IMAGES_ID).length >= MAX_JOBS;
  // Images picks only from models that make images.
  const drawing = groups
    .map((group) => ({ ...group, models: group.models.filter((model) => model.draws) }))
    .filter((group) => !group.unavailable && group.models.length > 0);

  const patchJob = (id: string, update: (job: Job) => Job, optimistic = true) =>
    onSave((cur) => cur.map((job) => (job.id === id ? update(job) : job)), id, optimistic);

  const moveWork = (id: string, to: number) => {
    const from = workJobs.findIndex((job) => job.id === id);
    if (from < 0 || from === to) return;
    void onSave((cur) => {
      const work = cur.filter((job) => !isSystemJob(job));
      const system = cur.filter(isSystemJob);
      const idx = work.findIndex((job) => job.id === id);
      if (idx < 0 || idx === to) return cur;
      const [moved] = work.splice(idx, 1);
      if (!moved) return cur;
      work.splice(Math.min(to, work.length), 0, moved);
      return [...work, ...system];
    }, "work");
  };

  const add = async (job: Job) => {
    if (busy) return;
    setBusy(true);
    const ok = await onSave((cur) => [...cur.filter((each) => !isSystemJob(each)), job, ...cur.filter(isSystemJob)], "draft", false);
    setBusy(false);
    if (ok) onDraft(null);
  };

  const saveEdit = async (id: string, next: Job, instructionsOnly = false) => {
    if (busy) return;
    setBusy(true);
    const ok = await patchJob(
      id,
      (cur) =>
        instructionsOnly
          ? { ...cur, instructions: next.instructions }
          : { ...cur, name: next.name, for: next.for, instructions: next.instructions },
      false,
    );
    setBusy(false);
    if (ok) onEditing(null);
  };

  const deleteConfirmed = async () => {
    if (!confirmDelete || busy) return;
    setBusy(true);
    const victim = confirmDelete;
    const ok = await onSave((cur) => cur.filter((job) => job.id !== victim.id), victim.id, false);
    setBusy(false);
    if (ok) {
      if (editing === victim.id) onEditing(null);
      setConfirmDelete(null);
    }
  };

  const errorFor = (target: string) => (failed?.target === target ? failed.text : null);

  return (
    <>
      <SettingsSection
        title={ROUTING_ROWS.jobs.label}
        description={ROUTING_ROWS.jobs.description}
        setting={ROUTING_ROWS.jobs.label}
        actions={
          <Button
            variant="soft"
            size="sm"
            data-slot="new-job"
            disabled={busy || atLimit}
            title={atLimit ? `Up to ${MAX_JOBS} jobs` : undefined}
            onClick={() => {
              onEditing(null);
              onDraft(draft ? null : { ...BLANK, entries: defaultEntry(groups) });
            }}
          >
            <Plus aria-hidden />
            New job
          </Button>
        }
      >
        <SettingsCard className="settings-rows-flush" data-slot="jobs">
          <DragDropProvider
            onDragStart={() => grab(true)}
            onDragEnd={({ operation, canceled }) => {
              grab(false);
              const { source } = operation;
              const raw = String(source?.id ?? "");
              const id = raw.startsWith("job:") ? raw.slice(4) : raw;
              if (!canceled && isSortable(source) && source.index !== source.initialIndex) moveWork(id, source.index);
            }}
          >
            {workJobs.map((job, index) => (
              <SortableJobBlock
                key={job.id}
                job={job}
                index={index}
                count={workJobs.length}
                now={now?.[job.name]}
                groups={groups}
                editing={editing === job.id}
                error={errorFor(job.id)}
                busy={busy}
                onMove={(to) => moveWork(job.id, to)}
                onEdit={() => {
                  onDraft(null);
                  onEditing(editing === job.id ? null : job.id);
                }}
                onCommit={(next) => void saveEdit(job.id, next)}
                onCancel={() => onEditing(null)}
                onDelete={() => setConfirmDelete(job)}
                onEntries={(entries) => void patchJob(job.id, (cur) => ({ ...cur, entries }))}
              />
            ))}
          </DragDropProvider>
          {draft && (
            <div ref={draftBlock} data-slot="job" className="flex flex-col px-4 py-3.5">
              <div className="flex flex-col gap-2 pb-3">
                <span className="font-mono text-2xs font-medium tracking-wide text-quiet-foreground uppercase">
                  Start from a template or write your own
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {JOB_TEMPLATES.filter((tpl) => !jobs.some((j) => j.name.toLowerCase() === tpl.name.toLowerCase())).map((tpl) => (
                    <Button
                      key={tpl.name}
                      variant="soft"
                      size="xs"
                      disabled={busy}
                      onClick={() => {
                        setTemplateSeq((n) => n + 1);
                        onDraft({ ...draft, name: tpl.name, for: tpl.for });
                      }}
                    >
                      <Plus aria-hidden className="size-3" />
                      {tpl.name}
                    </Button>
                  ))}
                </div>
              </div>
              <JobEditor
                key={templateSeq}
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
                showEffortHint
                emptyHint="Add at least one model so agents can run this job."
                groups={groups}
                onSave={(entries) => onDraft({ ...draft, entries })}
              />
              <div className="flex flex-col gap-2 pt-3">
                <ErrorLine error={errorFor("draft")} />
                <div className="flex items-center gap-2">
                  <Button variant="default" size="sm" type="submit" form="new-job-form" disabled={busy}>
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

      <SettingsSection title="System jobs" description="Built-in checks and media tools with their own rules.">
        <SettingsCard className="settings-rows-flush" data-slot="system-jobs">
          {systemJobs.map((job) => {
            const isReview = job.id === REVIEW_ID;
            const isImages = job.id === IMAGES_ID;
            const editingSystem = editing === job.id;
            const systemError = errorFor(job.id);
            return (
              <JobBlock
                key={job.id}
                job={job}
                title={isReview ? ROUTING_ROWS.review.label : job.name}
                description={isReview ? ROUTING_ROWS.review.description : job.for}
                badge={isReview ? "Cross-company" : undefined}
                setting={isReview ? ROUTING_ROWS.review.label : isImages ? ROUTING_ROWS.images.label : undefined}
                now={now?.[job.name]}
                groups={groups}
                editing={editingSystem}
                onCloseEdit={() => onEditing(null)}
                headerAction={
                  isReview ? (
                    <span onClick={(event) => event.stopPropagation()}>
                      <Switch aria-label={ROUTING_ROWS.review.label} checked={review} onCheckedChange={(on) => void onReview(on)} />
                    </span>
                  ) : undefined
                }
              >
                <div className="flex flex-col gap-1.5 ps-11.5 pe-4 pt-1 pb-3.5">
                  {editingSystem ? (
                    <JobEditor
                      key={job.id}
                      job={job}
                      instructionsOnly
                      error={systemError}
                      busy={busy}
                      onCommit={(next) => void saveEdit(job.id, next, true)}
                      onCancel={() => onEditing(null)}
                    />
                  ) : (
                    <>
                      <div className="flex items-center justify-between gap-3 pt-0.5">
                        <span className="font-mono text-2xs font-medium tracking-wide text-quiet-foreground uppercase">
                          {isReview ? "Picks the first model on another company than the author" : "Image-generating models only"}
                        </span>
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            onDraft(null);
                            onEditing(job.id);
                          }}
                        >
                          Edit instructions
                        </Button>
                      </div>
                      {job.instructions?.trim() && <p className="line-clamp-2 text-xs text-muted-foreground">{job.instructions}</p>}
                      <ErrorLine error={systemError} />
                    </>
                  )}
                  <OrderList
                    title={job.name}
                    order={job.entries}
                    minEntries={isImages ? 0 : 1}
                    showEffortHint={!isImages}
                    emptyHint={isImages ? "No enabled agent currently offers an image-generating model. Enable one in Providers." : undefined}
                    states={now?.[job.name]?.entries}
                    groups={isImages ? drawing : groups}
                    onSave={(entries) => void patchJob(job.id, (cur) => ({ ...cur, entries }))}
                  />
                </div>
              </JobBlock>
            );
          })}
        </SettingsCard>
        {reviewNote && <p className="px-1 text-label text-quiet-foreground">{reviewNote}</p>}
      </SettingsSection>

      <ConfirmDialog
        open={confirmDelete !== null}
        onOpenChange={(open) => !open && setConfirmDelete(null)}
        busy={busy}
        destructive
        title={confirmDelete ? `Delete "${confirmDelete.name}"?` : null}
        description="Running leads will stop routing new workers to this job. Workers already started keep running."
        confirm="Delete job"
        onConfirm={() => void deleteConfirmed()}
      />
    </>
  );
}

/** Drag-sortable work job accordion item. */
function SortableJobBlock({
  job,
  index,
  count,
  now,
  groups,
  editing,
  error,
  busy,
  onMove,
  onEdit,
  onCommit,
  onCancel,
  onDelete,
  onEntries,
}: {
  job: Job;
  index: number;
  count: number;
  now?: NowJob;
  groups: ModelGroup[];
  editing: boolean;
  error: string | null;
  busy: boolean;
  onMove: (to: number) => void;
  onEdit: () => void;
  onCommit: (next: Job) => void;
  onCancel: () => void;
  onDelete: () => void;
  onEntries: (entries: Job["entries"]) => void;
}) {
  const { ref, handleRef, isDragging } = useSortable({ id: `job:${job.id}`, index, disabled: count < 2 });
  const custom = !fixedReason(job);
  const isOrchestrate = job.id === ORCHESTRATE_ID;
  return (
    <div ref={ref} className={cx(isDragging && "bg-fill-hover")}>
      <JobBlock
        job={job}
        badge={custom ? "Custom" : isOrchestrate ? "Lead backups" : undefined}
        now={now}
        groups={groups}
        editing={editing}
        defaultOpen={index === 0}
        onCloseEdit={onCancel}
        leading={
          <button
            ref={handleRef}
            type="button"
            aria-label={`Reorder ${job.name} (${index + 1} of ${count}); drag, or press up and down`}
            title="Drag to reorder job priority, or focus and press ↑ ↓"
            disabled={count < 2}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              const to = index + (event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0);
              if (isDragging || to === index || to < 0 || to >= count) return;
              event.preventDefault();
              onMove(to);
              const grip = event.currentTarget;
              requestAnimationFrame(() => grip.focus());
            }}
            className="flex h-8 shrink-0 cursor-grab touch-none items-center px-0.5 text-muted-foreground opacity-disabled transition-opacity hover:opacity-100 active:cursor-grabbing disabled:cursor-default focus-visible:opacity-100 focus-visible:focus-ring"
          >
            <DragDots className="h-3.5 w-2.5" />
          </button>
        }
      >
        <div className="flex flex-col gap-2 ps-14 pe-4 pt-1 pb-3.5">
          {editing ? (
            <JobEditor
              key={job.id}
              job={job}
              error={error}
              busy={busy}
              onCommit={onCommit}
              onCancel={onCancel}
              actions={
                custom && (
                  <Button variant="soft-destructive" size="sm" disabled={busy} className="ms-auto" onClick={onDelete}>
                    Delete job
                  </Button>
                )
              }
            />
          ) : (
            <>
              <div className="flex items-center justify-between gap-3 pt-0.5">
                <span className="font-mono text-2xs font-medium tracking-wide text-quiet-foreground uppercase">
                  {isOrchestrate
                    ? "Model order · also orders lead backup providers when other accounts run out"
                    : "Model order · tries next only when full or unavailable"}
                </span>
                <Button variant="ghost" size="xs" onClick={onEdit}>
                  {custom ? "Edit job" : "Edit details"}
                </Button>
              </div>
              {job.instructions?.trim() && <p className="line-clamp-2 text-xs text-muted-foreground">{job.instructions}</p>}
              <ErrorLine error={error} />
            </>
          )}
          <OrderList
            title={job.name}
            order={job.entries}
            minEntries={1}
            showEffortHint
            states={now?.entries}
            groups={groups}
            onSave={onEntries}
          />
        </div>
      </JobBlock>
    </div>
  );
}
