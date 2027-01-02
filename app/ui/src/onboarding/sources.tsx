import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { useOnline } from "../daemon";
import { Branch, ChevronRight, Desktop, FolderPlus } from "../icons";
import { Avatar } from "../landing/pr-parts";
import { isPath, type Picked } from "../projects/adding";
import { cloneUrl, folderFromUrl, folderProblem } from "../projects/clone";
import { baseName, newProjectId, useProjects } from "../projects/projects";
import type { FolderCheck, GitHub, GitIdentity, Source } from "../projects/store";
import { BrandMark } from "../settings/plugins-marks";
import { errorText } from "./api";
import { MAC } from "./parts";
import { Account, AskIdentity, native, NewProject, shortPath, ThisMac, useRows } from "./source-panes";

export { shortPath };

/*
 * Where a project comes from, for onboarding's Projects step and Add project both: one file [D676]. A column of sources
 * (This Mac, each signed-in GitHub account, New project) and the chosen one's list beside it. Picks are kept across
 * sources, each source counts its own, and the caller's one button adds them all [D636, D668, D672]. By keyboard: ↑ and ↓
 * walk the column, → goes to its field, which keeps the keyboard over its list (source-panes.tsx).
 */

/** "mac", "new", or a GitHub account as `@login` (`@` alone: gh's own, missing or signed out). */
type Where = string;
const SHORTHAND = /^[\w.-]+\/[\w.-]+$/;
const Count = ({ n }: { n: number }) => (n ? <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-medium text-primary-fg">{n}</span> : null);

// The column is a tree, Git › GitHub › accounts, every row in one type and colour [D679].
const SIDE = "flex h-9 w-full shrink-0 items-center gap-2 rounded-surface px-2.5 text-start text-sm svg:size-icon-sm svg:shrink-0 svg-uncoloured:text-muted-foreground";
const DEPTH = ["", "ps-6.5", "ps-10.5"];

/** A branch of the tree (Git, GitHub): its sources are the rows under it. */
const Group = ({ icon, label, depth = 0 }: { icon: ReactNode; label: string; depth?: number }) => (
  <div className={cx(SIDE, DEPTH[depth])}>
    {icon}
    <span className="min-w-0 flex-1 truncate">{label}</span>
  </div>
);

function Side({ on, where, icon, label, count, disabled, onClick, depth = 0 }: { on: boolean; where: Where; icon: ReactNode; label: string; count: number; disabled: boolean; onClick: () => void; depth?: number }) {
  return (
    <button
      type="button"
      aria-current={on || undefined}
      data-where={where}
      tabIndex={on ? 0 : -1}
      disabled={disabled}
      onClick={onClick}
      className={cx(SIDE, DEPTH[depth], "cursor-pointer outline-none hover:bg-fill-subtle focus-visible:focus-ring disabled:cursor-not-allowed", on && "bg-fill-hover font-medium")}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <Count n={count} />
    </button>
  );
}

/**
 * The sources and their lists, and what the button does. Both lists come from what Rust read while the steps before were
 * open, so they're there on arrival [D627]. A folder picked (or the one ⇧⌘O opened on) is checked: a project already added
 * goes to `onExisting`, a folder in no repository is ticked and gets git, a missing one opens New on it. `finish` adds the
 * ticked folders, clones the ticked repositories (each with the account it's listed under [D625, D634]) and, while New is
 * open, creates the new one; then hands their ids to `onDone`. With `onPicks` (the sheet) it adds nothing itself: what's
 * picked, else the highlighted row, is handed over at once.
 */
export function useProjectSources({ source, offline, initialPath = "", onExisting, onDone, onPicks }: {
  source: Source;
  offline: boolean;
  initialPath?: string;
  onExisting?: (id: string) => void;
  onDone?: (ids: string[]) => Promise<unknown> | void;
  onPicks?: (picks: Picked[]) => void;
}) {
  const [where, setWhere] = useState<Where>("mac");
  const mac = where === "mac";
  // Whether a source just shown takes the keyboard: not one walked to in the column, nor the sheet's first, whose dialog does.
  const [takes, setTakes] = useState(!onPicks);
  const [folded, setFolded] = useState(false);
  const pane = useRef<HTMLDivElement>(null);
  const enter = () => pane.current?.querySelector("input")?.select();
  const [repo, setRepo] = useState("");
  const [typedOn, setTypedOn] = useState<string | undefined>(undefined);
  const [query, setQuery] = useState("");
  const [name, setName] = useState("my-project");
  // Where a clone or a new one goes: picked, else the folder most of your projects are in [D627].
  const [picked, setParent] = useState<string | null>(null);
  const projects = useProjects() ?? [];
  const added = projects.map((project) => project.folder);
  // A clone or new repository keeps its id until this ends, so one whose reply was lost (or whose finish
  // failed) isn't made twice: once its project is there, pressing again only finishes [D168].
  const [made, setMade] = useState<string | null>(null);
  const [cloned, setCloned] = useState<Record<string, string>>({});
  const madeDone = made !== null && projects.some((project) => project.id === made);
  const [history, setHistory] = useState<{ found: string[]; parent: string } | null>(null);
  const found = history?.found ?? null;
  const parent = picked ?? history?.parent ?? "~/Development/";
  const [github, setGitHub] = useState<GitHub | null>(null);
  // Folders picked with the folder button (or ⇧⌘O's), which the history leaves out; the plain ones get git.
  const [byHand, setByHand] = useState<string[]>([]);
  const [plain, setPlain] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  // Each repository picked, with the account it was ticked under; another account's tick moves it [D680].
  const [picks, setPicks] = useState<Record<string, string>>({});
  const repos = Object.keys(picks);
  const [current, setCurrent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"adding" | "picking" | null>(null);
  // Asked once a new repository needs a first commit and git has no name or email; saved as the button goes on.
  const [who, setWho] = useState<GitIdentity | null>(null);
  const online = !offline;
  const daemon = useOnline();

  useEffect(() => {
    if (!online) return;
    let live = true;
    const failed = (cause: unknown) => live && setError(errorText(cause));
    if (!history) source.history().then((read) => live && setHistory(read), (cause) => (failed(cause), live && setHistory({ found: [], parent: "~/Development/" })));
    if (!github) source.github().then((answer) => live && setGitHub(answer), failed);
    return () => {
      live = false;
    };
  }, [online, daemon, source]);

  // A path typed or pasted is looked up as the folder button's is, and is the first row (Windows copies one in quotes).
  const asked = query.trim().replace(/^"|"$/g, "").replace(/(?<=[^\\/:])[\\/]+$/, "");
  const path = mac && isPath.test(asked) ? asked : "";
  const [read, setRead] = useState<{ path: string; check?: FolderCheck }>({ path: "" });
  const looking = path !== "" && online && read.path !== path;
  const there = path && !looking ? read.check : undefined;
  // With no way to open one added already, it says so.
  const addedAlready = !onExisting && there && "project_id" in there && there.project_id;
  const at = addedAlready ? undefined : there?.kind === "repo" ? there.repo : there?.kind === "plain" || there?.kind === "folder" ? there.path : undefined;
  useEffect(() => {
    if (!path || !online) return;
    let live = true;
    const wait = setTimeout(() => source.check(path).catch(() => undefined).then((check) => live && setRead({ path, check })), 150);
    return () => ((live = false), clearTimeout(wait));
  }, [path, online, source]);
  const listedPaths = found && [...byHand.filter((each) => !found.includes(each)), ...found].filter((each) => !added.includes(each));
  const paths = listedPaths && at ? [at, ...listedPaths.filter((each) => each !== at)] : listedPaths;
  const apply = (check: FolderCheck) => {
    if (check.kind === "invalid") return setError(check.reason);
    if (check.kind === "missing") {
      const short = shortPath(check.path).replace(/\/+$/, "");
      const cut = short.lastIndexOf("/") + 1;
      return (setTakes(true), setWhere("new"), setParent(short.slice(0, cut)), setName(short.slice(cut)));
    }
    if (check.kind !== "plain" && check.project_id) return onExisting?.(check.project_id);
    const path = check.kind === "repo" ? check.repo : check.path;
    setWhere("mac");
    setByHand((all) => (all.includes(path) ? all : [path, ...all]));
    setChosen((all) => (all.includes(path) ? all : [...all, path]));
    if (check.kind === "plain") setPlain((all) => (all.includes(path) ? all : [...all, path]));
    setQuery("");
    rows.reset();
  };
  const take = useEffectEvent((path: string) => source.check(path).then(apply, (cause: unknown) => setError(errorText(cause))));
  useEffect(() => {
    if (initialPath && online) void take(initialPath);
  }, [initialPath, online, daemon]);
  const pick = async () => {
    setError(null);
    setBusy("picking");
    try {
      const path = await source.pick();
      enter();
      if (path) apply(await source.check(path));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(null);
    }
  };
  const pickParent = () =>
    source.pick(parent).then(
      (picked) => picked && setParent(`${shortPath(picked).replace(/\/+$/, "")}/`),
      (cause: unknown) => setError(errorText(cause)),
    );

  const listed = github && "repos" in github ? github.repos : [];
  // Each account once, in gh's order; a list read with no account in gh's file is gh's own, `@`.
  const accounts = github && "repos" in github && listed.length ? [...new Set(listed.map((each) => `@${each.account ?? ""}`))] : github ? ["@"] : [];
  // What's typed is cloned too when it's a URL, or an `owner/name` no list holds.
  const typed = repo.trim();
  const url = /[:@]/.test(typed);
  const extra = typed && (url || (SHORTHAND.test(typed) && !listed.some((each) => each.name.toLowerCase().includes(typed.toLowerCase())))) && !repos.includes(typed) ? [typed] : [];
  const targets = [...repos, ...extra];
  const folders = chosen.filter((path) => !added.includes(path));
  const fresh = where === "new" ? name.trim() : "";
  const inits = [...folders.filter((path) => plain.includes(path)), ...(fresh && !madeDone ? [`${parent}${fresh}`] : [])];
  const words = query.trim().toLowerCase();
  const shownPaths = (paths ?? []).filter((each) => each === at || each.toLowerCase().includes(words));
  // The sheet leaves out one already added, as ⌘K does: its first row is what Enter adds.
  const had = new Set(onPicks ? added.map((path) => baseName(path).toLowerCase()) : []);
  const mine = listed.filter((each) => `@${each.account ?? ""}` === where && !had.has(folderFromUrl(each.name).toLowerCase()));
  const shownRepos = mine.filter((each) => url || each.name.toLowerCase().includes(typed.toLowerCase()));
  const flip = useCallback((path: string) => setChosen((all) => (all.includes(path) ? all.filter((each) => each !== path) : [...all, path])), []);
  const flipRepo = useCallback((next: string) => (setPicks(({ [next]: was, ...rest }) => (`@${was}` === where ? rest : { ...rest, [next]: where.slice(1) })), setError(null)), [where]);
  const typeIn = mac ? setQuery : (next: string) => (setRepo(next), setTypedOn(where), setError(null));
  // The looked-up one is taken as the folder button's is, till it's ticked.
  const ticked = at !== undefined && chosen.includes(at);
  const choose = useCallback((path: string) => (there && path === at && !ticked ? apply(there) : flip(path)), [there, ticked]);
  const rows = useRows(mac ? shownPaths : where === "new" ? [] : shownRepos.map((each) => each.name), mac ? choose : flipRepo, mac ? query : repo, typeIn, path !== "");
  // The sheet with nothing picked adds the highlighted row.
  const bare = onPicks && !folders.length && !targets.length && !fresh ? rows.current : undefined;
  const goingFolders = bare !== undefined && mac ? [bare] : folders;
  const goingRepos = bare !== undefined && !mac ? [bare] : targets;
  // What's been picked, in that order, with the id of each one added: kept across presses, so one added before
  // another failed still counts. "" is the new one.
  const order = useRef(new Map<string, string | undefined>()).current;
  const going = [...goingFolders, ...goingRepos, ...(fresh ? [""] : [])];
  // One unpicked before it was added loses its place; while adding, one leaves the picks as it's listed, its id still to come.
  if (!busy) for (const [each, id] of order) if (!id && !going.includes(each)) order.delete(each);
  for (const each of going) if (!order.has(each)) order.set(each, undefined);
  const total = goingFolders.length + goingRepos.length + (fresh ? 1 : 0);
  const single = total !== 1 ? null : fresh || (goingFolders[0] ? baseName(goingFolders[0]) : folderFromUrl(goingRepos[0]!));
  // Through gh when it can (a private repository, the account that sees it); else git itself clones its URL.
  const byName = (from: string) => SHORTHAND.test(from) && !(github && "gh" in github);

  // The account it's listed under clones it; a typed one, the account whose list it was typed in [D625, D634].
  const accountOf = (each: string) => (each === bare ? where.slice(1) : picks[each] || (each === typed ? typedOn?.slice(1) : undefined)) || undefined;

  const finish = async () => {
    if (onPicks) {
      const problem = fresh ? folderProblem(fresh) : null;
      if (problem) return setError(problem);
      if (bare !== undefined && bare === at && there && "project_id" in there && there.project_id) return onExisting?.(there.project_id);
      return onPicks([
        ...goingFolders.map((folder): Picked => ({ folder, init: plain.includes(folder) || (folder === at && there?.kind === "plain") ? "here" : undefined })),
        ...goingRepos.map((each): Picked => ({ folder: `${parent}${folderFromUrl(each)}`, repo: each, github: byName(each.replace(/\.git$/, "")), account: accountOf(each) })),
        ...(fresh ? [{ folder: `${parent}${fresh}`, init: "new" } satisfies Picked] : []),
      ]);
    }
    setBusy("adding");
    setError(null);
    try {
      for (const path of inits) {
        const known = await source.identity(path);
        if (!known.set) {
          if (!who) return (setWho(known), setBusy(null));
          await source.identity(path, who.name, who.email);
        }
      }
      setWho(null);
    } catch (cause) {
      return (setError(errorText(cause)), setBusy(null));
    }
    let failed: string | null = null;
    const add = (key: string, id: string, work: Promise<unknown>) => work.then(() => order.set(key, id), (cause) => (failed = errorText(cause)));
    for (const path of folders) {
      const id = newProjectId();
      await add(path, id, source.add(id, path, plain.includes(path) ? "here" : undefined));
    }
    // Each its own id, kept, so one already cloned isn't again when pressed after another failed [D168].
    for (const each of targets) {
      const from = each.replace(/\.git$/, "");
      const id = cloned[each] ?? newProjectId();
      if (projects.some((project) => project.id === id)) {
        order.set(each, id);
        continue;
      }
      setCloned((all) => ({ ...all, [each]: id }));
      setCurrent(each);
      await add(each, id, source.clone(id, byName(from) ? from : cloneUrl(each), `${parent}${folderFromUrl(each)}`, byName(from), accountOf(each)));
    }
    setCurrent(null);
    if (!fresh) {
      // Not on New: nothing to make.
    } else if (madeDone) {
      // Made already: only the finish is left.
      order.set("", made);
    } else if ((failed = folderProblem(fresh)) === null) {
      const id = made ?? newProjectId();
      setMade(id);
      await add("", id, source.add(id, `${parent}${fresh}`, "new"));
    }
    if (failed) setError(failed);
    else await Promise.resolve(onDone?.([...order.values()].filter((id) => id !== undefined))).catch((cause: unknown) => setError(errorText(cause)));
    setBusy(null);
  };

  const adding = busy === "adding";
  // Nothing picked needs no daemon: the step can be skipped while it's away.
  const disabled = (!online && (total > 0 || Boolean(onPicks))) || (where === "new" && !fresh) || (inits.length > 0 && who !== null && !(who.name.trim() && who.email.trim()));
  const hint = adding && current ? `Cloning ${current}…` : where === "new" ? `In ${native(parent)}` : goingRepos.length ? `Clones go into ${native(parent)}` : undefined;
  const go = (next: Where, walked = false) => (setTakes(!walked), setWhere(next), rows.reset(), setError(null));
  const side = (each: Where) => ({ where: each, on: where === each, disabled: busy !== null, onClick: () => (where === each ? enter() : go(each)) });
  /** ↑ and ↓ walk the sources, each showing as it's reached; → opens GitHub's accounts or goes to the source's field; ← shuts them, out of the walk while they still fold. */
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled:not([data-slot=collapsible-content][data-closed] button)")];
    const at = buttons.indexOf(event.target as HTMLButtonElement);
    const head = at >= 0 && buttons[at]!.dataset.where === undefined;
    const step = event.key === "ArrowDown" || (event.key === "ArrowRight" && head && !folded) ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const next = buttons[at + step];
      next?.focus();
      if (next?.dataset.where) go(next.dataset.where, true);
    } else if (event.key === "ArrowRight") head ? setFolded(false) : enter();
    else if (event.key === "ArrowLeft" && head) setFolded(true);
    else return;
    event.preventDefault();
  };
  const account = (each: string) => {
    const login = each.slice(1);
    const count = repos.filter((name) => picks[name] === login).length + (typedOn === each ? extra.length : 0);
    return <Side key={each} {...side(each)} depth={login ? 2 : 1} icon={login ? <Avatar login={login} size="size-4" /> : <BrandMark brand="github" />} label={login || "GitHub"} count={count} />;
  };
  const body = (
    <div className="flex min-h-0 flex-1 gap-4">
      <nav aria-label="Where the project comes from" onKeyDown={walk} className="flex w-56 shrink-0 flex-col gap-0.5 overflow-y-auto border-e border-divider pe-3">
        <Side {...side("mac")} icon={<Desktop />} label={MAC ? "This Mac" : "This computer"} count={folders.length} />
        <Group icon={<Branch />} label="Git" />
        {/* Signed in, GitHub folds its accounts (its picks stay, counted on it while shut); else it's the one source [D679, D686]. */}
        {accounts[0] === "@" ? (
          accounts.map(account)
        ) : (
          <Collapsible open={!folded} onOpenChange={(open) => setFolded(!open)} className="flex flex-col gap-0.5">
            <CollapsibleTrigger tabIndex={folded && accounts.includes(where) ? 0 : -1} className={cx(SIDE, DEPTH[1], "group cursor-pointer outline-none hover:bg-fill-subtle focus-visible:focus-ring")}>
              <BrandMark brand="github" />
              <span className="min-w-0 flex-1 truncate">GitHub</span>
              <span className="group-data-panel-open:hidden">
                <Count n={targets.length} />
              </span>
              <ChevronRight aria-hidden className="transition-transform group-data-panel-open:rotate-90" />
            </CollapsibleTrigger>
            <CollapsibleContent className="flex flex-col gap-0.5">{accounts.map(account)}</CollapsibleContent>
          </Collapsible>
        )}
        <span className="my-2 h-px shrink-0 bg-divider" />
        <Side {...side("new")} icon={<FolderPlus />} label="New project" count={0} />
      </nav>
      <div ref={pane} className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        {where === "new" ? (
          <NewProject name={name} onName={(next) => (setName(next), setError(null))} parent={parent} onParent={() => void pickParent()} busy={adding} takes={takes} />
        ) : mac ? (
          <ThisMac query={query} onQuery={rows.type} rows={rows} paths={looking && !shownPaths.length ? null : paths} shown={shownPaths} none={addedAlready ? "Added already." : there?.kind === "invalid" ? there.reason : undefined} plain={at && there?.kind === "plain" ? [...plain, at] : plain} chosen={chosen} onChoose={choose} onPick={() => void pick()} picking={busy === "picking"} busy={adding || !online} takes={takes} />
        ) : (
          <Account
            key={where}
            github={github}
            any={listed.length > 0}
            shown={shownRepos}
            repo={repo}
            rows={rows}
            picked={repos.filter((name) => `@${picks[name]}` === where)}
            current={current}
            busy={adding}
            typed={extra.length > 0}
            onRepo={rows.type}
            onToggle={flipRepo}
            takes={takes}
          />
        )}
        {inits.length > 0 && who && <AskIdentity who={who} onChange={setWho} busy={adding} />}
        {!online && <p className="text-sm text-muted-foreground">Brigadier isn't answering · reconnecting…</p>}
        <ErrorLine error={error} />
      </div>
    </div>
  );
  return { body, total, single, hint, adding, cloning: current !== null, disabled, finish };
}
