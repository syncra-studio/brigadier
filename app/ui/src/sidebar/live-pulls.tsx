import { type DragEvent, type ReactNode, useMemo } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { DropdownMenuItem } from "../components/menu";
import { NavRow } from "../components/nav";
import { openLink, swapped } from "../browser/links";
import type { PeekPlace } from "../browser/peek";
import { useDaemonProjects, useRow, useRows } from "../daemon";
import { Branch, Chat, Check, Comment, Eye, EyeOff, Filter, Reload, SidebarSpinner, Warning, XCircleFilled } from "../icons";
import { Star } from "../icons/composer";
import { StateIcon } from "../landing/pr-parts";
import type { PullRequest } from "../landing/pull-requests";
import { store } from "../onboarding/api";
import { PrHoverCard } from "../pull-requests/hover-card";
import { openReview } from "../pull-requests/review";
import { useLiveSearch, useSeenPrs } from "../pull-requests/sections";
import { useUpdateBranch, useWatch } from "../pull-requests/watch";
import { useSettings } from "../settings/api";
import { FOLDER_DRAG, heldFolder } from "./drop";
import { AutoFolder, openChat, QuietLine } from "./live-parts";
import { isPullsFiltered, openPrInPeek, openPullsFilter, projectOfPr, useLiveScopes } from "./live-pulls-filter";
import { pinPlace } from "./pin-store";
import { stepIn } from "./row";
import { dismissPull, hideLive, newFolder, restorePulls, useSpaces } from "./spaces";
import { inPullRepos, inTrouble, livePulls, type LivePull, normPullRef, PULL_PREFS, pullBadge, pullsQuery, type PullTone, staleWords, wholeSha } from "../../../shared/live-folders";
import { pastedRef } from "../../../shared/prs";
import { newFolderId, type PullFolderPrefs } from "../../../shared/spaces";

/*
 * Pull requests folders, the one a space shows by itself and those kept, drawn the same: the pull requests matching each
 * folder's filters (role, states, drafts, search, project, account) merged with its chats' fresher reads, the most urgent
 * first. Rust keeps each one's filters and dismissed by its `id`: a kept folder's own, else its space's.
 */

const TONES: Record<PullTone, string> = { bad: "text-destructive", warn: "text-warning", good: "text-success", quiet: "text-faint-foreground" };
/** The folders changed this run: one that shows by itself stays while it's empty, so its filter can be put back. */
const touched = store<string[]>([]);

/** Visible count text for live folders and tiles: lower bound (`30+`) while incomplete, capped at `max` (`99+`), null at zero. */
export const pullCountText = (count: number, lowerBound: boolean, max?: number): string | null =>
  count <= 0 ? null : max != null && count > max ? `${max}+` : lowerBound ? `${count}+` : String(count);

