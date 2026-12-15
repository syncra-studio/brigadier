import { type KeyboardEvent, type RefObject, useEffect, useId, useRef, useState } from "react";

import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { SelectTrigger } from "../components/select";
import { Branch, Check, Folder } from "../icons";
import { errorText, run } from "../onboarding/api";
import { ask } from "../daemon";
import { sourceArgs } from "../panel/git";
import { FIELD_ICON, PickerSearch, type WorkIn } from "./pills";
import { aheadBehind, baseBranches, type RepoInfo } from "../../../shared/rows";
import { HOME_WORDS } from "../../../shared/words";

export type { RepoInfo };
export type RepoState = { info?: RepoInfo; error?: string; loading: boolean; refresh: () => void };

/** The project's branches and worktrees, read again each time a picker opens. */
/** Each project's last read, so Home shows its branch at once while it's read again. */
const known = new Map<string, RepoInfo>();

export function useRepo(project: string | undefined, on: boolean): RepoState {
  const [got, setGot] = useState<{ project: string; info?: RepoInfo; error?: string } | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!project || !on) return;
    let live = true;
    run(["projects", "branches", project]).then(
      (reply) => {
        if (reply.repo) known.set(project, reply.repo as RepoInfo);
        if (live) setGot({ project, info: reply.repo as RepoInfo });
      },
      (cause) => live && setGot({ project, error: errorText(cause) }),
    );
    return () => {
      live = false;
    };
  }, [project, on, asked]);
  const mine = got?.project === project ? got : null;
  const last = project === undefined ? undefined : known.get(project);
  return { info: mine?.info ?? last, error: mine?.error, loading: !mine && !last, refresh: () => setAsked((now) => now + 1) };
}

const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

type BranchChoice = {
  workIn: WorkIn;
  repo: RepoState;
  /** The project's id: a local checkout's pick switches its folder. */
  project?: string;
  /** The project's name. */
  name: string;
  /** The base picked here; null: the checked-out branch. */
  base: string | null;
  /** The existing worktree picked here. */
  worktree: string | null;
  worktreeName?: string;
  onBase: (branch: string) => void;
  onWorktree: (path: string) => void;
};

/** What the branch pick reads: the checkout's branch, the worktree picked, or the base a new worktree starts from. */
export function branchLabel({ workIn, repo, base, worktree, worktreeName }: Pick<BranchChoice, "workIn" | "repo" | "base" | "worktree" | "worktreeName">): string {
  const { info, loading } = repo;
  if (workIn === "local") return info?.current ?? (loading ? "…" : "No branch");
  if (workIn === "existing") return worktree ? (worktreeName ?? folderName(worktree)) : "Pick a worktree";
  return base ?? info?.current ?? (loading ? "…" : HOME_WORDS.pickBranch);
}

/**
 * The branches or worktrees to pick from [D388, D392]. A new worktree's picks its base: a search (not focused on open), the
 * branches (checked-out first, ✓ on the pick, ahead/behind beside) in a fixed-height list. An existing worktree's picks the
 * folder to work in, each with its branch. The local checkout's picks the branch the project's folder has checked out: a
 * pick switches it, Rust refusing while an agent works there [D1021]. `onPicked`: after a pick.
 */
