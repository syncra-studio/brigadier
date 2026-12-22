import { useEffect, useRef, useState } from "react";

import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { DropdownMenuItem } from "../components/menu";
import { Branch, ChevronDown, Folder as FolderIcon, FolderOpen } from "../icons";
import { useBranchPicker } from "./branch-picker";
import { CardSection, RowMenu } from "./card";
import { named, useBranchOp } from "./source/branch-ops";
import { Counts, Line } from "./source/rows";
import { branchOps } from "./source/view";
import type { SourceState } from "./types";

/** A repo of a folder chat's folder, as `source <id> repos` gives it [D494, D341]: `claimed`, its own copy. */
export type TouchedRepo = { name: string; claimed: boolean; changed: boolean; branch: string | null; added: number; removed: number };

/** A folder's repos as a tree by their names' "/": at each level claimed repos, then subfolders, then the rest, each in Rust's order. */
type Node = { kind: "repo"; label: string; repo: TouchedRepo } | { kind: "dir"; label: string; path: string; children: Node[] };

function treeOf(repos: TouchedRepo[], depth = 0, at = ""): Node[] {
  const leaves: Node[] = [];
  const dirs = new Map<string, TouchedRepo[]>();
  for (const repo of repos) {
    const parts = repo.name.split("/");
    const seg = parts[depth] ?? repo.name;
    if (parts.length <= depth + 1) leaves.push({ kind: "repo", label: seg, repo });
    else dirs.set(seg, [...(dirs.get(seg) ?? []), repo]);
  }
  const subs = [...dirs].map(([seg, inner]): Node => {
    const path = `${at}${seg}`;
    const children = treeOf(inner, depth + 1, `${path}/`);
    // A folder holding only one folder is said as one: "a/b/".
    const only = children.length === 1 ? children[0]! : null;
    return only?.kind === "dir" ? { ...only, label: `${seg}/${only.label}` } : { kind: "dir", label: `${seg}/`, path, children };
  });
  const claimed = (node: Node) => node.kind === "repo" && node.repo.claimed;
  return [...leaves.filter(claimed), ...subs, ...leaves.filter((node) => !claimed(node))];
}

const reposIn = (node: Node): TouchedRepo[] => (node.kind === "repo" ? [node.repo] : node.children.flatMap(reposIn));

/** The branch most of the chat's copies share: said once, in the Changes title row. */
function chatBranchOf(repos: TouchedRepo[]) {
  const counts = new Map<string, number>();
  for (const repo of repos) if (repo.claimed && repo.branch) counts.set(repo.branch, (counts.get(repo.branch) ?? 0) + 1);
  let best: string | null = null;
  for (const [branch, n] of counts) if (best === null || n > counts.get(best)!) best = branch;
  return best;
}

/**
 * A child's connector off its parent's icon: a rounded elbow into its row; while siblings follow, the rail goes on
 * from where the elbow starts to curve, so the two never draw over each other.
 */
const ELBOW = "relative ps-5 before:absolute before:start-4.5 before:top-0 before:h-3.5 before:w-2.5 before:rounded-bl-sm before:border-s before:border-b before:border-divider";
const ON = "after:absolute after:start-4.5 after:top-2 after:bottom-0 after:w-px after:bg-divider";

const Pill = ({ branch, icon = false }: { branch: string; icon?: boolean }) => (
  <span title={branch} className="flex min-w-0 shrink-9999 items-center gap-1 rounded-sm bg-fill px-1.5 text-xs text-muted-foreground">
    {icon && <Branch aria-hidden className="size-icon-xs shrink-0" />}
    <span className="truncate">{branch}</span>
  </span>
);

/** A folder's row, the root or a subfolder: its icon open or shut, its name with a fold chevron after it (hidden
 *  till hover while open, turned while shut), and what its repos changed, else how many it holds. */
function FolderRow({ label, open, onToggle, repos, root = false }: { label: string; open: boolean; onToggle: () => void; repos: TouchedRepo[]; root?: boolean }) {
  const added = repos.reduce((n, repo) => n + repo.added, 0);
  const removed = repos.reduce((n, repo) => n + repo.removed, 0);
  return (
    <div className="group/fold">
      <Line
        icon={open ? <FolderOpen /> : <FolderIcon />}
        onClick={onToggle}
        end={added + removed > 0 ? <Counts added={added} removed={removed} /> : <span className="text-xs">{repos.length}</span>}
        className={cx("text-foreground", root && "font-medium")}
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 text-muted-foreground transition motion-reduce:transition-none", open ? "opacity-0 group-hover/fold:opacity-100" : "-rotate-90")} />
        </span>
      </Line>
    </div>
  );
}

