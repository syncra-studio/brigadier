import { type ReactNode, useEffect, useMemo, useState } from "react";

import { branchSince, REVIEW_SCOPES, REVIEW_WORDS } from "../../../shared/words";
import { ChevronDown, ChevronDownUp, ChevronUpDown, Compare, Reload, Text } from "../icons";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { EmptyState } from "../components/empty-state";
import { Skeleton } from "../components/skeleton";
import { useKept } from "../thread/kept";
import { BriefStrip, noTurnWords } from "./brief";
import type { LineRange } from "./diff-view";
import { FileSection, type OpenIn } from "./file-section";
import { askedScope, type DiffComment, type FileContents, type PatchContents, type Review, type ReviewFile, type ReviewScope } from "./types";

/**
 * The Review tab (old ReviewTab), a main-area tab (D1032): a scope's diffs, each file under a sticky header, unified
 * by default with split and wrap. Unwired: what it shows and what it asks come through props (D388).
 */

type ReviewTabProps = {
  scope: ReviewScope;
  /** Its tab's. */
  id?: string;
  /** None where the scope is fixed (a PR's Files changed): no scope menu then. */
  onScope?: (scope: ReviewScope) => void;
  /** The scope's file list with counts; null until it first arrives. */
  review: Review | null;
  /** Each file's contents as they arrive, after the list (D1036), or why one couldn't be read. */
  contents: ReadonlyMap<string, FileContents | PatchContents | { error: string }>;
  /** Why the list couldn't be read. The last list stays under it. */
  error: string | null;
  /** A read in flight: Refresh spins. */
  loading: boolean;
  /** The daemon is there: off, the diff stays (D30). */
  connected: boolean;
  onRefresh: () => void;
  /** Ask for a file's contents when it's opened or retried (D1036). */
  onLoad: (path: string, force?: boolean) => void;
  /** Reports currently expanded file paths so refreshes only reload visible diffs. */
  onExpanded?: (paths: ReadonlySet<string>) => void;
  onOpenIn?: (path: string, where: OpenIn) => void;
  comments: readonly DiffComment[];
  /** None where a comment couldn't reach the agent: no line picking then. */
  onComment?: (comment: DiffComment) => void;
  onRemoveComment: (id: string) => void;
  /** The comment being written, kept through a restart (D1195): its file, lines and words. */
  draft?: { path: string; range: LineRange; text: string } | null;
  onDraft?: (draft: { path: string; range: LineRange; text: string } | null) => void;
  /** The file it was opened on: shown open whatever else waits behind the one click. */
  target?: string;
  /** Under the last file: what the list leaves out. */
  more?: ReactNode;
};

const SCOPES: { value: ReviewScope; label: (base: string | null) => string }[] = [
  { value: "last", label: () => REVIEW_SCOPES.last },
  { value: "uncommitted", label: () => REVIEW_SCOPES.uncommitted },
  { value: "staged", label: () => REVIEW_SCOPES.staged },
  { value: "unstaged", label: () => REVIEW_SCOPES.unstaged },
  { value: "branch", label: branchSince },
];

/** What's folded and opened in each Review tab, by its tab: drawn anew, its diffs are as they were left. */
const folds = new Map<string | undefined, { folded: ReadonlySet<string>; opened: ReadonlySet<string> }>();