/** A folder's pull requests and what it says of their read; `on`: it's to be read, `here`: it's the one showing. */
export function usePulls(id: string, space: string, on: boolean, here: boolean) {
  const projects = useDaemonProjects();
  const rows = useRows();
  const { ofProject, ofRow, pullPrefs } = useSpaces();
  const prefs = pullPrefs[id] ?? PULL_PREFS;
  const scopes = useLiveScopes(on);
  const inside = useMemo(() => new Set(projects?.filter((each) => ofProject(each) === space).map((each) => each.id)), [projects, ofProject, space]);
  const pickedProject = prefs.project && prefs.project !== "all" ? scopes?.projects.find((each) => each.id === prefs.project) : undefined;
  const scoped = !pickedProject || pickedProject.repos.length > 0;
  const repos = useMemo(() => {
    if (!scopes) return [];
    if (prefs.project === "all") return prefs.filter !== "all" || Boolean(prefs.query?.trim()) ? [] : scopes.projects.flatMap((each) => each.repos);
    if (pickedProject) return pickedProject.repos;
    return scopes.projects.filter((each) => inside.has(each.id)).flatMap((each) => each.repos);
  }, [scopes, prefs.project, prefs.filter, prefs.query, pickedProject, inside]);
  const query = on && scopes && scoped ? pullsQuery(prefs, repos, prefs.project === "all") : null;
  const search = useLiveSearch(query, here);
  const accountScoped = Boolean(prefs.account?.trim());
  const chats = useMemo(() => {
    // Explicitly account-filtered folders rely on their own `--as` search rows so other-account chats never leak in.
    if (!on || accountScoped) return [];
    return (rows ?? []).flatMap((row) => {
      if (!row.prs?.prs.length || row.archived || row.worker) return [];
      if (pickedProject) {
        const prs = row.prs.prs.filter((pr) => {
          const ref = pr.url && pastedRef(pr.url);
          return Boolean(ref && inPullRepos(ref, pickedProject.repos));
        });
        return prs.length ? [{ ...row, prs: { ...row.prs, prs } }] : [];
      }
      if (prefs.project && prefs.project !== "all" && !scopes) return [];
      if (prefs.project !== "all" && ofRow(row) !== space) return [];
      return [row];
    });
  }, [on, accountScoped, rows, pickedProject, prefs.project, scopes, ofRow, space]);
  const candidateRefs = useMemo(() => {
    if (!on || accountScoped) return [];
    const refs = new Set<string>();
    for (const pr of search.found?.prs ?? []) refs.add(normPullRef(pr.ref, pr.url));
    for (const row of chats)
      for (const pr of row.prs?.prs ?? []) {
        const ref = pr.url && pastedRef(pr.url);
        if (ref) refs.add(normPullRef(ref, pr.url));
      }
    return [...refs].sort();
  }, [on, accountScoped, search.found?.prs, chats]);
  const seen = useSeenPrs(candidateRefs, on && !accountScoped);
  const pulls = useMemo(
    () => livePulls(chats, search.found?.prs ?? [], prefs, { rowAt: search.rowAt, seen }),
    [chats, search.found?.prs, prefs, search.rowAt, seen],
  );
  const stale = staleWords(search.found?.authIssue, search.found?.error);
  const read = Boolean(scopes && (!query || search.loaded));
  const hasMore = Boolean(query && search.hasMore);
  const loadingMore = Boolean(query && search.loadingMore);
  const lowerBound = Boolean(query && search.lowerBound);
  const complete = Boolean(scoped && scopes && search.online && !stale && (!query || search.complete));
  const projectOf = (url: string) => projectOfPr(url, prefs, scopes, inside);
  return {
    pulls,
    space,
    projectOf,
    prefs,
    scopes,
    scoped,
    again: search.again,
    more: search.more,
    hasMore,
    loadingMore,
    lowerBound,
    complete,
    online: search.online,
    countLabel: pullCountText(pulls.length, lowerBound),
    stale,
    why: search.found?.authIssue?.message ?? search.found?.error ?? undefined,
    read,
  };
}

export type Pulls = ReturnType<typeof usePulls>;

/** Conflicts or failing checks in a closed folder. */
export const TroubleMark = ({ pulls }: { pulls: LivePull[] }) =>
  pulls.some(inTrouble) ? (
    <span role="img" aria-label="Conflicts or failing checks" title="Conflicts or failing checks" className="flex shrink-0">
      <Warning className="size-icon-sm text-warning" />
    </span>
  ) : null;

/** A folder's rows: its pull requests, on-demand Load more when incomplete, defined loading/offline/empty/error lines. */
export function pullRows(id: string, depth: number, { pulls, space, projectOf, prefs, scoped, again, more, hasMore, loadingMore, stale, why, read, complete, online }: Pulls, onPicked?: () => void): ReactNode[] {
  if (!scoped) return [<QuietLine key="unscoped" id={`unscoped:${id}`} depth={depth}>No connected git host repository</QuietLine>];
  const urls = pulls.map((pull) => pull.url);
  const place = { account: prefs.account, space, projectOf };
  const empty = isPullsFiltered(prefs) ? "None match these filters" : "No pull requests";
  const rows: ReactNode[] = pulls.map((pull) => <PullRow key={pull.ref} id={id} pull={pull} urls={urls} place={place} depth={depth} again={again} onPicked={onPicked} />);
  if (hasMore) {
    rows.push(
      <QuietLine key="more" id={`more:${id}`} depth={depth} onClick={loadingMore || !online ? undefined : more}>
        {loadingMore ? "Loading more…" : "Load more"}
      </QuietLine>,
    );
  }
  if (!pulls.length && !hasMore && !stale) {
    if (!online) rows.push(<QuietLine key="offline" id={`offline:${id}`} depth={depth}>Offline</QuietLine>);
    else if (!read) rows.push(<QuietLine key="loading" id={`loading:${id}`} depth={depth}>Loading…</QuietLine>);
    else if (complete) rows.push(<QuietLine key="none" id={`none:${id}`} depth={depth}>{empty}</QuietLine>);
  }
  if (stale) rows.push(<QuietLine key="stale" id={`stale:${id}`} depth={depth} title={why} onClick={online ? again : undefined}>{stale}</QuietLine>);
  else if (!online && (pulls.length > 0 || hasMore)) rows.push(<QuietLine key="offline" id={`offline:${id}`} depth={depth}>Offline</QuietLine>);
  return rows;
}

