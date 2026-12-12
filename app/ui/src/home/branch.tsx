import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";

import { ComposerPill } from "../components/composer/composer";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { SelectTrigger } from "../components/select";
import { Branch, Check, Folder } from "../icons";
import { errorText, run } from "../onboarding/api";
import { ask } from "../daemon";
import { sourceArgs } from "../panel/git";
import { FIELD_ICON, PickerSearch, RAIL_PILL, type WorkIn } from "./pills";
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

/**
 * The branch pill, as the old app's [D388, D392]. A new worktree's picks its base: a search (not focused on open), the
 * branches (checked-out first, ✓ on the pick) in a fixed-height list. An existing worktree's picks the folder to work
 * in, each with its branch. The local checkout's picks the branch the project's folder has checked out: a pick switches
 * it, Rust refusing while an agent works there [D1021].
 */
export function BranchPicker({
  workIn,
  repo,
  project,
  name,
  base,
  worktree,
  worktreeName,
  onBase,
  onWorktree,
  field = false,
}: {
  workIn: WorkIn;
  repo: RepoState;
  /** The project's id: a local checkout's pick switches its folder. */
  project?: string;
  /** The project's name. */
  name: string;
  /** The base picked here; null: the checked-out branch. */
  base: string | null;
  worktree: string | null;
  worktreeName?: string;
  onBase: (branch: string) => void;
  onWorktree: (path: string) => void;
  /** As a settings row's Select: its trigger, sharing the row, opening down. */
  field?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [switching, setSwitching] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const list = useId();
  const popup = useRef<HTMLDivElement>(null);
  const { info, error, loading } = repo;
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
    if (!project || branch === info?.current) return setOpen(false);
    setSwitching(branch);
    setFailure(null);
    run(sourceArgs({ project }, "switch", branch)).then(
      () => {
        ask({ op: "git_refresh" });
        repo.refresh();
        setSwitching(null);
        setOpen(false);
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
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // From the menu itself or its search; a focused row's own Enter stays its own.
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
  const label = local ? (picked ?? (loading ? "…" : "No branch")) : existing ? (picked ? (worktreeName ?? folderName(picked)) : "Pick a worktree") : (picked ?? (loading ? "…" : HOME_WORDS.pickBranch));
  const kind = existing ? "worktrees" : "branches";
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setQuery("");
        setAt(0);
        setFailure(null);
        if (next) repo.refresh();
      }}
    >
      {field ? (
        <PopoverTrigger
          render={
            <SelectTrigger label={local ? "Branch" : existing ? "Worktree" : "Base branch"} icon={existing ? <Folder className={FIELD_ICON} /> : <Branch className={FIELD_ICON} />} className={cx("flex-1", loading && "invisible")}>
              {label}
            </SelectTrigger>
          }
        />
      ) : (
        <PopoverTrigger
          render={
            <ComposerPill
              aria-label={local ? `Branch: ${label}` : existing ? `Worktree: ${label}` : `Base branch: ${label}`}
              title={local ? "The branch your checkout has: the session works on it" : existing ? "Which worktree should this session work in?" : "What branch should this session start from?"}
              // Never a placeholder for the branch: held unseen, in its place, until the first read.
              className={cx(RAIL_PILL, loading && "invisible")}
            />
          }
        >
          {existing ? <Folder /> : <Branch />}
          <span className="truncate">{label}</span>
        </PopoverTrigger>
      )}
      <PopoverContent ref={popup} side={field ? "bottom" : "top"} align={field ? "end" : "start"} initialFocus={popup} onKeyDown={onKeyDown} className="w-80 max-w-full">
        <PickerSearch
          list={list}
          label={`Search ${name} ${kind}`}
          value={query}
          onChange={(next) => {
            setQuery(next);
            setAt(0);
          }}
        />
        <p className="px-2 py-1 text-sm text-muted-foreground">{existing ? "Worktrees" : local ? `Switch ${name} to` : "Branches"}</p>
        <div id={list} role="listbox" aria-label={existing ? "Worktrees" : "Branches"} className="h-command-list overflow-y-auto">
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
      </PopoverContent>
    </Popover>
  );
}
