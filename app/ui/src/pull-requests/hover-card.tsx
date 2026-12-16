import { PreviewCard } from "@base-ui/react/preview-card";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";

import { cx } from "../components/cx";
import { menuSurface } from "../components/menu";
import { Skeleton } from "../components/skeleton";
import { spacingPx } from "../components/tooltip";
import { ask } from "../daemon";
import { StateIcon } from "../landing/pr-parts";
import { STATE_WORDS } from "../landing/pr-words";
import type { PullRequest } from "../landing/pull-requests";
import { prName, type PrRow } from "./route";

// Each PR's last read this run: a second hover shows it at once.
const read = new Map<string, PullRequest>();
const FRESH_MS = 60_000;

/** The PR's kept read, else a fresh one; undefined until one lands, null when the host can't say. `live`: a kept one over a minute old is read again. */
function usePr(ref: string, open: boolean, live: boolean): PullRequest | null | undefined {
  const [pr, setPr] = useState<PullRequest | null | undefined>(read.get(ref));
  useEffect(() => {
    if (!open) return;
    const land = (next: PullRequest) => (read.set(ref, next), setPr(next));
    const stale = (kept: PullRequest) => live && Date.now() - (kept.checkedAtMs ?? 0) > FRESH_MS;
    const fresh = () => ask({ op: "run", args: ["host", "@", "view", ref] }, (reply) => (reply.ok && reply.pr ? land(reply.pr) : setPr(read.get(ref) ?? null)));
    const was = read.get(ref);
    if (was) return setPr(was), void (stale(was) && fresh());
    ask({ op: "run", args: ["host", "@", "view", ref, "kept"] }, (kept) => {
      if (kept.ok && kept.pr) land(kept.pr);
      if (!kept.ok || !kept.pr || stale(kept.pr)) fresh();
    });
  }, [ref, open, live]);
  return pr;
}

/** A card shown on resting on `children`: over it, or (`beside`) beside the sidebar. Its links and buttons can be reached. */
export function HoverCard({ beside = false, open, onOpenChange, card, children }: { beside?: boolean; open?: boolean; onOpenChange?: (open: boolean) => void; card: ReactNode; children: ReactElement }) {
  return (
    <PreviewCard.Root open={open} onOpenChange={onOpenChange}>
      <PreviewCard.Trigger render={children} />
      <PreviewCard.Portal>
        <PreviewCard.Positioner side={beside ? "right" : "top"} align={beside ? "start" : "center"} sideOffset={beside ? () => spacingPx() * 3 : 6} className="z-popup">
          <PreviewCard.Popup className={cx(menuSurface, "flex w-72 flex-col gap-1.5 p-3")}>{card}</PreviewCard.Popup>
        </PreviewCard.Positioner>
      </PreviewCard.Portal>
    </PreviewCard.Root>
  );
}

/**
 * A PR link's hover card [D163]: repository · #n, its state, its title on up to three lines, then +/− and how
 * many files. A list that has its `row` shows that till the read lands, and puts `more` under it.
 */
export function PrHoverCard({ refName, row, more, children }: { refName: string; row?: PrRow; more?: (pr: PullRequest | null | undefined, close: () => void) => ReactNode; children: ReactElement }) {
  const [open, setOpen] = useState(false);
  const pr = usePr(refName, open, Boolean(more));
  const known = pr ?? row;
  const state = pr ? pr.state : row?.state === "open" && row.draft ? "draft" : row?.state;
  return (
    <HoverCard
      beside={Boolean(more)}
      open={open}
      onOpenChange={setOpen}
      card={
        <>
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {state && <StateIcon state={state} />}
            <span className="min-w-0 flex-1 truncate">{prName(refName)}</span>
            {state && <span>{STATE_WORDS[state]}</span>}
          </span>
          {known ? (
            <>
              <span className="line-clamp-3 text-sm text-foreground">{known.title}</span>
              {known.additions != null && (
                <span className="flex gap-2 text-xs text-muted-foreground tabular-nums">
                  <span className="text-success">+{known.additions}</span>
                  <span className="text-destructive">−{known.deletions}</span>
                  {pr && (
                    <span>
                      {pr.files} file{pr.files === 1 ? "" : "s"}
                    </span>
                  )}
                </span>
              )}
            </>
          ) : pr === undefined ? (
            <Skeleton className="h-4 w-full" />
          ) : (
            <span className="text-sm text-muted-foreground">Unable to load this pull request</span>
          )}
          {more?.(pr, () => setOpen(false))}
        </>
      }
    >
      {children}
    </HoverCard>
  );
}