type Shared = { project: string; chat: string | null; agentWorking: boolean; offline: boolean; onReview: (repo: string) => void; onMoved: () => void };
type Folds = { open: (path: string) => boolean; toggle: (path: string) => void };

function Nodes({ nodes, folds, shared }: { nodes: Node[]; folds: Folds; shared: Shared }) {
  return (
    <ul className="flex min-w-0 flex-col">
      {nodes.map((node, index) => (
        <li key={node.kind === "dir" ? `/${node.path}` : node.repo.name} className={cx(ELBOW, index < nodes.length - 1 && ON)}>
          {node.kind === "dir" ? (
            <>
              <FolderRow label={node.label} open={folds.open(node.path)} onToggle={() => folds.toggle(node.path)} repos={reposIn(node)} />
              {folds.open(node.path) && <Nodes nodes={node.children} folds={folds} shared={shared} />}
            </>
          ) : (
            <RepoLine label={node.label} repo={node.repo} {...shared} />
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * A folder chat's Changes [D494, D544, D151, D341]: its folder as a tree of its repos under soft elbows, the chat's
 * branch said once in the title row. A claimed repo opens Review on that repo; each repo's "…" copies its branch and,
 * for a repo still in the folder itself, switches it, as the one-checkout card's [D141].
 */
export function FolderChanges({ repos, project, projectName, agentWorking, offline, onReview, onMoved }: { repos: TouchedRepo[]; project: string; projectName: string; agentWorking: boolean; offline: boolean; onReview: (repo: string) => void; onMoved: () => void }) {
  // Folders shut by hand, by path, while the card is up; "" is the root.
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  if (repos.length === 0) return null;
  const folds: Folds = {
    open: (path) => !shut.has(path),
    toggle: (path) => setShut((now) => (now.has(path) ? new Set([...now].filter((each) => each !== path)) : new Set([...now, path]))),
  };
  const chat = chatBranchOf(repos);
  const totalAdded = repos.reduce((sum, repo) => sum + repo.added, 0);
  const totalRemoved = repos.reduce((sum, repo) => sum + repo.removed, 0);
  const foldedSummary = (
    <>
      <span className="shrink-0">
        {repos.length} {repos.length === 1 ? "repo" : "repos"}
      </span>
      {(totalAdded > 0 || totalRemoved > 0) && <Counts added={totalAdded} removed={totalRemoved} />}
    </>
  );
  return (
    <CardSection title="Changes" fold="changes" foldedSummary={foldedSummary} end={(folded) => (!folded && chat ? <Pill branch={chat} icon /> : null)}>
      <FolderRow root label={projectName || "Folder"} open={folds.open("")} onToggle={() => folds.toggle("")} repos={repos} />
      {folds.open("") && <Nodes nodes={treeOf(repos)} folds={folds} shared={{ project, chat, agentWorking, offline, onReview, onMoved }} />}
    </CardSection>
  );
}

function RepoLine({ label, repo, project, chat, agentWorking, offline, onReview, onMoved }: Shared & { label: string; repo: TouchedRepo }) {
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
  const shown = branch ?? "Unborn";
  return (
    // Read-only while disconnected, as ChangesCard's branch row.
    <div ref={row} className={cx(offline && "opacity-disabled")} inert={offline}>
      <Line
        icon={<span className={cx("size-1.5 rounded-capsule", repo.claimed ? "bg-success" : "bg-fill-active")} />}
        end={(repo.added > 0 || repo.removed > 0) && <Counts added={repo.added} removed={repo.removed} />}
        onClick={repo.claimed ? () => onReview(repo.name) : undefined}
        className={repo.claimed ? "text-foreground" : "text-muted-foreground"}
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
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 shrink truncate">{label}</span>
          {shown !== chat && <Pill branch={shown} />}
        </span>
      </Line>
      {pickers}
    </div>
  );
}
