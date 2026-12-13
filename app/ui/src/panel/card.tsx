import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";

import { FileTypeIcon, heldUrl } from "../components/composer/attachments";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { viewImage } from "../components/image-viewer";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { errorText, run } from "../onboarding/api";
import { openPrDialog } from "./create-pr";
import { TooltipIconButton } from "../components/icon-button";
import { fixBranch, updateBase } from "./git";
import { askAgentText, askAgentWords, behindLine, UNREBASED, type Unrebased } from "../../../shared/update";
import { daemonRun } from "../session/composer";
import { sendMessage } from "../session/sent";
import { Branch, ChevronDown, DotsHorizontal, Spinner, Warning } from "../icons";
import { Offline } from "./source/branch";
import { named, useBranchOp } from "./source/branch-ops";
import type { SourceData, SourceOps } from "./source/data";
import { branchOps } from "./source/view";
import { Counts, Line, Rows } from "./source/rows";
import { useBranchPicker } from "./branch-picker";
import type { Pr, SourceState } from "./types";

/** Sections folded by hand, by key, for every session's card, kept across restarts [D138]. */
const FOLDS = "summary-folds";
const folds: Record<string, boolean> = JSON.parse(localStorage.getItem(FOLDS) ?? "{}");

/**
 * One of the card's parts, a section [D138]: its muted title folds it, a chevron after it on hover while open
 * and turned while folded, with `count` after the title then; a hairline between sections, 20 in from the card's
 * edges. `end` ends its title row (Sources' +, Background's history).
 */
export function CardSection({ title, fold, end, count, children }: { title: ReactNode; fold: string; end?: ReactNode; count?: number; children?: ReactNode }) {
  const body = useId();
  const [folded, setFolded] = useState(() => folds[fold] ?? false);
  // Another window's folds since, kept: it writes the same key whole.
  const toggle = () => {
    Object.assign(folds, JSON.parse(localStorage.getItem(FOLDS) ?? "{}"), { [fold]: !folded });
    localStorage.setItem(FOLDS, JSON.stringify(folds));
    setFolded(!folded);
  };
  return (
    <section className="relative flex flex-col py-2 first:pt-0 last:pb-0 not-first:before:absolute not-first:before:inset-x-2 not-first:before:top-0 not-first:before:h-px not-first:before:bg-divider">
      <header className="mb-1 flex h-6 min-w-0 items-center gap-2 ps-2 pe-1 text-label text-muted-foreground">
        <button
          type="button"
          aria-expanded={!folded}
          aria-controls={body}
          onClick={toggle}
          className="group/fold inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-start transition-colors hover:text-foreground focus-visible:focus-ring"
        >
          <span className="min-w-0 truncate">{title}</span>
          {folded && count !== undefined && count > 0 && <span className="shrink-0 tabular-nums">· {count}</span>}
          <ChevronDown
            aria-hidden
            className={cx(
              "size-icon-xs shrink-0 transition motion-reduce:transition-none",
              folded ? "-rotate-90" : "opacity-0 group-hover/fold:opacity-100 group-focus-visible/fold:opacity-100",
            )}
          />
        </button>
        <span className="flex-1" />
        {end && <div className="flex shrink-0 items-center gap-0.5">{end}</div>}
      </header>
      <div id={body} hidden={folded} className="flex min-w-0 flex-col">
        {children}
      </div>
    </section>
  );
}

/** A row's "…": its menu over the row's end on hover [D141]. */
export function RowMenu({ label, children }: { label: string; children: ReactNode }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip={label} size="icon-xs" className="text-muted-foreground hover:text-foreground" />}>
        <DotsHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A warning on the card, as a row: the checkout's truth, the base behind, a read that failed [D149]. */
export const WarnLine = ({ text, end }: { text: string; end?: ReactNode }) => (
  <Line icon={<Warning />} end={end} title={text} className="text-warning">
    {text}
  </Line>
);

/**
 * The card's one note, every fact it has joined in one line [D1198]: the checkout on another branch than its record's
 * [D1187], the base behind its own upstream [D1193].
 */
function noteOf(data: SourceData, updating: boolean): { text: string; warn: boolean } | null {
  const { truth, freshness } = data;
  const said: [string, boolean][] = [];
  if (truth?.mismatch && !truth.detached) said.push([`On ${truth.branch}, not ${truth.recordedBranch}`, true]);
  if (freshness?.behind && freshness.upstream) said.push([behindLine(freshness, updating), false]);
  return said.length ? { text: said.map(([text]) => text).join(" · "), warn: said.some(([, warn]) => warn) } : null;
}

/** The card has something whole to show: the checkout's read, or why it can't read. Until then it isn't drawn at all. */
export const summaryReady = (data: SourceData) => Boolean(data.truth?.missing || data.error || data.source);

