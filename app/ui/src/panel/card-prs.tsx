import { Button } from "../components/button";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { DropdownMenuItem } from "../components/menu";
import { Comment, EyeOff, Link, PR_LOOK, Warning, X } from "../icons";
import { Eye } from "../icons/settings";
import { ago, STATE_WORDS } from "../landing/pr-words";
import { useUpdateBranch, useWatch } from "../pull-requests/watch";
import { RowMenu, WarnLine } from "./card";
import { CardLine } from "./card-faces";
import { pastedRef, PR_WORDS } from "../../../shared/prs";
import { openPr } from "./open";
import { Line } from "./source/rows";
import type { KeptPrs, Pr } from "./types";

const Unresolved = ({ count }: { count: number }) => (
  <span role="img" aria-label={`${count} unresolved`} title={`${count} unresolved`} className="flex items-center gap-0.5 tabular-nums">
    <Comment className="size-icon-xs" />
    {count}
  </span>
);

/**
 * A PR's row [D143]: its state's icon, "#n" and its title, its state word, its age in its tip, opening its page; on
 * hover its "…", with View (the same) and Copy link. One nothing can open or copy has neither. An open one says how many
 * of its threads are open and when it's behind its base, with Update branch, and Watch wakes the chat for it.
 */
function PrRow({ owner, pr, nowMs }: { owner: string; pr: Pr; nowMs: number }) {
  const state = pr.state === "open" && pr.draft ? "draft" : pr.state;
  const { Icon, tint } = PR_LOOK[state];
  const view = pr.url ? () => openPr(owner, pr) : undefined;
  const open = pr.state === "open";
  const failed = open && pr.health === "failed";
  const ref = pr.url ? pastedRef(pr.url) : null;
  const behind = open && (pr.health === "behind" || pr.mergeState === "behind");
  const { busy, update } = useUpdateBranch(owner, ref, pr.head);
  const { on: watching, toggle } = useWatch(owner, ref);
  return (
    <Line
      icon={<Icon className={tint} />}
      title={[pr.title, pr.updatedAtMs && state !== "open" && `${STATE_WORDS[state]} ${ago(pr.updatedAtMs, nowMs)}`].filter(Boolean).join(" · ")}
      onClick={view}
      end={
        <>
          {failed && <X aria-label="Checks failed" className="size-icon-sm text-destructive" />}
          {open && Boolean(pr.unresolved) && <Unresolved count={pr.unresolved!} />}
          {watching && open && <Eye aria-label="Watching" className="size-icon-sm" />}
          {behind ? "Behind" : !(state === "open" && (failed || pr.unresolved || watching)) && STATE_WORDS[state]}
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
                  View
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
                  {watching ? "Stop watching" : "Watch"}
                </DropdownMenuItem>
              )}
            </RowMenu>
          </>
        )
      }
    >
      #{pr.number} <span className="text-muted-foreground">{pr.title}</span>
    </Line>
  );
}

/**
 * The session's pull requests, a line of the card [D143]: Rust's order, open first. What needs a look is on the line
 * itself: failed checks, open comments, a watch read that failed, which keeps the last PRs with why [D1009].
 */
export function PrsCard({ owner, prs, kept, nowMs, offline = false }: { owner: string; prs: readonly Pr[]; kept?: KeptPrs | null; nowMs: number; offline?: boolean }) {
  if (prs.length === 0 && !kept?.error) return null;
  const open = prs.filter((pr) => pr.state === "open");
  const unresolved = open.reduce((sum, pr) => sum + (pr.unresolved ?? 0), 0);
  return (
    <CardLine
      id="pull-requests"
      icon={<PR_LOOK.open.Icon />}
      label={PR_WORDS.title}
      sum={
        <>
          {kept?.error && <Warning role="img" aria-label="Couldn't check" className="size-icon-sm text-warning" />}
          {open.some((pr) => pr.health === "failed") && <X role="img" aria-label="Checks failed" className="size-icon-sm text-destructive" />}
          {unresolved > 0 ? <Unresolved count={unresolved} /> : prs.length > 0 && prs.length}
        </>
      }
      items={prs}
      row={(pr) => (
        <div key={`${pr.repo ?? ""}#${pr.number}`} className={cx(offline && "opacity-disabled")} inert={offline}>
          <PrRow owner={owner} pr={pr} nowMs={nowMs} />
        </div>
      )}
      named={(pr) => `#${pr.number} ${pr.title}`}
      after={kept?.error && <WarnLine text={["Couldn't check", kept.okAt && ago(kept.okAt, nowMs), kept.error.split("\n")[0]].filter(Boolean).join(" · ")} />}
    />
  );
}