export function BranchList({ workIn, repo, project, name, base, worktree, onBase, onWorktree, onPicked, box }: BranchChoice & { onPicked?: () => void; /** The list's box, focusable for ↑/↓ before its search is. */ box?: RefObject<HTMLDivElement | null> }) {
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [switching, setSwitching] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const list = useId();
  const { info, error } = repo;
  const existing = workIn === "existing";
  const local = workIn === "local";
  const picked = existing ? worktree : local ? (switching ?? info?.current ?? null) : (base ?? info?.current ?? null);
  const rows = !info
    ? []
    : existing
      ? info.worktrees.map(({ path, branch }) => ({ key: path, label: folderName(path), detail: branch ?? "No branch" })).toSorted((a, b) => a.label.localeCompare(b.label))
      : baseBranches(info, query)
          .filter((each) => !local || info.branches.includes(each))
          .map((each) => ({ key: each, label: each, detail: aheadBehind(info, each) }));
  const needle = query.trim().toLowerCase();
  const matches = rows.filter((row) => `${row.label} ${row.detail ?? ""}`.toLowerCase().includes(needle));
  const highlighted = Math.min(at, matches.length - 1);
  const switchTo = (branch: string) => {
    if (!project || branch === info?.current) return onPicked?.();
    setSwitching(branch);
    setFailure(null);
    run(sourceArgs({ project }, "switch", branch)).then(
      () => {
        ask({ op: "git_refresh" });
        repo.refresh();
        setSwitching(null);
        onPicked?.();
      },
      (cause) => {
        setSwitching(null);
        setFailure(errorText(cause));
      },
    );
  };
  const pick = (key: string) => {
    if (local) return switchTo(key);
    if (existing) onWorktree(key);
    else onBase(key);
    onPicked?.();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // From the list's own box or its search; a focused row's own Enter stays its own.
    if (event.target !== event.currentTarget && !(event.target instanceof HTMLInputElement)) return;
    if (matches.length === 0) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step) {
      event.preventDefault();
      setAt((highlighted + step + matches.length) % matches.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      pick(matches[highlighted]!.key);
    }
  };
  return (
    <div ref={box} tabIndex={-1} onKeyDown={onKeyDown} className="outline-none">
      <PickerSearch
        list={list}
        label={`Search ${name} ${existing ? "worktrees" : "branches"}`}
        value={query}
        onChange={(next) => {
          setQuery(next);
          setAt(0);
        }}
      />
      <p className="px-2 py-1 text-sm text-muted-foreground">{existing ? "Worktrees" : local ? `Switch ${name} to` : "Branches"}</p>
      <div id={list} role="listbox" aria-label={existing ? "Worktrees" : "Branches"} className="max-h-command-list overflow-y-auto">
        {failure && <ErrorLine error={failure} className="px-2 py-1 text-xs" />}
        {error && <ErrorLine error={`${existing ? "Worktrees" : "Branches"} unavailable: ${error}`} className="px-2 py-1 text-xs" />}
        {!info && !error && <p className="px-2 py-1 text-sm text-muted-foreground">Reading the repository…</p>}
        {info && matches.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">{existing ? "No other worktrees" : "No branches found"}</p>}
        {matches.map((row, index) => (
          <button
            key={row.key}
            type="button"
            role="option"
            aria-selected={row.key === picked}
            data-highlighted={index === highlighted || undefined}
            title={existing ? row.key : undefined}
            onPointerMove={() => setAt(index)}
            onClick={() => pick(row.key)}
            className={cx(itemClasses, "w-full text-start")}
          >
            <MenuRow twoLine={existing} icon={existing ? <Folder /> : <Branch />} title={row.label} detail={row.detail} hint={row.key === picked && <Check aria-hidden />} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** The branch pick as a settings row's Select: its trigger sharing the row, opening down. */
export function BranchPicker(props: BranchChoice) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { workIn, repo } = props;
  const existing = workIn === "existing";
  const local = workIn === "local";
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) repo.refresh();
      }}
    >
      <PopoverTrigger
        render={
          <SelectTrigger label={local ? "Branch" : existing ? "Worktree" : "Base branch"} icon={existing ? <Folder className={FIELD_ICON} /> : <Branch className={FIELD_ICON} />} className={cx("flex-1", repo.loading && "invisible")}>
            {branchLabel(props)}
          </SelectTrigger>
        }
      />
      <PopoverContent side="bottom" align="end" initialFocus={box} className="w-80 max-w-full">
        <BranchList {...props} box={box} onPicked={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
