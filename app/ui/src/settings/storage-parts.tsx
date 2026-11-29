import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Skeleton } from "../components/skeleton";
import { Reload } from "../icons";
import { type Holder, KINDS, type Kind, SOME, type Storage, gb } from "./storage-data";

export const titleOf = (holder: Holder) => holder.title || "New session";

/** A size at a row's end, or a grey block until it is counted. */
export function Size({ value, ready = true, className }: { value: number; ready?: boolean; className?: string }) {
  if (!ready) return <Skeleton className="h-4 w-14" />;
  return <span className={cx("shrink-0 text-label tabular-nums", className)}>{gb(value)}</span>;
}

/** Kinds side by side, each as wide as its share; `rest` is the empty end of the track. */
export function ShareBar({ parts, rest = 0, thin = false, label }: { parts: { kind: Kind; size: number }[]; rest?: number; thin?: boolean; label: string }) {
  return (
    <div role="img" aria-label={label} className={cx("flex w-full gap-px overflow-hidden rounded-capsule bg-muted", thin ? "h-1" : "h-2.5")}>
      {parts
        .filter((part) => part.size >= SOME)
        .map(({ kind, size }) => (
          <span key={kind} data-share={size} className={cx("storage-share h-full", KINDS.find((each) => each.kind === kind)!.fill)} />
        ))}
      {rest > 0 && <span data-share={rest} className="storage-share h-full" />}
    </div>
  );
}

export function TotalBar({ storage }: { storage: Storage }) {
  const parts = KINDS.filter(({ kind }) => storage.ready(kind)).map(({ kind }) => ({ kind, size: storage.kindSize(kind) }));
  return <ShareBar label="What Brigadier uses, by kind" parts={parts} rest={storage.counting ? storage.total / 2 + 4e9 : 0} />;
}

/** Counts it all again. */
export function Recount({ storage, online }: { storage: Storage; online: boolean }) {
  return (
    <Button variant="soft" size="sm" disabled={storage.counting || storage.freeing !== null || !online} onClick={storage.recount}>
      <Reload aria-hidden className={storage.counting ? "animate-spin motion-reduce:animate-none" : undefined} />
      Refresh
    </Button>
  );
}

/** What Free up space never takes. */
export function Stays() {
  return <p className="text-xs text-quiet-foreground">Chats, unmerged work, branches and anything a working agent uses stay.</p>;
}
