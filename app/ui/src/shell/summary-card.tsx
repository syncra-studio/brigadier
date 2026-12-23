import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";

import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { type Row, threadSource, useDaemonProjects, useDaemonStatus, useRow } from "../daemon";
import { useStart } from "../home/start";
import { BackgroundCard } from "../panel/background";
import { AttachmentsCard, type CardFile, ChangesCard, FolderChanges, summaryReady, type TouchedRepo } from "../panel/card";
import { PrsCard } from "../panel/card-prs";
import { frontBranch } from "../panel/create-pr";
import { ResultsCard } from "../panel/card-results";
import { SourcesCard } from "../panel/card-sources";
import { isWorking, pickRepo, useRepoPick } from "../panel/git";
import { daemonRun } from "../session/composer";
import { useMark } from "../session/turn";
import { showRow } from "../thread/place";
import { Plan } from "../panel/plan";
import { openPr, openReview } from "../panel/open";
import { useSource } from "../panel/source/view";
import { AgentsCard } from "../workers/live";
import { closeFloating, SummaryPane, SURFACE, useHasSummary } from "./summary-pane";
import { openAttachment } from "./tab-store";

/** Renders the plan card once the session has steps, matching the sidebar and Chat tab's working mark. */
function PlanBody({ owner, row }: { owner: string; row: Row }) {
  const working = useMark(row, true) === "working";
  const places = useSyncExternalStore(threadSource.subscribe, () => {
    const session = threadSource.get();
    return session?.id === owner ? session.steps : undefined;
  });
  // Floating, the summary would cover the place a step leads to.
  return <Plan owner={owner} plan={row.plan!} working={working} places={places} surface={SURFACE} onJump={(n) => (closeFloating(owner), showRow(owner, n))} />;
}

/** The plan's own card under the summary; nothing while the session has no plan. Short of room, the summary scrolls
 *  first, down to its one title row, then the plan's list does. */
export function PlanCard({ owner }: { owner: string }) {
  const row = useRow(owner);
  if (!row?.plan?.length) return null;
  return <PlanBody owner={owner} row={row} />;
}

/** `owner`'s checkout as the card's Changes row shows it, and what its branch menu acts with: the card's and the
 *  sidebar's top pill's. */
export function useCardBranch(owner: string) {
  const projects = useDaemonProjects();
  const row = useRow(owner);
  const { data, ops } = useSource(owner);
  // A start's own project until Rust's row, so the card's title is there from its first frame.
  const start = useStart(owner);
  const projectId = row ? row.project : start?.project;
  const project = projects?.find((each) => each.id === projectId)?.name ?? null;
  // Until its new worktree's first read, the branch Rust named for it, so the card is whole as the session starts [D85].
  // Subscribe only to the branch string so streaming tokens never re-render the summary cards.
  const named = useSyncExternalStore(threadSource.subscribe, () => {
    const s = threadSource.get();
    const making = s?.id === owner ? s.setup?.steps.find((step) => step.kind === "worktree" && step.state !== "failed") : undefined;
    return making?.kind === "worktree" ? making.branch : null;
  });
  const shown = summaryReady(data) || !named ? data : { ...data, source: { checkout: "worktree" as const, branch: named, remote: null, upstream: null, ahead: 0, behind: 0, staged: [], changes: [], merging: null, rebasing: null, sinceBase: [] } };
  // A folder chat's card lists its folder's repos, read again as the session changes [D494, D544, D341].
  const folderChat = projects?.find((each) => each.id === projectId)?.kind === "folder";
  // The session row's kept PRs [D1009]; a folder chat's are its own and each claimed repo's, as they change.
  const kept = row?.prs ?? undefined;
  const prs = (folderChat ? null : shown.prs) ?? kept?.prs ?? [];
  return { row, data: shown, ops, projectId, project, folderChat, kept, prs };
}

const sentFiles = new Map<string, CardFile[]>();

/** The chat with its summary and plan cards beside or over it: every session's, the summary in no project with no
 *  changes nor PRs. */
