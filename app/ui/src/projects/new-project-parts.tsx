import { Progress } from "@base-ui/react/progress";
import { type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useMemo, useState } from "react";

import { cx } from "../components/cx";
import { Kbd } from "../components/kbd";
import { Check, ChevronRight, Folder, Link, MagnifyingGlassSearch, Plus, Spinner } from "../icons";
import { Lock } from "../icons/browser";
import { Avatar } from "../landing/pr-parts";
import { baseName, nativePath, shortPath } from "../onboarding/sources";
import { TAGS } from "../sidebar/row";
import { PROJECT_ICONS, PROJECT_SPECTRUM, SHORTHAND } from "../../../shared/projects";
import type { Project } from "./projects";
import type { GitHub, GitHubRepo } from "./store";

const SPECTRUM_INDICES = PROJECT_SPECTRUM.map((name) => PROJECT_ICONS.colours.indexOf(name));

const ROW =
  "flex h-7.5 w-full shrink-0 cursor-pointer items-center gap-2 rounded-control px-2 text-start text-label outline-none transition-colors hover:bg-fill focus-visible:focus-ring data-highlighted:bg-fill disabled:cursor-not-allowed";

const parentOf = (path: string) => {
  const trimmed = path.replace(/[\\/]+$/, "");
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return cut >= 0 ? trimmed.slice(0, cut) : "";
};

const isUrl = (text: string) => /[:@]|github\.com/i.test(text);

function typedRepo(query: string, listed: readonly GitHubRepo[]): string | null {
  const trimmed = query.trim();
  if (!trimmed) return null;
  if (isUrl(trimmed)) {
    const github = trimmed
      .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
      .replace(/\.git$/i, "")
      .replace(/\/+$/, "");
    return SHORTHAND.test(github) ? github : trimmed;
  }
  if (SHORTHAND.test(trimmed) && !listed.some((each) => each.name.toLowerCase() === trimmed.toLowerCase())) return trimmed;
  return null;
}

/** Three fanned cards (folder, git repo, blank +), tinted by `var(--tint)`. */
export function NewProjectArt() {
  return (
    <svg width={84} height={54} viewBox="0 0 84 54" fill="none" aria-hidden className="new-project-art shrink-0">
      <g transform="rotate(-12 22 30)">
        <rect x={8} y={14} width={30} height={34} rx={5} className="np-back" />
        <path d="M14 24h7l2 2h9v12H14z" className="np-accent opacity-80" />
      </g>
      <g transform="rotate(11 62 30)">
        <rect x={46} y={14} width={30} height={34} rx={5} className="np-back" />
        <circle cx={56} cy={26} r={2.4} strokeWidth={2} className="np-stroke" />
        <circle cx={56} cy={38} r={2.4} strokeWidth={2} className="np-stroke" />
        <circle cx={66} cy={30} r={2.4} strokeWidth={2} className="np-stroke" />
        <path d="M56 28.4v7.2M66 32.4c0 3-4 3.6-8 4.4" strokeWidth={2} className="np-stroke" />
      </g>
      <rect x={26} y={6} width={32} height={40} rx={6} className="np-front" />
      <rect x={32} y={13} width={20} height={3} rx={1.5} className="np-line opacity-85" />
      <rect x={32} y={20} width={14} height={3} rx={1.5} className="np-line opacity-50" />
      <rect x={32} y={27} width={17} height={3} rx={1.5} className="np-line opacity-50" />
      <circle cx={51} cy={38} r={5} className="np-plus-bg" />
      <path d="M51 35.5v5M48.5 38h5" strokeWidth={1.6} strokeLinecap="round" className="np-plus-fg" />
    </svg>
  );
}