const TRY = "shrink-0 cursor-pointer rounded-sm text-link hover:underline focus-visible:focus-ring disabled:cursor-default disabled:opacity-disabled";

/**
 * The branch's menu [D141, D168, D169]: Copy branch; in your own folder Switch branch, its quick pick under `anchor`;
 * Update while the base is behind its upstream; and for a session's branch with a remote, Compare branch, Create or
 * Attach pull request and View PR. The Changes row's "…" and the sidebar's top pill both show it.
 */
export function useBranchMenu({ data, ops, nowMs, project = null, owner, prs = [], onViewPr, anchor }: { data: SourceData; ops: SourceOps; nowMs: number; project?: string | null; owner?: string; prs?: readonly Pr[]; onViewPr?: (pr: Pr) => void; anchor: RefObject<HTMLElement | null> }) {
  const { source } = data;
  const [updating, setUpdating] = useState(false);
  const [updated, setUpdated] = useState<{ base: string; why: Unrebased | null } | { base: string; error: string } | null>(null);
  const { folder, open, pickers } = useBranchPicker({ data, ops, nowMs, anchor, trigger: anchor });
  // Update, while the base is behind its upstream: fast-forward it, then rebase the session's branch onto it [D6, D7].
  const fresh = data.freshness;
  const behind = Boolean(owner && source?.branch && fresh?.behind && fresh.upstream && !data.offline);
  const update = () => {
    const base = fresh?.name ?? "";
    setUpdating(true);
    setUpdated(null);
    void updateBase().then((reply) => (setUpdating(false), setUpdated({ base, ...reply })));
  };
  // The branch's own open PRs.
  const mine = prs.filter((pr) => pr.state === "open" && (!pr.branch || pr.branch === source?.branch));
  const items = source && (
    <>
      <DropdownMenuItem disabled={!source.branch} onClick={() => source.branch && copyWithToast(source.branch, "branch name")}>
        Copy branch
      </DropdownMenuItem>
      {folder && <DropdownMenuItem onClick={() => open("branch")}>Switch branch</DropdownMenuItem>}
      {behind && (
        <DropdownMenuItem disabled={updating} onClick={update}>
          Update from {fresh!.upstream}
        </DropdownMenuItem>
      )}
      {owner && source.remote && (
        <>
          <DropdownMenuSeparator />
          {source.branch && (
            <DropdownMenuItem
              onClick={() =>
                run(["host", owner, "compare", "", source.branch!])
                  .then((reply) => window.brigadier?.openLink(String(reply.url)))
                  .catch((cause) => showToast(errorText(cause), { tone: "error" }))
              }
            >
              Compare branch
            </DropdownMenuItem>
          )}
          {!mine.length && <DropdownMenuItem onClick={() => openPrDialog({ kind: "create", owner, repo: project, branch: source.branch ?? null, changed: source.staged.length + source.changes.length > 0 })}>Create pull request</DropdownMenuItem>}
          <DropdownMenuItem onClick={() => openPrDialog({ kind: "attach", owner })}>Attach pull request</DropdownMenuItem>
          {mine.length > 0 && <DropdownMenuItem onClick={() => onViewPr?.(mine[0]!)}>{mine.length > 1 ? "View PRs" : "View PR"}</DropdownMenuItem>}
        </>
      )}
    </>
  );
  return { items, pickers, behind, update, updating, updated, setUpdated };
}

/**
 * The card's Changes section [D140 D141 D148 D149]: one row, "project · branch" with its +/− counts,
 * opening Review; its "…" is the branch's menu (useBranchMenu). A gone folder, a read that failed and the checkout's
 * notes are rows under it; disconnected, "Offline · 14:32" takes the counts' place [D30, D1206].
 */