export function SummarySlot({ owner, children }: { owner: string; children: ReactNode }) {
  const { daemon } = useDaemonStatus();
  const { row, data: shown, ops, projectId, project, folderChat, kept, prs } = useCardBranch(owner);
  const has = useHasSummary(owner);
  const loose = projectId === null;
  const updated = row?.updated;
  // Each session's last read, so a switch shows its own files at once rather than the last session's.
  const [, setRead] = useState(0);
  const files = sentFiles.get(owner) ?? [];
  // Read again as the session's folder changes, which is when a message's files have become the session's.
  useEffect(() => {
    if (!has) return;
    let live = true;
    void daemonRun(["attach", owner, "list"]).then((reply) => {
      const sent = (reply.files ?? []).filter((file: { sent: boolean; name: string }) => file.sent);
      sentFiles.set(owner, sent.map((file: CardFile) => ({ id: file.id, name: file.name, label: file.label, mime: file.mime, url: `/attachment/${owner}/${file.id}` })));
      if (live) setRead((n) => n + 1);
    });
    return () => {
      live = false;
    };
  }, [owner, has, updated]);
  const picked = useRepoPick(owner);
  const [touched, setTouched] = useState<TouchedRepo[] | null>(null);
  // Read again after a branch move on one of its repos, and on focus, as a terminal may have moved one [D341].
  const [moves, setMoves] = useState(0);
  useEffect(() => {
    if (!folderChat) return;
    const again = () => setMoves((n) => n + 1);
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, [folderChat]);
  useEffect(() => {
    if (!has || !folderChat) return;
    let live = true;
    void daemonRun(["source", owner, "repos"]).then((reply) => {
      if (!live || !reply.ok) return;
      setTouched(reply.repos);
      // Files and Review read the first repo it changed until another is picked.
      const first = reply.repos.find((repo: TouchedRepo) => repo.changed);
      if (!picked && first) pickRepo(owner, first.name);
    });
    return () => {
      live = false;
    };
  }, [owner, has, folderChat, updated, picked, moves, daemon]);
  // ⌘K's PR commands act on this card's branch [D170].
  const source = shown.source;
  useEffect(() => {
    if (folderChat || !source) return;
    const open = prs.find((pr) => pr.state === "open" && (!pr.branch || pr.branch === source.branch)) ?? null;
    frontBranch.current = { owner, repo: project, branch: source.branch, changed: source.staged.length + source.changes.length > 0, remote: Boolean(source.remote), open };
  }, [folderChat, source, prs, owner, project]);
  // Not drawn until its data is in: no skeleton first. In this order [D128].
  const ready = has && (loose || (folderChat ? touched !== null : summaryReady(shown)));
  const card = ready ? (
    <>
      <div className={cx(SURFACE, "min-h-13 shrink-9999 overflow-y-auto hide-scrollbar empty:hidden")}>
        {loose ? null : folderChat ? (
          <FolderChanges
            key={projectId ?? ""}
            repos={touched ?? []}
            project={projectId ?? ""}
            projectName={project ?? projectId ?? ""}
            agentWorking={isWorking(row)}
            offline={!daemon}
            onReview={(repo) => (pickRepo(owner, repo), openReview(owner))}
            onMoved={() => setMoves((n) => n + 1)}
          />
        ) : (
          <ChangesCard data={shown} project={project} ops={ops} nowMs={Date.now()} onReview={() => openReview(owner)} owner={owner} prs={prs} onViewPr={(pr) => openPr(owner, pr)} />
        )}
        {!loose && <PrsCard owner={owner} prs={prs} kept={kept} nowMs={Date.now()} offline={shown.offline} />}
        <AgentsCard owner={owner} />
        <BackgroundCard owner={owner} />
        <ResultsCard owner={owner} />
        <SourcesCard key={`sources-${owner}`} owner={owner} />
        <AttachmentsCard key={owner} files={files} onOpen={(file, label) => openAttachment(owner, file.id, label)} />
        {/* Drawn only while every card above draws nothing; with a plan, its card stands alone. */}
        {!row?.plan?.length && <EmptyState variant="centered" title="Nothing here yet" detail="What this chat changes, runs and makes shows here" className="m-auto hidden only:flex" />}
      </div>
      <PlanCard owner={owner} />
    </>
  ) : null;
  return (
    <SummaryPane owner={owner} card={card} room={has}>
      {children}
    </SummaryPane>
  );
}