export function ReviewTab(props: ReviewTabProps) {
  const { scope, review, contents, error, loading, connected, target } = props;
  // How diffs are drawn, kept while the app runs (the old review options).
  const [wrap, setWrap] = useKept("review-wrap");
  const [split, setSplit] = useKept("review-split");
  // A large file starts folded until opened; any other only once folded.
  const last = folds.get(props.id);
  const [folded, setFolded] = useState<ReadonlySet<string>>(last?.folded ?? new Set());
  const [opened, setOpened] = useState<ReadonlySet<string>>(last?.opened ?? new Set(target ? [target] : []));
  useEffect(() => void folds.set(props.id, { folded, opened }), [folded, opened]);
  // The file list is the one click down to each diff (D1188, D1242).
  useEffect(() => {
    if (!target) return;
    setOpened((current) => new Set([...current, target]));
  }, [target]);
  const files = review?.files ?? [];
  // The file a comment is being written on stays open, so its box comes back after a restart.
  const isCollapsed = (file: ReviewFile) => folded.has(file.path) || (!opened.has(file.path) && props.draft?.path !== file.path);
  const allCollapsed = files.length > 0 && files.every(isCollapsed);
  const open = (shown: readonly ReviewFile[]) => {
    setOpened((current) => new Set([...current, ...shown.map((file) => file.path)]));
    setFolded((current) => new Set([...current].filter((path) => !shown.some((file) => file.path === path))));
  };
  const look = useMemo(() => ({ numbered: true, split, wrap, words: true }), [split, wrap]);
  const expanded = useMemo(() => {
    const set = new Set<string>();
    for (const file of files) if (!folded.has(file.path) && (opened.has(file.path) || props.draft?.path === file.path)) set.add(file.path);
    return set;
  }, [files, opened, folded, props.draft?.path]);
  useEffect(() => {
    props.onExpanded?.(expanded);
  }, [expanded]);
  // Any opened non-binary file without its contents asks for them lazily on expand, refresh, or reconnect (D1036).
  useEffect(() => {
    if (loading || !connected) return;
    for (const file of files) if (!file.binary && expanded.has(file.path) && !contents.has(file.path)) props.onLoad(file.path);
  }, [review, contents, loading, connected, expanded]);
  // A night is offered where its morning opened it, a turn where its answer did.
  const asked = askedScope(scope);
  const scopes = asked ? [{ value: scope, label: () => asked }, ...SCOPES] : SCOPES;
  const label = scopes.find((entry) => entry.value === scope)?.label(review?.base ?? null);

  return (
    <div data-slot="review-tab" data-split={split || undefined} className="flex min-h-0 flex-1 flex-col bg-background">
      <div className="flex h-panel-header shrink-0 items-center gap-1 border-b border-border px-2">
        {props.onScope && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger className="flex h-control-xs cursor-pointer items-center gap-1 rounded-control px-1.5 text-sm text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring aria-expanded:bg-fill">
              {label}
              <ChevronDown className="size-icon-xs" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuRadioGroup value={scope} onValueChange={(value: ReviewScope) => props.onScope?.(value)}>
                {scopes.map((entry) => (
                  <DropdownMenuRadioItem key={entry.value} value={entry.value}>
                    {entry.label(review?.base ?? null)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {!connected && <span className="px-1.5 text-xs text-muted-foreground">Reconnecting…</span>}
        <div className="flex-1" />
        <TooltipIconButton tooltip="Refresh" size="icon-sm" disabled={!connected} onClick={props.onRefresh}>
          <Reload className={cx(loading && "animate-spin motion-reduce:animate-none")} />
        </TooltipIconButton>
        <Toggle tooltip={wrap ? "Disable word wrap" : "Enable word wrap"} on={wrap} onClick={() => setWrap(!wrap)}>
          <Text />
        </Toggle>
        <TooltipIconButton
          tooltip={allCollapsed ? "Expand all diffs" : "Collapse all diffs"}
          size="icon-sm"
          disabled={files.length === 0}
          onClick={() => {
            if (allCollapsed) open(files);
            else setFolded(new Set(files.map((file) => file.path)));
          }}
        >
          {allCollapsed ? <ChevronUpDown /> : <ChevronDownUp />}
        </TooltipIconButton>
        <Toggle tooltip={split ? "Switch to unified diff" : "Switch to split diff"} on={split} onClick={() => setSplit(!split)}>
          <Compare />
        </Toggle>
      </div>
      <div data-slot="review-diffs" className="min-h-0 min-w-0 flex-1 overflow-auto">
        <ErrorLine size="sm" error={error} className="px-4 py-3" />
        {review && !review.none && (
          <BriefStrip review={review} />
        )}
        {!review ? (
          !error && <ListLoading />
        ) : review.none ? (
          <EmptyState variant="centered" title={noTurnWords(review.none)} />
        ) : review.files.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">{REVIEW_WORDS.noChanges}</p>
        ) : (
          review.files.map((file) => (
            <FileSection
              key={file.path}
              file={file}
              contents={contents.get(file.path)}
              look={look}
              collapsed={isCollapsed(file)}
              onToggle={() => (isCollapsed(file) ? open([file]) : setFolded((current) => new Set([...current, file.path])))}
              connected={connected}
              onRetry={() => props.onLoad(file.path, true)}
              onOpenIn={props.onOpenIn}
              comments={props.comments.filter((comment) => comment.path === file.path)}
              onComment={props.onComment}
              onRemoveComment={props.onRemoveComment}
              draft={props.draft?.path === file.path ? props.draft : null}
              onDraft={props.onDraft && ((draft) => props.onDraft?.(draft && { path: file.path, ...draft }))}
            />
          ))
        )}
        {props.more}
      </div>
    </div>
  );
}

function Toggle({ tooltip, on, onClick, children }: { tooltip: string; on: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <TooltipIconButton tooltip={tooltip} size="icon-sm" pressed={on} className="aria-pressed:bg-muted aria-pressed:text-foreground" onClick={onClick}>
      {children}
    </TooltipIconButton>
  );
}

/** Before the first list arrives: three file headers' worth of grey. */
function ListLoading() {
  return (
    <div data-slot="review-loading" className="flex flex-col gap-3 p-3">
      {[0, 1, 2].map((index) => (
        <Skeleton key={index} className="h-control-xs w-1/2" />
      ))}
    </div>
  );
}