export function ChangesCard({
  data,
  nowMs,
  project = null,
  ops,
  onReview,
  owner,
  prs = [],
  onViewPr,
}: {
  data: SourceData;
  nowMs: number;
  project?: string | null;
  ops: SourceOps;
  onReview?: () => void;
  owner?: string;
  prs?: readonly Pr[];
  onViewPr?: (pr: Pr) => void;
}) {
  const { source } = data;
  const offline = data.offline ?? false;
  const [fixing, setFixing] = useState(false);
  const [fixError, setFixError] = useState<string | null>(null);
  const branchRow = useRef<HTMLDivElement>(null);
  const { items, pickers, behind, update, updating, updated, setUpdated } = useBranchMenu({ data, ops, nowMs, project, owner, prs, onViewPr, anchor: branchRow });

  if (data.truth?.missing) {
    const restoring = data.restoring ?? false;
    return (
      <CardSection title="Changes" fold="changes">
        <WarnLine
          text={data.truth.freed ? "Its folder was freed when it finished" : "This session's folder is gone"}
          end={
            data.truth.restorable ? (
              <button type="button" disabled={restoring || offline} onClick={ops.restore} className={TRY}>
                {restoring ? "Restoring…" : data.restoreError ? "Try again" : "Restore"}
              </button>
            ) : (
              "Can't restore"
            )
          }
        />
        {data.restoreError && <WarnLine text={data.restoreError} />}
      </CardSection>
    );
  }

  const failed = data.error && !offline && (
    <WarnLine
      text={`Couldn't read: ${data.error}`}
      end={
        <button type="button" onClick={ops.retry} className={TRY}>
          Try again
        </button>
      }
    />
  );
  // Shown only once its read is in (summaryReady), so it's drawn once whole; with no read, only why [D1307].
  if (!source) {
    return (
      <CardSection title="Changes" fold="changes">
        {failed}
      </CardSection>
    );
  }

  const uncommitted = [...source.staged, ...source.changes];
  const listed = uncommitted.length > 0 ? uncommitted : source.sinceBase;
  const added = listed.reduce((sum, file) => sum + file.added, 0);
  const removed = listed.reduce((sum, file) => sum + file.removed, 0);
  const detached = data.truth?.detached;
  const branch = data.naming ?? source.branch ?? source.rebasing?.branch ?? (detached ? `Detached at ${detached}` : data.truth ? "Unborn" : "…");
  const note = noteOf(data, updating);
  const updateEnd = behind && !updating && (
    <button type="button" onClick={update} className={TRY}>
      Update
    </button>
  );
  const unrebased = updated && "why" in updated && updated.why ? { why: updated.why, base: updated.base } : null;
  const askAgent = (base: string) => {
    setUpdated(null);
    void sendMessage(daemonRun, owner!, askAgentText(base));
  };
  // On another branch than its record's: record this one, or check that one out again while it's there [D1187].
  const fix = (verb: "use-branch" | "switch-back") => {
    setFixing(true);
    setFixError(null);
    void fixBranch(verb).then((why) => (setFixing(false), setFixError(why)));
  };
  const fixes = data.truth?.mismatch && !detached && !offline && (
    <>
      <button type="button" disabled={fixing} onClick={() => fix("use-branch")} className={TRY}>
        Use this branch
      </button>
      {data.truth.recordedExists && (
        <button type="button" disabled={fixing} onClick={() => fix("switch-back")} className={TRY}>
          Switch back
        </button>
      )}
    </>
  );
  const end = offline ? <Offline readAtMs={data.readAtMs ?? null} /> : (added > 0 || removed > 0) && <Counts added={added} removed={removed} />;
  return (
    <CardSection title="Changes" fold="changes">
      {failed}
      <div ref={branchRow} className={cx(offline && "opacity-disabled")} inert={offline}>
        <Line
          icon={<Branch />}
          end={end}
          onClick={onReview}
          action={
            <RowMenu label="Branch actions">{items}</RowMenu>
          }
        >
          {project ? `${project} · ${branch}` : branch}
        </Line>
      </div>
      {note &&
        (note.warn ? (
          <WarnLine text={note.text} end={updateEnd} />
        ) : (
          <Line title={note.text} end={updateEnd} className="text-muted-foreground">
            <span className="flex items-center gap-1.5">
              {updating && <Spinner aria-hidden className="size-icon-xs shrink-0 animate-spin motion-reduce:animate-none" />}
              <span className="truncate">{note.text}</span>
            </span>
          </Line>
        ))}
      {updated && "error" in updated && (
        <WarnLine
          text={updated.error}
          end={
            <button type="button" onClick={update} className={TRY}>
              Try again
            </button>
          }
        />
      )}
      {unrebased &&
        (unrebased.why === "conflict" ? (
          <WarnLine text={UNREBASED.conflict(unrebased.base)} />
        ) : (
          <Line title={UNREBASED[unrebased.why](unrebased.base)} className="text-muted-foreground">
            {UNREBASED[unrebased.why](unrebased.base)}
          </Line>
        ))}
      {unrebased && unrebased.why !== "branch" && (
        <Line icon={<span />}>
          <button type="button" disabled={offline} onClick={() => askAgent(unrebased.base)} className={TRY}>
            {askAgentWords(unrebased.why)}
          </button>
        </Line>
      )}
      {fixes && (
        <Line icon={<span />}>
          <span className="flex gap-3">{fixes}</span>
        </Line>
      )}
      {fixes && fixError && <WarnLine text={fixError} />}
      {pickers}
    </CardSection>
  );
}

/** A repo of a folder chat's folder, as `source <id> repos` gives it [D494, D341]: `claimed`, its own copy. */
export type TouchedRepo = { name: string; claimed: boolean; changed: boolean; branch: string | null; added: number; removed: number };

