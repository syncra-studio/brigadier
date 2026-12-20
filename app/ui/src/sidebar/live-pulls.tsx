import { type ReactNode, useEffect, useMemo, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "../components/menu";
import { NavRow } from "../components/nav";
import { openLink, swapped } from "../browser/links";
import { useDaemonProjects, useOnline, useRow, useRows } from "../daemon";
import { Branch, Chat, Check, Comment, ExternalLink, Eye, EyeOff, Filter, Pencil, SidebarSpinner, Warning, XCircleFilled } from "../icons";
import { StateIcon } from "../landing/pr-parts";
import type { PullRequest } from "../landing/pull-requests";
import { store } from "../onboarding/api";
import { PrHoverCard } from "../pull-requests/hover-card";
import { openReview } from "../pull-requests/review";
import { prPageHash } from "../pull-requests/route";
import { fetchScopes, type Scopes, scopesCache, useLiveSearch } from "../pull-requests/sections";
import { useUpdateBranch, useWatch } from "../pull-requests/watch";
import { useSettings } from "../settings/api";
import { AutoFolder, openChat, QuietLine } from "./live-parts";
import { stepIn } from "./row";
import { dismissPull, draftPulls, filterPulls, hideLive, restorePulls, useSpaces } from "./spaces";
import { inTrouble, livePulls, type LivePull, PULL_FILTERS, PULL_PREFS, pullBadge, pullsQuery, type PullTone, staleWords, wholeSha } from "../../../shared/live-folders";
import type { PullFilter } from "../../../shared/spaces";

/*
 * Pull requests folders, the one a space shows by itself and one kept, drawn the same: the open pull requests its chats
 * have with the ones its filter finds in its projects' repositories, the most urgent first. Rust keeps each one's filter,
 * drafts and dismissed by its `id`: a kept folder's own, else its space's.
 */

const TONES: Record<PullTone, string> = { bad: "text-destructive", warn: "text-warning", good: "text-success", quiet: "text-faint-foreground" };
/** The folders changed this run: one that shows by itself stays while it's empty, so its filter can be put back. */
const touched = store<string[]>([]);

/** A folder's pull requests and what it says of their read; `on`: it's to be read, `here`: it's the one showing. */
function usePulls(id: string, space: string, on: boolean, here: boolean) {
  const online = useOnline();
  const projects = useDaemonProjects();
  const rows = useRows();
  const { ofProject, ofRow, pullPrefs } = useSpaces();
  const prefs = pullPrefs[id] ?? PULL_PREFS;
  const [scopes, setScopes] = useState<Scopes | null>(scopesCache?.value ?? null);
  const inside = new Set(projects?.filter((each) => ofProject(each) === space).map((each) => each.id));
  // Read again on reconnect and as projects come; one the last read missed asks past the cache.
  const fresh = !!scopes && [...inside].some((each) => !scopes.projects.some((one) => one.id === each));
  const ids = [...inside].join(" ");
  useEffect(() => void (on && online && fetchScopes(fresh).then((next) => next && setScopes(next))), [on, online, ids]);
  const query = on && scopes ? pullsQuery(prefs, scopes.projects.filter((each) => inside.has(each.id)).flatMap((each) => each.repos)) : null;
  const { found, again } = useLiveSearch(query, here);
  const pulls = useMemo(() => {
    const chats = on ? (rows ?? []).filter((row) => row.prs?.prs.length && !row.archived && !row.worker && ofRow(row) === space) : [];
    return livePulls(chats, found?.prs ?? [], prefs);
  }, [on, rows, found, prefs, space, ofRow]);
  return { pulls, prefs, again, stale: staleWords(found?.authIssue, found?.error), why: found?.authIssue?.message ?? found?.error ?? undefined, read: Boolean(scopes && (!query || found)) };
}

type Pulls = ReturnType<typeof usePulls>;

/** Conflicts or failing checks in a closed folder. */
const TroubleMark = ({ pulls }: { pulls: LivePull[] }) =>
  pulls.some(inTrouble) ? (
    <span role="img" aria-label="Conflicts or failing checks" title="Conflicts or failing checks" className="flex shrink-0">
      <Warning className="size-icon-sm text-warning" />
    </span>
  ) : null;

/** A folder's rows: its pull requests, or that there are none, over why the last read failed. */
function pullRows(id: string, depth: number, { pulls, again, stale, why, read }: Pulls): ReactNode[] {
  const urls = pulls.map((pull) => pull.url);
  return [
    ...pulls.map((pull) => <PullRow key={pull.ref} id={id} pull={pull} urls={urls} depth={depth} again={again} />),
    ...(pulls.length || !read || stale ? [] : [<QuietLine key="none" id={`none:${id}`} depth={depth}>No pull requests</QuietLine>]),
    ...(stale ? [<QuietLine key="stale" id={`stale:${id}`} depth={depth} title={why} onClick={again}>{stale}</QuietLine>] : []),
  ];
}

/** One: its state mark, title and what's most urgent about it; a click opens its page in Peek, which steps through the folder's (`urls`); resting on it, its card. */
function PullRow({ id, pull, urls, depth, again }: { id: string; pull: LivePull; urls: string[]; depth: number; again: () => void }) {
  const badge = pullBadge(pull);
  return (
    <li data-flip={`p:${id}:${pull.ref}`}>
      <PrHoverCard refName={pull.ref} row={pull} more={(pr, close) => <PullFacts id={id} pull={pull} pr={pr} again={again} close={close} />}>
        <NavRow {...stepIn(depth)} onClick={(event) => openLink(pull.url, { swap: swapped(event), among: urls })}>
          <StateIcon state={pull.draft ? "draft" : pull.state} />
          <span className="min-w-0 flex-1 truncate">{pull.title}</span>
          <span className={cx("flex shrink-0 items-center gap-1 text-xs tabular-nums", TONES[badge.tone])}>
            {pull.running && badge.label === "Running" && <SidebarSpinner className="size-icon-sm motion-safe:animate-row-spin" />}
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
function PullFacts({ id, pull, pr, again, close }: { id: string; pull: LivePull; pr: PullRequest | null | undefined; again: () => void; close: () => void }) {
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
        <Button key={check.name} variant="link-blue" size="inline" disabled={!check.url} className="ms-4.5 max-w-full self-start" onClick={() => (close(), openLink(check.url!, { among: failing.flatMap((each) => each.url ?? []) }))}>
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
        <Button variant="soft" size="xs" onClick={() => (close(), openLink(pull.url, { among: [pull.url] }))}>Open on {pr?.host ?? pull.ref.split("/")[0]}</Button>
      </span>
    </>
  );
}

const touch = (id: string) => void (touched.get().includes(id) || touched.set([...touched.get(), id]));

/** A folder's own menu: its filter, drafts and dismissed ones. */
function PullsMenu({ id, prefs }: { id: string; prefs: Pulls["prefs"] }) {
  const dismissed = Object.keys(prefs.dismissed).length;
  return (
    <>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Filter />
          Filter
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <DropdownMenuRadioGroup value={prefs.filter} onValueChange={(filter: PullFilter) => (touch(id), void filterPulls(id, filter))}>
            {PULL_FILTERS.map((each) => (
              <DropdownMenuRadioItem key={each.value} value={each.value} indicator={<Check className="size-icon-md" />}>
                {each.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuCheckboxItem checked={prefs.includeDrafts} onCheckedChange={(on) => (touch(id), void draftPulls(id, on))}>
        <Pencil />
        Show drafts
      </DropdownMenuCheckboxItem>
      {dismissed > 0 && (
        <DropdownMenuItem onClick={() => void restorePulls(id)}>
          <Eye />
          Restore {dismissed} dismissed
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => void (window.location.hash = prPageHash())}>
        <ExternalLink />
        Open Pull requests
      </DropdownMenuItem>
    </>
  );
}

/** A kept Pull requests folder, as `useLive` takes it. */
export function useKeptPulls(id: string, space: string, on: boolean, depth: number) {
  const read = usePulls(id, space, on, on);
  if (!on) return null;
  return { count: read.pulls.length, tip: undefined, items: pullRows(id, depth, read), menu: <PullsMenu id={id} prefs={read.prefs} />, mark: <TroubleMark pulls={read.pulls} />, gone: "No pull request is closed." };
}

/** A space's own Pull requests folder: not where the space keeps or hides one, nor with the setting off. */
export function SessionPullsFolder({ space, here }: { space: string; here: boolean }) {
  const { folders, list } = useSpaces();
  const own = list.find((one) => one.id === space);
  const on = Boolean(useSettings().value?.live_pr_folders) && !own?.hidden_live?.includes("pulls") && !folders.some((each) => each.live?.kind === "pulls" && each.space === space);
  const read = usePulls(space, space, on, here);
  const stays = touched.use().includes(space);
  return (
    <AutoFolder
      kind="pulls"
      space={space}
      title="Pull requests"
      shown={on && (read.pulls.length > 0 || stays)}
      ready={read.read}
      count={read.pulls.length}
      mark={<TroubleMark pulls={read.pulls} />}
      menu={
        <>
          <PullsMenu id={space} prefs={read.prefs} />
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
