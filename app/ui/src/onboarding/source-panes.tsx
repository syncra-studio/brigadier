import { type KeyboardEvent, memo, type ReactNode, useEffect, useId, useRef, useState } from "react";

import { CheckboxMark } from "../components/checkbox";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { Folder, FolderOpen, MagnifyingGlassSearch, Spinner } from "../icons";
import { Avatar } from "../landing/pr-parts";
import { BOX, BOX_INPUT } from "../projects/clone";
import { baseName } from "../projects/projects";
import type { GitHub, GitHubRepo, GitIdentity } from "../projects/store";
import { BrandMark } from "../settings/plugins-marks";
import { HERE } from "./parts";

/* What each source shows beside the column (sources.tsx): a field over its list, or a new project's name. */

/** A home-relative path for display (`~/Development/app`), as the old app showed it. */
export const shortPath = (path: string) => path.replace(/^(\/Users|\/home|[A-Za-z]:\\Users)[\\/][^\\/]+(?=[\\/]|$)/, "~");
/** A folder as this computer writes it: `~/Development/` is `~\Development\` on Windows. */
export const native = (path: string) => (window.brigadier?.platform === "win32" ? path.replaceAll("/", "\\") : path);

const ROW = cx(
  "flex h-10.5 w-full shrink-0 cursor-pointer items-center gap-3 rounded-surface px-3 text-start text-sm outline-none",
  "hover:bg-fill-subtle data-highlighted:bg-fill-hover disabled:cursor-not-allowed",
);

export type Rows = ReturnType<typeof useRows>;
/**
 * The field keeps the keyboard over its list [D636]: the first row starts highlighted, ↑ and ↓ move it, Space ticks it
 * (or is typed, in a path), Escape clears what's typed, then is the page's; Enter is always the button's. A click ticks
 * without taking focus.
 */
export function useRows(keys: readonly string[], toggle: (key: string) => void, text: string, onText: (text: string) => void, inPath: boolean) {
  const [at, setAt] = useState(0);
  const id = useId();
  const here = Math.min(at, keys.length - 1);
  const rowId = here >= 0 ? `${id}-${here}` : undefined;
  useEffect(() => {
    if (rowId) document.getElementById(rowId)?.scrollIntoView({ block: "nearest" });
  }, [rowId]);
  const reset = () => setAt(0);
  const type = (next: string) => (reset(), onText(next));
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") setAt(Math.max(Math.min(here + 1, keys.length - 1), 0));
    else if (event.key === "ArrowUp") setAt(Math.max(here - 1, 0));
    else if (event.key === " " && here >= 0 && !inPath) toggle(keys[here]!);
    else if (event.key === "Escape" && text) (event.stopPropagation(), type(""));
    else return;
    event.preventDefault();
  };
  return { id, here, current: keys[here], reset, type, field: { onKeyDown, "aria-controls": id, "aria-activedescendant": rowId } };
}

const Note = ({ children }: { children: ReactNode }) => <p className="px-3 py-2 text-sm text-muted-foreground">{children}</p>;
/** A source's rows, or with no `label` the note in their place; its field moves through them, so Tab passes it. */
const List = ({ id, label, children }: { id: string; label: string | false; children: ReactNode }) => (
  <div id={id} tabIndex={-1} {...(label && { role: "listbox", "aria-multiselectable": true, "aria-label": label })} className="-mx-1 flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-1 pb-1 outline-none">
    {children}
  </div>
);

/** A row the field ticks: highlighted, picked, never focused itself. */
const option = (id: string, on: boolean, here: boolean) => ({
  id,
  type: "button" as const,
  role: "option",
  tabIndex: -1,
  "aria-selected": on,
  "data-highlighted": here || undefined,
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault(),
  className: ROW,
});