/**
 * A folder chat's Changes [D494, D544, D151, D341]: a row per repo of its folder, those it claimed first, "repo ·
 * branch" with its +/− counts; a claimed one opens Review on that repo. Its "…" copies the branch and, for a repo
 * still in the folder itself, switches it, as the one-checkout card's [D141].
 */
export function FolderChanges({ repos, project, agentWorking, offline, onReview, onMoved }: { repos: TouchedRepo[]; project: string; agentWorking: boolean; offline: boolean; onReview: (repo: string) => void; onMoved: () => void }) {
  if (repos.length === 0) return null;
  return (
    <CardSection title="Changes" fold="changes">
      {/* Read-only while disconnected, as ChangesCard's branch row. */}
      <div className={cx(offline && "opacity-disabled")} inert={offline}>
        <Rows items={repos}>{(repo) => <RepoLine key={repo.name} repo={repo} project={project} agentWorking={agentWorking} offline={offline} onReview={onReview} onMoved={onMoved} />}</Rows>
      </div>
    </CardSection>
  );
}

function RepoLine({ repo, project, agentWorking, offline, onReview, onMoved }: { repo: TouchedRepo; project: string; agentWorking: boolean; offline: boolean; onReview: (repo: string) => void; onMoved: () => void }) {
  const row = useRef<HTMLDivElement>(null);
  // Its branch moves on the repo in the project's folder; a claimed copy's branch is the chat's own [D242].
  const target = { project: `${project}@${repo.name}` };
  const op = useBranchOp(target);
  const branch = op.naming ?? repo.branch;
  const source: SourceState = { checkout: repo.claimed ? "worktree" : "folder", branch, remote: null, upstream: null, ahead: 0, behind: 0, staged: [], changes: [], merging: null, rebasing: null, sinceBase: [] };
  const ops = { retry: () => {}, branch: branchOps(target, branch ?? "the branch", onMoved) };
  const { folder, open, pickers } = useBranchPicker({ data: { source, agentWorking, offline }, ops, nowMs: Date.now(), anchor: row, trigger: row });
  useEffect(() => {
    if (op.naming && op.naming === repo.branch) named(target);
  }, [op.naming, repo.branch, project, repo.name]);
  return (
    <div ref={row}>
      <Line
        icon={<Branch />}
        end={(repo.added > 0 || repo.removed > 0) && <Counts added={repo.added} removed={repo.removed} />}
        onClick={repo.claimed ? () => onReview(repo.name) : undefined}
        action={
          <RowMenu label="Branch actions">
            <DropdownMenuItem disabled={!branch} onClick={() => branch && copyWithToast(branch, "branch name")}>
              Copy branch
            </DropdownMenuItem>
            {/* The repos are read again as it opens: a switch from a terminal shows before the pick lists [D341]. */}
            {folder && <DropdownMenuItem onClick={() => (onMoved(), open("branch"))}>Switch branch</DropdownMenuItem>}
          </RowMenu>
        }
      >
        {repo.name} · {branch ?? "Unborn"}
      </Line>
      {pickers}
    </div>
  );
}

/** A sent file on the card, as `attach <id> list` gives it. */
export type CardFile = { id: string; name: string; label?: string | null; mime: string; url: string };

/**
 * The old card's "Attachments": the files the session's messages carried, each opening with one click, an image in
 * the viewer with the others beside it [D1048, D1274, D151]. A name already taken gets " (2)" after it, as the old rows.
 */
export function AttachmentsCard({ files, onOpen }: { files: readonly CardFile[]; onOpen: (file: CardFile, label: string) => void }) {
  if (files.length === 0) return null;
  const taken = new Set<string>();
  const labels = new Map(
    files.map((file) => {
      const name = file.label ?? (file.name === "Pasted text.txt" ? "Pasted text" : file.name);
      let each = name;
      for (let copy = 2; taken.has(each); copy += 1) each = `${name} (${copy})`;
      taken.add(each);
      return [file.id, each];
    }),
  );
  const images = files.filter((file) => file.mime.startsWith("image/"));
  const gallery = images.map((file) => ({ name: labels.get(file.id)!, url: file.url }));
  return (
    <CardSection title="Attachments" fold="attachments" count={files.length}>
      <Rows items={files} fold={3}>
        {(file) => (
          <Line
            key={file.id}
            icon={file.mime.startsWith("image/") ? <img src={heldUrl(file.url)} alt="" draggable={false} className="size-4 rounded-xs object-cover" /> : <FileTypeIcon name={file.name} />}
            onClick={() => (file.mime.startsWith("image/") ? viewImage(gallery, images.indexOf(file)) : onOpen(file, labels.get(file.id)!))}
          >
            {labels.get(file.id)}
          </Line>
        )}
      </Rows>
    </CardSection>
  );
}
