import { type ReactNode, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { RowAction, RowActionsSlot } from "../components/row-action";
import { Skeleton } from "../components/skeleton";
import { useDaemon } from "../daemon";
import { Check, DotsHorizontal, Filter, MagnifyingGlassSearch, Spinner, X, XCircleFilled } from "../icons";
import { PullRequestOpen } from "../icons/source";
import { Avatar } from "../landing/pr-parts";
import { Login } from "../projects/settings";
import { useStored } from "../sidebar/sidebar";
import { ALL as INBOX_ID, spaceHere } from "../sidebar/here";
import { spaceProject } from "../home/start";
import { ALL, inProject, useScoped, useSettled } from "./inbox";
import { age, PrRowItems } from "./row-menu";
import { blocked } from "../shell/titlebar";
import { openPrPage, pastedRef, pinned, prPageHash, type PrRow } from "./route";
import { SECTIONS, useSections } from "./sections";

/*
 * The Pull Requests page (EeR6H, CZ4nX): beside the sidebar its list card, the filter (Open or Closed) and a search that
 * takes GitHub's qualifiers or a pasted link, then Pinned, Needs your review and Yours; each row its author, title,
 * "repo #n · age" and its checks. The filter also picks a Project and an Account, as the inbox's menus did; opened from a
 * project's space it starts on that project. Beside it the PR picked, or with none how many wait on you and Review next.
 * Too narrow for both (the main area under 38rem, card-one-row), only one shows: the PR picked, else the list.
 */

type State = "open" | "closed";
const STATES: Record<State, string> = { open: "is:open", closed: "is:closed" };
const SHOWN = [
  { id: "review", title: "Needs your review", query: SECTIONS.find((each) => each.id === "review")!.query },
  { id: "authored", title: "Yours", query: SECTIONS.find((each) => each.id === "authored")!.query },
];
const FOUND = { id: "found", title: "Found", query: "involves:@me" };
const CHECKS: Record<string, [ReactNode, string]> = {
  success: [<Check className="text-success" />, "Checks passed"],
  failure: [<X className="text-destructive" />, "Checks failing"],
  error: [<X className="text-destructive" />, "Checks failing"],
  pending: [<Spinner className="text-faint-foreground motion-safe:animate-spin" />, "Checks running"],
  expected: [<Spinner className="text-faint-foreground motion-safe:animate-spin" />, "Checks running"],
};

export function PrCards({ current, children }: { current: string; children?: ReactNode }) {
  const [state, setState] = useStored<State>("pullRequests.list", "open");
  const [pick, setPick] = useStored<{ project: string; account?: string }>("pullRequests.scope", { project: ALL });
  const [typed, setTyped] = useState("");
  const words = useSettled(typed.trim());
  const { daemon, projects } = useDaemon();
  // Opened from a space, the project New chat would take there; from the Inbox, the pick kept. Read once, as New chat reads it.
  useEffect(() => {
    const project = spaceHere() !== INBOX_ID && spaceProject();
    if (project && project !== pick.project) setPick({ ...pick, project });
  }, []);
  // With no account picked, the project's own, as its Pull requests tab was preset.
  const { scopes, project, account, repos, scoped, as } = useScoped(pick, projects?.find((each) => each.id === pick.project)?.github_account ?? ALL);
  const searched = words ? [FOUND] : SHOWN;
  const queries = scoped ? searched.map((each) => [STATES[state], each.query, repos, words].filter(Boolean).join(" ")) : [];
  const { read, reading, again } = useSections(queries, as);
  const filtered = state === "closed" || !!project || account !== ALL;
  // What the filter narrows to, for the empty lines: "in Brigadier as @someone".
  const where = [project && `in ${project.name}`, account !== ALL && `as @${account}`].filter(Boolean).join(" ");
  const pinnedRows = pinned.use();
  // A PR in an earlier section isn't listed again; Pinned first, none while words search.
  const seen = new Set<string>();
  const pins = words ? [] : [{ id: "pinned", title: "Pinned", rows: pinnedRows.filter((row) => (row.state === "open") === (state === "open") && inProject(row, project) && seen.add(row.ref)), error: null }];
  const found = searched.map((each, i) => {
    const got = read?.found[queries[i]!];
    return { id: each.id, title: each.title, rows: got?.prs.filter((row) => !seen.has(row.ref) && seen.add(row.ref)), error: got?.error ?? null };
  });
  const sections = [...pins, ...found];
  // A pinned PR read again keeps its row as it is now, as the inbox does.
  useEffect(() => {
    const fresh = new Map(Object.values(read?.found ?? {}).flatMap((each) => each?.prs ?? []).map((row) => [row.ref, row]));
    const now = pinned.get();
    const next = now.map((row) => fresh.get(row.ref) ?? row);
    if (next.some((row, i) => JSON.stringify(row) !== JSON.stringify(now[i]))) pinned.set(next);
  }, [read]);
  // ⌘W puts the PR open back to the list, as closing its tab did.
  useEffect(() => window.brigadier?.onMenu((command) => command === "close-tab" && current && !blocked() && (window.location.hash = prPageHash())), [current]);
  const loading = scoped && !read?.error && found.some((each) => !each.rows);
  const empty = sections.every((each) => !each.rows?.length);
  const failed = empty ? (read?.error ?? (found.every((each) => each.error) ? found[0]!.error : null)) : null;
  // Signed out only when the search also failed: a token in the environment reads without a listed account.
  const signedOut = !!failed && scopes?.accounts.length === 0;
  const waiting = words || state !== "open" ? undefined : found[0]!.rows;
  const retry = () => reading || again();
  const body = !scoped ? (
    <EmptyState variant="centered" title="No connected git host repository" detail={`${project!.name} isn't on a connected git host`} className="px-4 py-12" />
  ) : failed ? (
    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
      <EmptyState variant="centered" title={signedOut ? "Not signed in to a code host" : "Unable to load pull requests"} detail={failed} />
      <Button variant="outline" size="sm" disabled={!daemon} onClick={retry}>
        Try again
      </Button>
    </div>
  ) : loading ? (
    <div aria-label="Loading pull requests" className="flex flex-col gap-4 px-2 pt-2">
      {[0, 1, 2].map((i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-3 w-2/5" />
        </div>
      ))}
    </div>
  ) : empty ? (
    <EmptyState variant="centered" title="No pull requests" detail={words ? "None match this search" : `You have no ${state} pull requests${where && ` ${where}`}`} className="px-4 py-12" />
  ) : (
    sections.map(
      (each) =>
        !!each.rows?.length && (
          <section key={each.id} className="flex flex-col">
            <h2 className="flex h-5.5 items-center gap-1.5 px-2 text-xs text-faint-foreground">
              {each.title}
              <span>{each.rows.length}</span>
            </h2>
            {each.error && <p className="px-2 text-xs text-destructive">{each.error}</p>}
            <ul className="flex flex-col">
              {each.rows.map((row) => (
                <PrListRow key={row.ref} row={row} current={row.ref === current} onChanged={again} />
              ))}
            </ul>
          </section>
        ),
    )
  );
  return (
    <>
      <nav aria-label="Pull requests" className={cx("page-card w-72.5 shrink-0 gap-2 px-2 pt-2 pb-3", current ? "@max-card-one-row:hidden" : "@max-card-one-row:flex-1")}>
        <div className="flex h-7 shrink-0 items-center ps-2">
          <h1 className="min-w-0 flex-1 truncate text-nav-title font-semibold">Pull Requests</h1>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<TooltipIconButton look="bar" className={cx("rounded-capsule", filtered && "text-link")} tooltip="Filter" />}>
              <Filter />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel variant="heading">Show</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={state} onValueChange={(next: State) => setState(next)}>
                <DropdownMenuRadioItem value="open" indicator={<Check className="size-icon-md" />}>Open</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="closed" indicator={<Check className="size-icon-md" />}>Closed</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel variant="heading">Project</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={project ? project.id : ALL} onValueChange={(id: string) => setPick({ ...pick, project: id })}>
                <DropdownMenuRadioItem value={ALL} indicator={<Check className="size-icon-md" />}>All projects</DropdownMenuRadioItem>
                {scopes?.projects.map((each) => (
                  <DropdownMenuRadioItem key={each.id} value={each.id} indicator={<Check className="size-icon-md" />}>
                    <span className="truncate">{each.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <DropdownMenuLabel variant="heading">Account</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={account} onValueChange={(login: string) => setPick({ ...pick, account: login })}>
                <DropdownMenuRadioItem value={ALL} indicator={<Check className="size-icon-md" />}>All accounts</DropdownMenuRadioItem>
                {scopes?.accounts.map((login) => (
                  <DropdownMenuRadioItem key={login} value={login} label={login} indicator={<Check className="size-icon-md" />}>
                    <Login login={login} />
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <label className="flex h-7.5 shrink-0 min-w-0 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
          <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
          <input
            aria-label="Search pull requests"
            placeholder="Search pull requests"
            value={typed}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground"
            onChange={(event) => {
              // A pasted link opens its PR at once.
              const ref = pastedRef(event.target.value);
              if (ref) openPrPage(ref);
              else setTyped(event.target.value);
            }}
            onKeyDown={(event) => event.key === "Escape" && typed && (event.stopPropagation(), setTyped(""))}
          />
          {typed && (
            <button type="button" aria-label="Clear search" className="flex shrink-0 cursor-pointer items-center rounded-capsule text-faint-foreground hover:text-foreground focus-visible:focus-ring" onClick={() => setTyped("")}>
              <XCircleFilled className="size-icon-sm" />
            </button>
          )}
        </label>
        <div className="scroll-edge-fade edge-fade-sidebar flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto">{body}</div>
      </nav>
      {current ? children : (
        <main className="page-card flex-1 items-center justify-center gap-3 px-6 text-center @max-card-one-row:hidden">
          <span className="flex size-12 items-center justify-center rounded-capsule bg-fill text-quiet-foreground">
            <PullRequestOpen className="size-5.5" />
          </span>
          <div className="flex flex-col gap-1">
            <h2 className="text-base font-medium">Pick a pull request</h2>
            {waiting ? (
              <p className="text-sm text-faint-foreground">{`${waiting.length ? `${waiting.length} ${waiting.length === 1 ? "is" : "are"}` : "None are"} waiting for your review${where && ` ${where}`}`}</p>
            ) : (
              scoped && empty && !words && !loading && !failed && <p className="text-sm text-faint-foreground">{`No ${state} pull requests${where && ` ${where}`}`}</p>
            )}
          </div>
          {!!waiting?.length && (
            <Button size="sm" onClick={() => openPrPage(waiting[0]!)}>
              Review next
            </Button>
          )}
        </main>
      )}
    </>
  );
}

/** A PR in the list: its author, title, "repo #n · age" and its checks; its "…" and a right-click open its menu. */
function PrListRow({ row, current, onChanged }: { row: PrRow; current: boolean; onChanged: () => void }) {
  const repo = row.ref.split("#")[0]!.split("/").slice(1).join("/");
  const checks = row.checks ? CHECKS[row.checks] : undefined;
  const open = () => openPrPage(row);
  const items = <PrRowItems row={row} onOpen={open} onChanged={onChanged} />;
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group/row relative" />}>
        <NavRow aria-current={current ? "page" : undefined} className="gap-2.5 py-2 group-hover/row:pe-9" onClick={open}>
          <Avatar login={row.author ?? null} size="size-6" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate">{row.title}</span>
            <span className="truncate text-xs text-faint-foreground">
              {row.draft && "Draft · "}
              {repo} #{row.number}
              {row.createdAtMs && ` · ${age(row.createdAtMs)}`}
            </span>
          </span>
          {checks && (
            <span role="img" aria-label={checks[1]} title={checks[1]} className="flex shrink-0 group-hover/row:hidden">
              {checks[0]}
            </span>
          )}
        </NavRow>
        <RowActionsSlot>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction aria-label={`Actions for ${row.title}`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">{items}</DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </ContextMenuTrigger>
      <ContextMenuContent>{items}</ContextMenuContent>
    </ContextMenu>
  );
}
