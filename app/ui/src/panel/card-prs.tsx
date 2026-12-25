import { useState } from "react";

import { Button } from "../components/button";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { DropdownMenuItem } from "../components/menu";
import { ChevronDown, EyeOff, Link, PR_LOOK, XCircle } from "../icons";
import { Eye } from "../icons/settings";
import { ago, STATE_WORDS } from "../landing/pr-words";
import { useUpdateBranch, useWatch } from "../pull-requests/watch";
import { CardSection, RowMenu, WarnLine } from "./card";
import { pastedRef, PR_WORDS } from "../../../shared/prs";
import { openPr } from "./open";
import { Line, Rows } from "./source/rows";
import type { KeptPrs, Pr } from "./types";

/**
 * A PR's row [D143]: its state's icon, "#n" and its title, and its state word, opening its page; a failed open PR
 * lists its failing check on the line under it. On hover its "…", with View pull request, Copy link and Watch, and
 * Update branch when behind its base.
 */
function PrRow({ owner, pr, nowMs }: { owner: string; pr: Pr; nowMs: number }) {
  const state = pr.state === "open" && pr.draft ? "draft" : pr.state;
  const { Icon, tint } = PR_LOOK[state];
  const view = pr.url ? () => openPr(owner, pr) : undefined;
  const open = pr.state === "open";
  const ref = pr.url ? pastedRef(pr.url) : null;
  const behind = open && (pr.health === "behind" || pr.mergeState === "behind");
  const { busy, update } = useUpdateBranch(owner, ref, pr.head);
  const { on: watching, toggle } = useWatch(owner, ref);
  const failedName = pr.failedChecks?.[0] ?? pr.failedCheckItems?.[0]?.name;
  const failedLabel = failedName ? `${failedName} failed` : pr.failed ? `${pr.failed} ${pr.failed === 1 ? "check" : "checks"} failed` : "Checks failed";
  const checksSummary = pr.checks
    ? `${pr.checks.ok}/${pr.checks.all} passed`
    : pr.passed != null && pr.failed != null
      ? `${pr.passed}/${pr.passed + pr.failed + (pr.running ?? 0)} passed`
      : null;
  const tip = [`#${pr.number} ${pr.title}`, watching && open && "Watching", open && pr.unresolved ? `${pr.unresolved} unresolved` : null].filter(Boolean).join(" · ");
  return (
    <div className="flex min-w-0 flex-col">
      <Line
        icon={<Icon className={tint} />}
        onClick={view}
        title={tip}
        end={
          <>
            {behind ? "Behind" : STATE_WORDS[state]}
            {pr.updatedAtMs && state !== "open" ? ` ${ago(pr.updatedAtMs, nowMs)}` : ""}
          </>
        }
        action={
          (view || pr.url) && (
            <>
              {behind && ref && (
                <Button variant="soft" size="xs" disabled={busy} onClick={update}>
                  {busy ? "Updating…" : "Update branch"}
                </Button>
              )}
              <RowMenu label={`More for PR #${pr.number}`}>
                {view && (
                  <DropdownMenuItem onClick={view}>
                    <Eye />
                    View pull request
                  </DropdownMenuItem>
                )}
                {pr.url && (
                  <DropdownMenuItem onClick={() => copyWithToast(pr.url!, "link")}>
                    <Link />
                    Copy link
                  </DropdownMenuItem>
                )}
                {open && ref && (
                  <DropdownMenuItem onClick={toggle}>
                    {watching ? <EyeOff /> : <Eye />}
                    {watching ? "Stop watching" : "Watch for updates"}
                  </DropdownMenuItem>
                )}
              </RowMenu>
            </>
          )
        }
      >
        <span className="font-medium text-foreground">#{pr.number}</span> <span className="text-muted-foreground">{pr.title}</span>
      </Line>
      {open && pr.health === "failed" && (
        <Line
          icon={<XCircle className="text-destructive" />}
          onClick={view}
          end={checksSummary && <span className="text-xs text-muted-foreground">{checksSummary}</span>}
          className="text-destructive"
        >
          {failedLabel}
        </Line>
      )}
    </div>
  );
}

/**
 * The session's pull requests, a section [D143]: Rust's order, open first, 3 then Show N more; merged ones
 * behind "Merged PRs", which shows and hides them, unless they are all there is. Failed checks surface in the header open or folded; a watch read
 * that failed keeps the last PRs with why [D1009].
 */
export function PrsCard({ owner, prs, kept, nowMs, offline = false }: { owner: string; prs: readonly Pr[]; kept?: KeptPrs | null; nowMs: number; offline?: boolean }) {
  const [showMerged, setShowMerged] = useState(false);
  if (prs.length === 0 && !kept?.error) return null;
  const row = (pr: Pr) => <PrRow key={`${pr.repo ?? ""}#${pr.number}`} owner={owner} pr={pr} nowMs={nowMs} />;
  const done = prs.filter((pr) => pr.state === "merged");
  const onlyMerged = done.length === prs.length;
  const openCount = prs.filter((pr) => pr.state === "open").length;
  const failedPrs = prs.filter((pr) => pr.state === "open" && pr.health === "failed");
  const attention = failedPrs.length === 0 ? undefined : failedPrs.length === 1 ? "Check failed" : `${failedPrs.length} failing`;
  const first = prs[0];
  const firstState = first ? (first.state === "open" && first.draft ? "draft" : first.state) : null;
  const foldedSummary =
    prs.length === 0
      ? undefined
      : prs.length === 1 && first && firstState
        ? `#${first.number} · ${STATE_WORDS[firstState]}`
        : openCount > 0
          ? `${openCount} open`
          : done.length > 0
            ? `${done.length} merged`
            : `${prs.length} closed`;
  return (
    <CardSection title={PR_WORDS.title} fold="pull-requests" count={prs.length} attention={attention} foldedSummary={foldedSummary}>
      <div className={cx("flex flex-col", offline && "opacity-disabled")} inert={offline}>
        <Rows items={prs.filter((pr) => pr.state !== "merged")} fold={3}>{row}</Rows>
        {done.length > 0 && (
          <>
            {(showMerged || onlyMerged) && done.map(row)}
            {!onlyMerged && (
              <Line
                icon={<ChevronDown className={showMerged ? "rotate-180" : "-rotate-90"} />}
                onClick={() => setShowMerged(!showMerged)}
                className="text-muted-foreground"
              >
                {showMerged ? PR_WORDS.hideMerged : PR_WORDS.merged}
              </Line>
            )}
          </>
        )}
        {kept?.error && <WarnLine text={["Couldn't check", kept.okAt && ago(kept.okAt, nowMs), kept.error.split("\n")[0]].filter(Boolean).join(" · ")} />}
      </div>
    </CardSection>
  );
}
