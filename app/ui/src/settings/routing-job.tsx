import { type ComponentType, type ReactNode, useState } from "react";

import {
  fixedReason,
  IMAGES_ID,
  type Job,
  MAX_JOB_FOR,
  MAX_JOB_INSTRUCTIONS,
  MAX_JOB_NAME,
  type NowJob,
  ORCHESTRATE_ID,
  REVIEW_ID,
} from "../../../shared/routing";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { effortLabel, type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { RowText } from "../components/settings-card";
import { StateDot } from "../components/state-dot";
import { Textarea } from "../components/textarea";
import { Bolt, ChevronRight, Code, Globe, type IconProps, ImageSquare, MagnifyingGlassSearch, ShieldExclamation, Shuffle, Sparkle } from "../icons";

/** Built-in jobs keep their icon by stable id; custom jobs get Sparkle. */
const ICONS: Readonly<Record<string, ComponentType<IconProps>>> = {
  [ORCHESTRATE_ID]: Shuffle,
  code: Code,
  debug: MagnifyingGlassSearch,
  quick: Bolt,
  web: Globe,
  drive: Bolt,
  [REVIEW_ID]: ShieldExclamation,
  [IMAGES_ID]: ImageSquare,
};

/** One expandable job row inside `SettingsCard`: icon tile, title, live active chip + fallback marks, chevron. */
export function JobBlock({
  job,
  title,
  description,
  badge,
  setting,
  now,
  groups,
  editing,
  defaultOpen = false,
  onCloseEdit,
  leading,
  headerAction,
  children,
}: {
  job: Job;
  title?: string;
  description?: string;
  badge?: string;
  setting?: string;
  now?: NowJob;
  groups: ModelGroup[];
  editing: boolean;
  defaultOpen?: boolean;
  onCloseEdit?: () => void;
  leading?: ReactNode;
  headerAction?: ReactNode;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(defaultOpen || editing);
  const open = shown || editing;
  const fold = (next: boolean) => {
    setShown(next);
    if (!next && editing) onCloseEdit?.();
  };
  const Icon = (Object.hasOwn(ICONS, job.id) && ICONS[job.id]) || Sparkle;
  const markOf = (agent: string) => groups.find((group) => group.provider === agent)?.mark ?? null;
  const active = now?.active ?? null;
  const skipped = now?.skipped ?? null;
  const isReview = job.id === REVIEW_ID;
  const fallbacks = job.entries
    .filter((entry) => !active || entry.agent !== active.agent || entry.model !== active.model)
    .slice(0, 3);

  return (
    <div data-slot="job" data-open={open ? "" : undefined} data-setting={setting} className="flex flex-col">
      <div data-slot="job-head" className="flex items-center gap-2.5 px-4 py-3 transition-colors hover:bg-fill-subtle">
        {leading}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => fold(!open)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 rounded-control text-start focus-visible:focus-ring"
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-nav bg-fill text-foreground">
            <Icon aria-hidden className="size-4" />
          </span>
          <RowText
            truncate
            title={
              <span className="flex items-center gap-2">
                <span className="truncate">{title ?? job.name}</span>
                {badge && (
                  <Badge variant="secondary" className="shrink-0 text-2xs font-normal">
                    {badge}
                  </Badge>
                )}
              </span>
            }
            line={description ?? job.for}
          />
          <span className="flex shrink-0 items-center gap-2">
            {isReview ? (
              <span className="flex items-center gap-1" title={now?.runs}>
                {job.entries.slice(0, 4).map((entry) => (
                  <ProviderMark key={`${entry.agent}/${entry.model}`} mark={markOf(entry.agent)} className="size-3.5" />
                ))}
              </span>
            ) : active ? (
              <>
                <span
                  title={skipped ? `${skipped.name}: ${skipped.reason}` : now?.runs}
                  className={cx(
                    "inline-flex h-6 items-center gap-1.5 rounded-capsule px-2.5 text-xs",
                    skipped ? "bg-warning-wash text-warning" : "bg-fill text-foreground",
                  )}
                >
                  <StateDot tone={skipped ? "needs" : "ready"} />
                  <ProviderMark mark={markOf(active.agent)} className="size-3.5" />
                  <span className="max-w-36 truncate">{active.name}</span>
                  {(active.effort || active.auto) && (
                    <span className="text-muted-foreground">· {active.effort ? effortLabel(active.effort) : "Auto"}</span>
                  )}
                </span>
                {fallbacks.length > 0 && (
                  <span className="flex items-center gap-1 opacity-disabled" title="Fallback models">
                    {fallbacks.map((entry) => (
                      <ProviderMark key={`${entry.agent}/${entry.model}`} mark={markOf(entry.agent)} className="size-3.5" />
                    ))}
                  </span>
                )}
              </>
            ) : (
              <span className="inline-flex h-6 items-center gap-1.5 rounded-capsule bg-fill px-2.5 text-xs text-muted-foreground">
                <StateDot tone={job.entries.length > 0 ? "needs" : "off"} />
                <span>{now?.runs ?? "No model"}</span>
              </span>
            )}
          </span>
        </button>
        {headerAction}
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? `Collapse ${title ?? job.name}` : `Expand ${title ?? job.name}`}
          onClick={() => fold(!open)}
          className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-control text-muted-foreground focus-visible:focus-ring"
        >
          <ChevronRight aria-hidden className={cx("size-icon-sm transition-transform", open && "rotate-90")} />
        </button>
      </div>
      <div data-slot="collapsible-content" inert={!open} className="fold-motion">
        <div className="flex min-h-0 flex-col overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

/** Inline editor for job name, "Use this for" description, and optional instructions. */
export function JobEditor({
  job,
  isNew = false,
  instructionsOnly = false,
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
  instructionsOnly?: boolean;
  formId?: string;
  error?: string | null;
  busy?: boolean;
  onType?: (job: Job) => void;
  onCommit: (job: Job) => void;
  onCancel: () => void;
  actions?: ReactNode;
}) {
  const initialInstructions = job.instructions ?? "";
  const [typed, setTyped] = useState({ name: job.name, for: job.for, instructions: initialInstructions });
  const fixed = !isNew ? fixedReason(job) : undefined;
  const changed = instructionsOnly
    ? typed.instructions !== initialInstructions
    : typed.name !== job.name || typed.for !== job.for || typed.instructions !== initialInstructions;
  const type = (next: { name: string; for: string; instructions: string }) => {
    setTyped(next);
    onType?.({ ...job, ...next });
  };
  const commit = () => {
    if (busy || (!isNew && !changed)) return;
    onCommit(
      instructionsOnly
        ? { ...job, instructions: typed.instructions }
        : { ...job, name: typed.name, for: typed.for, instructions: typed.instructions },
    );
  };
  return (
    <form
      id={formId}
      data-slot="job-editor"
      className="flex flex-col gap-2.5 pb-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
      onSubmit={(event) => {
        event.preventDefault();
        commit();
      }}
    >
      {!instructionsOnly && (
        <>
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-xs text-quiet-foreground">
              <span>Name</span>
              {!fixed && (
                <span className="font-mono text-2xs tabular-nums">
                  {typed.name.length}/{MAX_JOB_NAME}
                </span>
              )}
            </span>
            <Input
              autoFocus={isNew}
              placeholder={isNew ? "e.g. Frontend & UI" : undefined}
              maxLength={MAX_JOB_NAME}
              value={typed.name}
              readOnly={Boolean(fixed)}
              disabled={busy}
              onValueChange={(name) => type({ ...typed, name })}
            />
          </label>
          {fixed && <p className="text-xs text-quiet-foreground">{fixed}</p>}
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center justify-between text-xs text-quiet-foreground">
              <span>Use this for · read live by running leads</span>
              <span className="font-mono text-2xs tabular-nums">
                {typed.for.length}/{MAX_JOB_FOR}
              </span>
            </span>
            <Input
              autoFocus={!isNew && Boolean(fixed)}
              placeholder={isNew ? "e.g. Building layouts, styling, components, and visual polish." : undefined}
              maxLength={MAX_JOB_FOR}
              value={typed.for}
              disabled={busy}
              onValueChange={(line) => type({ ...typed, for: line })}
            />
          </label>
        </>
      )}
      <label className="flex flex-col gap-1.5">
        <span className="flex items-center justify-between text-xs text-quiet-foreground">
          <span>Instructions · optional, clear to leave blank</span>
          <span className="font-mono text-2xs tabular-nums">
            {typed.instructions.length}/{MAX_JOB_INSTRUCTIONS}
          </span>
        </span>
        <Textarea
          autoFocus={instructionsOnly}
          rows={3}
          placeholder="Optional guidance sent to agents running this job."
          maxLength={MAX_JOB_INSTRUCTIONS}
          value={typed.instructions}
          disabled={busy}
          onChange={(event) => type({ ...typed, instructions: event.target.value })}
        />
      </label>
      {!isNew && (
        <>
          <ErrorLine error={error} />
          <div className="flex items-center gap-2 pt-1">
            <Button variant="default" size="sm" type="submit" disabled={busy || !changed}>
              {busy ? "Saving…" : "Save"}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            {actions}
          </div>
        </>
      )}
    </form>
  );
}