/** One collapsible source row ("On this Mac", "From GitHub", "Start empty") with its in-place expander. */
export function SourceRow({
  icon,
  label,
  value,
  open,
  picked,
  disabled,
  onToggle,
  children,
}: {
  icon: ReactNode;
  label: string;
  value?: string;
  open: boolean;
  picked: boolean;
  disabled: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        disabled={disabled}
        onClick={onToggle}
        className={cx(
          "flex h-7.5 w-full cursor-pointer items-center gap-2 rounded-control ps-2.5 pe-2 text-start text-label whitespace-nowrap outline-none transition-colors focus-visible:focus-ring disabled:cursor-not-allowed",
          picked ? "bg-fill-hover text-foreground" : "bg-fill-subtle text-foreground hover:bg-fill",
        )}
      >
        <span className="flex shrink-0 text-muted-foreground svg:size-icon-sm">{icon}</span>
        <span className="shrink-0">{label}</span>
        {value && <span className={cx("ms-auto max-w-24 truncate text-xs", picked ? "text-chat-title" : "text-muted-foreground")}>{value}</span>}
        <ChevronRight className={cx("size-icon-sm shrink-0 text-faint-foreground transition-transform duration-200", !value && "ms-auto", open && "rotate-90")} />
      </button>
      <div inert={!open} className={cx("fold-motion", open && "mb-1.5 pt-1")}>
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

/** Local folders list inside "On this Mac", plus "Choose folder…". */
export function FolderList({
  loading,
  paths,
  existingByFolder,
  selectedPath,
  picking,
  disabled,
  online,
  onSelect,
  onChoose,
}: {
  loading: boolean;
  paths: readonly string[];
  existingByFolder: ReadonlyMap<string, Project>;
  selectedPath?: string;
  picking: boolean;
  disabled: boolean;
  online: boolean;
  onSelect: (path: string, existing?: Project) => void;
  onChoose: () => void;
}) {
  return (
    <div className="hide-scrollbar flex max-h-48 flex-col gap-0.5 overflow-y-auto">
      {loading && paths.length === 0 && <p className="px-2 py-1.5 text-xs text-faint-foreground">Looking for folders…</p>}
      {paths.map((path) => {
        const existing = existingByFolder.get(path);
        const selected = selectedPath === path;
        const displayParent = parentOf(shortPath(path));
        return (
          <button key={path} type="button" disabled={disabled} onClick={() => onSelect(path, existing)} className={cx(ROW, selected && "bg-fill-hover")}>
            <Folder className="size-icon-sm shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate text-foreground">{baseName(path)}</span>
            {displayParent && <span className="min-w-0 truncate text-2xs text-faint-foreground">{displayParent}</span>}
            {existing ? (
              <span className="ms-auto shrink-0 rounded-badge bg-fill px-1.5 py-0.5 text-2xs text-muted-foreground">Added</span>
            ) : (
              selected && <Check className="ms-auto size-icon-sm shrink-0 text-chat-title" />
            )}
          </button>
        );
      })}
      <button type="button" disabled={disabled || picking || !online} onClick={onChoose} className={cx(ROW, "text-muted-foreground")}>
        {picking ? <Spinner className="size-icon-sm shrink-0 animate-spin" /> : <Plus className="size-icon-sm shrink-0" />}
        <span>Choose folder…</span>
      </button>
    </div>
  );
}

/** Searchable GitHub repositories list across all signed-in accounts, plus pasted URLs. */
export function GitHubList({
  github,
  searchRef,
  selectedRepo,
  disabled,
  onSelect,
}: {
  github: GitHub | null;
  searchRef: RefObject<HTMLInputElement | null>;
  selectedRepo?: string;
  disabled: boolean;
  onSelect: (repo: string, account?: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [accountFilter, setAccountFilter] = useState("all");
  const [highlight, setHighlight] = useState(-1);
  const listId = useId();

  const listed = github && "repos" in github ? github.repos : [];
  const accounts = useMemo(
    () => (listed.length ? [...new Set(listed.map((each) => each.account).filter((each): each is string => Boolean(each)))] : []),
    [listed],
  );
  const matching = useMemo(() => {
    const words = query.trim().toLowerCase();
    const seen = new Set<string>();
    const out: GitHubRepo[] = [];
    for (const repo of listed) {
      if (accountFilter !== "all" && repo.account !== accountFilter) continue;
      if (words && !repo.name.toLowerCase().includes(words) && !(repo.description?.toLowerCase().includes(words) ?? false)) continue;
      if (accountFilter === "all" && seen.has(repo.name)) continue;
      seen.add(repo.name);
      out.push(repo);
    }
    return out;
  }, [listed, accountFilter, query]);

  const typed = useMemo(() => typedRepo(query, listed), [query, listed]);
  const choices = useMemo(() => {
    const items: { key: string; repo: string; account?: string; meta?: GitHubRepo; typed?: boolean }[] = [];
    if (typed) items.push({ key: `typed:${typed}`, repo: typed, account: accountFilter === "all" ? undefined : accountFilter, typed: true });
    for (const repo of matching) items.push({ key: `${repo.account ?? ""}:${repo.name}`, repo: repo.name, account: repo.account, meta: repo });
    return items;
  }, [typed, accountFilter, matching]);

  useEffect(() => {
    if (highlight >= 0) document.getElementById(`${listId}-${highlight}`)?.scrollIntoView({ block: "nearest" });
  }, [listId, highlight]);

  const enterItem = highlight >= 0 ? choices[highlight] : typed ? choices[0] : query.trim() && choices.length === 1 ? choices[0] : undefined;
  const ownsEnter = Boolean(enterItem || query.trim());

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") setHighlight((at) => Math.min(choices.length - 1, at + 1));
    else if (event.key === "ArrowUp") setHighlight((at) => Math.max(-1, at - 1));
    else if (event.key === "Enter" && !event.metaKey && !event.nativeEvent.isComposing) {
      if (!ownsEnter) return;
      event.preventDefault();
      event.stopPropagation();
      if (enterItem) {
        onSelect(enterItem.repo, enterItem.account);
        setHighlight(-1);
      }
      return;
    } else return;
    event.preventDefault();
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex h-7 items-center gap-1.5 rounded-control bg-chat-card px-2 ring-1 ring-border">
        <MagnifyingGlassSearch className="size-icon-sm shrink-0 text-faint-foreground" />
        <input
          ref={searchRef}
          value={query}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="Search or paste a URL"
          aria-label="Search GitHub repositories or paste a URL"
          data-own-enter={ownsEnter || undefined}
          aria-activedescendant={highlight >= 0 ? `${listId}-${highlight}` : undefined}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setQuery(event.target.value);
            setHighlight(-1);
          }}
          className="h-full min-w-0 flex-1 cursor-text bg-transparent text-xs text-foreground outline-none placeholder:text-placeholder"
        />
      </div>
      {accounts.length > 1 && (
        <div className="flex flex-wrap gap-1 px-0.5">
          {["all", ...accounts].map((login) => (
            <button
              key={login}
              type="button"
              disabled={disabled}
              onClick={() => (setAccountFilter(login), setHighlight(-1))}
              className={cx(
                "flex h-5.5 cursor-pointer items-center rounded-capsule px-2 text-2xs transition-colors outline-none focus-visible:focus-ring",
                accountFilter === login ? "bg-fill-hover text-chat-title" : "bg-fill-subtle text-muted-foreground hover:bg-fill",
              )}
            >
              {login === "all" ? "All" : `@${login}`}
            </button>
          ))}
        </div>
      )}
      <div className="hide-scrollbar flex max-h-38 flex-col gap-0.5 overflow-y-auto">
        {github === null && !typed && <p className="px-2 py-1.5 text-xs text-faint-foreground">Loading repositories…</p>}
        {github && "gh" in github && !typed && (
          <p className="px-2 py-1.5 text-xs text-faint-foreground">
            {github.gh === "missing" ? "Install gh to browse repos, or paste any git URL." : "Sign in to gh to browse repos, or paste any git URL."}
          </p>
        )}
        {choices.map((item, index) => {
          const selected = selectedRepo === item.repo;
          const [owner, repoName] = item.repo.split("/");
          return (
            <button
              key={item.key}
              id={`${listId}-${index}`}
              type="button"
              disabled={disabled}
              data-highlighted={index === highlight || undefined}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(item.repo, item.account)}
              className={cx(ROW, selected && "bg-fill-hover")}
            >
              {item.typed ? (
                <>
                  <Link className="size-icon-sm shrink-0 text-muted-foreground" />
                  <span className="min-w-0 truncate">
                    Clone <span className="font-medium text-chat-title">{item.repo}</span>
                  </span>
                </>
              ) : (
                <>
                  <Avatar login={owner ?? null} size="size-4" />
                  <span className="min-w-0 truncate font-medium text-foreground">{repoName ?? item.repo}</span>
                  {owner && <span className="min-w-0 truncate text-2xs text-faint-foreground">{owner}</span>}
                  {selected ? (
                    <Check className="ms-auto size-icon-sm shrink-0 text-chat-title" />
                  ) : (
                    item.meta?.private && <Lock className="ms-auto size-icon-xs shrink-0 text-faint-foreground" />
                  )}
                </>
              )}
            </button>
          );
        })}
        {github && !("gh" in github) && choices.length === 0 && (
          <p className="px-2 py-1.5 text-xs text-faint-foreground">{query.trim() ? `No repo matches “${query.trim()}”` : "No repositories on GitHub yet."}</p>
        )}
      </div>
    </div>
  );
}