// Memoized, as a list may run to hundreds and each key moves only two rows.
/** A repository, ticked, with its owner; cloning shows on it. */
const RepoRow = memo(function RepoRow({ id, repo, on, here, current, busy, onToggle }: { id: string; repo: string; on: boolean; here: boolean; current: boolean; busy: boolean; onToggle: (name: string) => void }) {
  const [owner, name] = repo.split("/");
  return (
    <button {...option(id, on, here)} disabled={busy} onClick={() => onToggle(repo)}>
      <CheckboxMark checked={on} />
      <Avatar login={owner ?? null} />
      <span className="min-w-0 truncate">
        <span className="text-muted-foreground">{owner} / </span>
        <span className="font-medium">{name}</span>
      </span>
      {current && <Spinner className="ms-auto size-icon-sm shrink-0 animate-spin" />}
    </button>
  );
});

/** A folder, ticked, with where it is; one in no repository says it gets git. */
const FolderRow = memo(function FolderRow({ id, path, on, here, plain, busy, onToggle }: { id: string; path: string; on: boolean; here: boolean; plain: boolean; busy: boolean; onToggle: (path: string) => void }) {
  return (
    <button {...option(id, on, here)} disabled={busy} onClick={() => onToggle(path)}>
      <CheckboxMark checked={on} />
      <Folder className="size-icon-sm shrink-0 text-muted-foreground" />
      <span className="min-w-0 shrink-0 truncate font-medium">{baseName(path)}</span>
      {plain && <span className="shrink-0 rounded-capsule bg-warning-wash px-2 py-0.5 text-xs text-warning">No git yet · we'll start it</span>}
      <span title={path} className="ms-auto min-w-0 truncate font-mono text-xs text-muted-foreground">
        {shortPath(path)}
      </span>
    </button>
  );
});

/** One account's repositories, filtered by what's typed; any repository's URL works too [D625]. */
export function Account({ github, any, shown, repo, rows, typed, picked, current, busy, onRepo, onToggle, takes }: {
  github: GitHub | null;
  /** The account has some, whatever's typed. */
  any: boolean;
  shown: readonly GitHubRepo[];
  repo: string;
  rows: Rows;
  typed: boolean;
  picked: readonly string[];
  current: string | null;
  busy: boolean;
  onRepo: (repo: string) => void;
  onToggle: (name: string) => void;
  takes: boolean;
}) {
  return (
    <>
      <div className={BOX}>
        <BrandMark brand="github" />
        {!/[:@]/.test(repo) && <span className="-me-2.5 font-mono text-xs text-muted-foreground">github.com/</span>}
        <input
          data-source-field
          value={repo}
          autoFocus={takes}
          spellCheck={false}
          autoComplete="off"
          disabled={busy}
          aria-label="Repository"
          {...rows.field}
          // A pasted GitHub link is its owner/name, so it clones with the account that sees it.
          onChange={(event) => onRepo(event.target.value.replace(/^\s*(https?:\/\/)?github\.com\//, ""))}
          className={BOX_INPUT}
        />
      </div>
      <List id={rows.id} label={shown.length > 0 && "Repositories"}>
        {github === null ? (
          <Note>Reading your repositories…</Note>
        ) : "gh" in github ? (
          <Note>
            {github.gh === "missing" ? "Install the GitHub CLI (gh) to see your repositories here." : "Connect GitHub to see your repositories here."} Any
            repository's URL works too.
          </Note>
        ) : shown.length === 0 ? (
          <Note>{any ? (typed ? "Not in your list; it'll be cloned from its address." : "No repository matches.") : "No repositories on GitHub yet."}</Note>
        ) : (
          shown.map(({ name }, index) => <RepoRow key={name} id={`${rows.id}-${index}`} repo={name} on={picked.includes(name)} here={index === rows.here} current={current === name && picked.includes(name)} busy={busy} onToggle={onToggle} />)
        )}
      </List>
    </>
  );
}

/** Folders on this computer: every project found to search, or any folder through the picker. */
export function ThisMac({ query, onQuery, rows, paths, shown, none = "No folder matches.", plain, chosen, onChoose, onPick, picking, busy, takes }: {
  query: string;
  onQuery: (query: string) => void;
  rows: Rows;
  paths: readonly string[] | null;
  shown: readonly string[];
  /** Said when none is shown: why the folder typed can't be one. */
  none?: string;
  plain: readonly string[];
  chosen: readonly string[];
  onChoose: (path: string) => void;
  onPick: () => void;
  picking: boolean;
  busy: boolean;
  takes: boolean;
}) {
  return (
    <>
      <div className={cx(BOX, "pe-1.5")}>
        <MagnifyingGlassSearch />
        <input data-source-field value={query} autoFocus={takes} spellCheck={false} autoComplete="off" disabled={busy} placeholder="Search folders…" aria-label="Search folders" {...rows.field} onChange={(event) => onQuery(event.target.value)} className={cx(BOX_INPUT, "font-sans text-sm")} />
        <TooltipIconButton tooltip="Choose a folder…" disabled={busy || picking} onClick={onPick}>
          {picking ? <Spinner className="animate-spin" /> : <FolderOpen />}
        </TooltipIconButton>
      </div>
      <List id={rows.id} label={shown.length > 0 && "Folders"}>
        {paths === null ? (
          <Note>Looking for your projects…</Note>
        ) : paths.length === 0 && !query ? (
          <Note>No other projects found on {HERE}. Choose any folder with the folder button.</Note>
        ) : shown.length === 0 ? (
          <Note>{none}</Note>
        ) : (
          shown.map((path, index) => <FolderRow key={path} id={`${rows.id}-${index}`} path={path} on={chosen.includes(path)} here={index === rows.here} plain={plain.includes(path)} busy={busy} onToggle={onChoose} />)
        )}
      </List>
    </>
  );
}

/** A new folder: where it goes (its picker) and its name; git starts in it. */
export function NewProject({ name, onName, parent, onParent, busy, takes }: { name: string; onName: (name: string) => void; parent: string; onParent: () => void; busy: boolean; takes: boolean }) {
  const field = useRef<HTMLInputElement>(null);
  // The name is there to be typed over.
  useEffect(() => (takes ? field.current?.select() : undefined), []);
  return (
    <>
      <p className="text-sm text-muted-foreground">An empty folder with git in it.</p>
      <div className={cx(BOX, "ps-1.5")}>
        <button type="button" disabled={busy} onClick={onParent} title="Choose where it goes" className="flex h-8 shrink-0 cursor-pointer items-center gap-2 rounded-capsule px-2 font-mono text-xs text-muted-foreground outline-none hover:bg-fill-hover hover:text-foreground focus-visible:focus-ring">
          <Folder />
          {native(parent)}
        </button>
        <span aria-hidden className="h-5 w-px shrink-0 bg-divider" />
        <input ref={field} value={name} autoFocus={takes} spellCheck={false} autoComplete="off" maxLength={200} disabled={busy} aria-label="Name" placeholder="my-project" onChange={(event) => onName(event.target.value)} className={BOX_INPUT} />
      </div>
    </>
  );
}

/** Git's name and email, asked when none is set: anything git takes, but not empty. Enter on the name goes on to the email. */
export function AskIdentity({ who, onChange, busy }: { who: GitIdentity; onChange: (who: GitIdentity) => void; busy: boolean }) {
  const email = useRef<HTMLInputElement>(null);
  const onName = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    email.current?.focus();
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm text-muted-foreground">This sets the name and email git uses for all your projects on {HERE}.</p>
      <div className="flex gap-2">
        <Input value={who.name} autoFocus data-own-enter onKeyDown={onName} disabled={busy} aria-label="Name for git" placeholder="Your name" onChange={(event) => onChange({ ...who, name: event.target.value })} />
        <Input ref={email} value={who.email} spellCheck={false} disabled={busy} aria-label="Email for git" placeholder="you@example.com" onChange={(event) => onChange({ ...who, email: event.target.value })} />
      </div>
    </div>
  );
}