/** One: its state mark, title and what's most urgent about it; a click opens its page in Peek, which steps through the folder's (`urls`); resting on it, its card. */
function PullRow({ id, pull, urls, place, depth, again, onPicked }: { id: string; pull: LivePull; urls: string[]; place: PeekPlace; depth: number; again: () => void; onPicked?: () => void }) {
  const badge = pullBadge(pull);
  return (
    <li data-flip={`p:${id}:${pull.ref}`}>
      <PrHoverCard refName={pull.ref} row={pull} account={place.account} more={(pr, close) => <PullFacts id={id} pull={pull} pr={pr} urls={urls} place={place} again={again} close={close} onPicked={onPicked} />}>
        <NavRow
          {...stepIn(depth)}
          onClick={(event) => {
            onPicked?.();
            if (swapped(event)) openLink(pull.url, { swap: true, among: urls, inApp: true });
            else openPrInPeek(pull.url, urls, place);
          }}
        >
          <StateIcon state={pull.state === "open" && pull.draft ? "draft" : pull.state} />
          <span className="min-w-0 flex-1 truncate">{pull.title}</span>
          <span className={cx("flex shrink-0 items-center gap-1 text-xs tabular-nums", TONES[badge.tone])}>
            {pull.running && badge.label === "Running" && (
              <span className="inline-flex motion-safe:animate-row-spin will-change-transform">
                <SidebarSpinner className="size-icon-sm" />
              </span>
            )}
            {badge.label}
          </span>
        </NavRow>
      </PrHoverCard>
    </li>
  );
}

const FACT = "flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground svg:size-icon-xs svg:shrink-0";
const MOST_CHECKS = 4;

/** Its card's rest: its checks with the failing ones' pages, its open threads and base, its chat, and what can be done. */
function PullFacts({ id, pull, pr, urls, place, again, close, onPicked }: { id: string; pull: LivePull; pr: PullRequest | null | undefined; urls: string[]; place: PeekPlace; again: () => void; close: () => void; onPicked?: () => void }) {
  const chat = useRow(pull.session);
  const sha = pull.sha ?? wholeSha(pr?.head);
  const { busy, update } = useUpdateBranch(pull.session, pull.ref, sha, again);
  const { on: watching, toggle } = useWatch(pull.session, pull.ref);
  const failing = pr ? pr.checks.filter((each) => each.state === "failed") : (pull.failedCheckItems ?? []);
  const of = (state: "running" | "passed") => pr?.checks.filter((each) => each.state === state).length ?? 0;
  const failed = pr ? failing.length : pull.failed;
  const checks = [failed && `${failed} failing`, of("running") && `${of("running")} running`, of("passed") && `${of("passed")} passed`].filter(Boolean).join(" · ");
  const threads = pr ? new Set(pr.comments.flatMap((each) => (each.thread && each.resolved === false ? [each.thread] : []))).size : (pull.unresolved ?? 0);
  const behind = pr?.mergeState ? pr.mergeState === "behind" : pull.behind;
  const conflicts = pr?.mergeState ? pr.mergeState === "dirty" : pull.conflicts;
  return (
    <>
      {checks && (
        <span className={FACT}>
          {failed ? <XCircleFilled className="text-destructive" /> : <Check />}
          Checks: {checks}
        </span>
      )}
      {failing.slice(0, MOST_CHECKS).map((check) => (
        <Button key={check.name} variant="link-blue" size="inline" disabled={!check.url} className="ms-4.5 max-w-full self-start" onClick={(event) => (close(), onPicked?.(), openLink(check.url!, { swap: swapped(event), among: failing.flatMap((each) => each.url ?? []) }))}>
          <span className="truncate">{check.name}</span>
        </Button>
      ))}
      {failing.length > MOST_CHECKS && <span className="ms-4.5 text-xs text-faint-foreground">and {failing.length - MOST_CHECKS} more</span>}
      {conflicts && <span className={FACT}><Warning className="text-destructive" />Conflicts with its base</span>}
      {threads > 0 && <span className={FACT}><Comment />{threads === 1 ? "1 unresolved thread" : `${threads} unresolved threads`}</span>}
      {behind && <span className={FACT}><Branch />Behind {pull.base ?? pr?.base ?? "its base"}</span>}
      {chat && (
        <Button variant="soft" size="xs" className="max-w-full self-start" onClick={() => (close(), openChat(chat.id))}>
          <Chat />
          <span className="truncate">{chat.title || "Untitled"}</span>
        </Button>
      )}
      <span className="flex flex-wrap gap-1 pt-1">
        {behind && <Button variant="soft" size="xs" disabled={busy} onClick={update}>{busy ? "Updating…" : "Update branch"}</Button>}
        {chat && (
          <Button variant="soft" size="xs" aria-pressed={watching} onClick={toggle}>
            {watching && <Eye />}
            {watching ? "Watching" : "Watch"}
          </Button>
        )}
        <Button variant="soft" size="xs" onClick={() => (close(), openReview(pull))}>Ask in chat</Button>
        <Button variant="soft" size="xs" onClick={() => (close(), touch(id), void dismissPull(id, { ...pull, sha }))}>Dismiss</Button>
        <Button
          variant="soft"
          size="xs"
          onClick={(event) => {
            close();
            onPicked?.();
            if (swapped(event)) openLink(pull.url, { swap: true, among: urls, inApp: true });
            else openPrInPeek(pull.url, urls, place);
          }}
        >
          Open on {pr?.host ?? pull.ref.split("/")[0]}
        </Button>
      </span>
    </>
  );
}