/** Destination picker inside "Start empty". */
export function EmptyDetails({ parent, disabled, online, onChooseParent }: { parent: string; disabled: boolean; online: boolean; onChooseParent: () => void }) {
  return (
    <div className="flex flex-col gap-0.5">
      <button type="button" disabled={disabled || !online} onClick={onChooseParent} className={ROW}>
        <Folder className="size-icon-sm shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate">
          In <span className="font-medium text-foreground">{nativePath(parent)}</span>
        </span>
        <span className="ms-auto shrink-0 rounded-badge bg-fill px-1.5 py-0.5 text-2xs text-muted-foreground">Change…</span>
      </button>
      <p className="px-2 ps-8 py-1 text-2xs text-faint-foreground">With git, and one first commit</p>
    </div>
  );
}

/** Bottom hint, tinted primary Create/Open button, and Cancel action. */
export function CreateFooter({
  hint,
  label,
  canSubmit,
  working,
  cloning,
  existing,
  cloneProgress,
  onSubmit,
  onCancel,
}: {
  hint: string;
  label: string;
  canSubmit: boolean;
  working: boolean;
  cloning: boolean;
  existing: boolean;
  cloneProgress: number | null;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  return (
    <div className="shrink-0 pt-2">
      <p className="mb-2 h-4 truncate px-1 text-center text-2xs text-faint-foreground">{hint}</p>
      <button
        type="button"
        disabled={!canSubmit}
        data-alt={existing ? "" : undefined}
        onClick={onSubmit}
        className="new-project-go relative flex h-8.5 w-full cursor-pointer items-center justify-center gap-2 overflow-hidden rounded-row px-3 text-label font-semibold outline-none focus-visible:focus-ring"
      >
        {working && cloning && typeof cloneProgress === "number" && (
          <Progress.Root value={Math.min(100, Math.max(0, Math.round(cloneProgress)))} aria-label="Cloning progress" className="pointer-events-none absolute inset-0">
            <Progress.Track className="block size-full">
              <Progress.Indicator className="block h-full bg-chat-card motion-safe:transition-width" />
            </Progress.Track>
          </Progress.Root>
        )}
        {working && <Spinner className="relative size-icon-sm shrink-0 animate-spin" />}
        <span className="relative truncate">{label}</span>
        {canSubmit && !working && !existing && (
          <Kbd variant="card" className="relative ms-0.5">
            ↵
          </Kbd>
        )}
      </button>
      <button
        type="button"
        disabled={working}
        onClick={onCancel}
        className="mx-auto mt-1.5 block cursor-pointer rounded-sm px-2.5 py-1 text-xs text-muted-foreground transition-colors outline-none hover:text-chat-title focus-visible:focus-ring disabled:opacity-disabled"
      >
        Cancel
      </button>
    </div>
  );
}

/** Ten project colour dots in spectrum order; hovering previews the tint and clicking keeps it. */

export function ColourSwatches({
  colour,
  activeTint,
  disabled,
  onHover,
  onPick,
}: {
  colour: number;
  activeTint: number;
  disabled: boolean;
  onHover: (tint: number | null) => void;
  onPick: (tint: number) => void;
}) {
  return (
    <>
      <div className="mt-3.5 mb-1.5 flex items-center justify-between px-1 text-2xs text-faint-foreground">
        <span>Colour</span>
        <span>{PROJECT_ICONS.colours[activeTint]}</span>
      </div>
      <div role="radiogroup" aria-label="Project colour" className="flex items-center justify-between rounded-control bg-fill-subtle p-1.5">
        {SPECTRUM_INDICES.map((index) => (
          <button
            key={index}
            type="button"
            role="radio"
            aria-label={PROJECT_ICONS.colours[index]}
            aria-checked={colour === index}
            title={PROJECT_ICONS.colours[index]}
            disabled={disabled}
            onMouseEnter={() => onHover(index)}
            onMouseLeave={() => onHover(null)}
            onFocus={() => onHover(index)}
            onBlur={() => onHover(null)}
            onClick={() => {
              onPick(index);
              window.brigadier?.haptic("alignment");
            }}
            className={cx("new-project-swatch size-4 shrink-0 cursor-pointer rounded-capsule outline-none focus-visible:focus-ring disabled:cursor-not-allowed", TAGS[index])}
          />
        ))}
      </div>
    </>
  );
}