const touch = (id: string) => void (touched.get().includes(id) || touched.set([...touched.get(), id]));

/** Promotes the space's auto Pull requests folder into a kept folder (preserving its filters) so it can live in Favorites. */
export async function materializeAutoPulls(space: string, prefs: PullFolderPrefs, id = newFolderId()): Promise<string | null> {
  const ok = await newFolder({ space, project: null, parent: null, place: Date.now() }, [], { id, name: "Pull requests", live: { kind: "pulls" }, prefs });
  return ok ? id : null;
}

/** A folder's own menu: Filters, Refresh and dismissed ones. */
export function PullsMenu({ id, space, name, prefs, again, onEdit }: { id: string; space: string; name: string; prefs: Pulls["prefs"]; again: () => void; onEdit?: () => void }) {
  const dismissed = Object.keys(prefs.dismissed).length;
  return (
    <>
      <DropdownMenuItem onClick={() => (touch(id), onEdit ? onEdit() : openPullsFilter(id, space, name))}>
        <Filter />
        Filters…
      </DropdownMenuItem>
      <DropdownMenuItem onClick={again}>
        <Reload />
        Refresh
      </DropdownMenuItem>
      {dismissed > 0 && (
        <DropdownMenuItem onClick={() => void restorePulls(id)}>
          <Eye />
          Restore {dismissed} dismissed
        </DropdownMenuItem>
      )}
    </>
  );
}

/** A kept Pull requests folder, as `useLive` takes it. */
export function useKeptPulls(id: string, space: string, name: string, on: boolean, depth: number) {
  const read = usePulls(id, space, on, on);
  if (!on) return null;
  return { count: read.countLabel, tip: undefined, items: pullRows(id, depth, read), menu: <PullsMenu id={id} space={space} name={name} prefs={read.prefs} again={read.again} />, mark: <TroubleMark pulls={read.pulls} />, gone: "No pull request is closed." };
}

/** A space's own Pull requests folder: not where the space keeps or hides one, nor with the setting off. */
export function SessionPullsFolder({ space, here }: { space: string; here: boolean }) {
  const { folders, list } = useSpaces();
  const own = list.find((one) => one.id === space);
  const on = Boolean(useSettings().value?.live_pr_folders) && !own?.hidden_live?.includes("pulls") && !folders.some((each) => each.live?.kind === "pulls" && each.space === space);
  const read = usePulls(space, space, on, here);
  const stays = touched.use().includes(space) || isPullsFiltered(read.prefs);
  const onDragStart = (event: DragEvent) => {
    const id = newFolderId();
    event.dataTransfer.setData(FOLDER_DRAG, id);
    Object.assign(heldFolder, { id, space, project: null, parent: null, place: Date.now(), pinned: false, autoSpace: space });
  };
  return (
    <AutoFolder
      kind="pulls"
      space={space}
      title="Pull requests"
      shown={on && (read.pulls.length > 0 || read.hasMore || stays)}
      ready={read.read}
      count={read.countLabel ?? (read.complete ? 0 : null)}
      mark={<TroubleMark pulls={read.pulls} />}
      onDragStart={onDragStart}
      onDragEnd={() => void (heldFolder.autoSpace = "")}
      menu={
        <>
          <PullsMenu id={space} space={space} name="Pull requests" prefs={read.prefs} again={read.again} />
          <DropdownMenuItem onClick={() => void materializeAutoPulls(space, read.prefs).then((id) => id && pinPlace({ kind: "folder", folder: id, label: "Pull requests" }))}>
            <Star />
            Add to favorites
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => void (own && hideLive(own, "pulls", true))}>
            <EyeOff />
            Hide folder
          </DropdownMenuItem>
        </>
      }
    >
      {pullRows(space, 1, read)}
    </AutoFolder>
  );
}
