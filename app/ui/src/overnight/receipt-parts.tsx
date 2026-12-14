import { Badge } from "../components/badge";
import { cx } from "../components/cx";
import { viewImage, type ViewerImage } from "../components/image-viewer";
import { Check, Compare, ShieldExclamation, XCircleFilled } from "../icons";
import { urlOf } from "../session/files";
import {
  INVARIANT_LABEL,
  type OvernightReceipt,
  RECEIPT_WORDS,
  type ReceiptShot,
  VERDICT_BADGE,
  VERDICT_LABEL,
  reviewTallyText,
} from "../../../shared/overnight";

export function VerdictBadge({ receipt }: { receipt: OvernightReceipt }) {
  return <Badge variant={VERDICT_BADGE[receipt.verdict]}>{VERDICT_LABEL[receipt.verdict]}</Badge>;
}

/** Hero or viewport screenshot from real saved PNG artifacts, opening the lightbox gallery on click. */
export function HeroShot({
  session,
  receipt,
  viewport,
  compact,
}: {
  session: string;
  receipt: OvernightReceipt;
  viewport?: string;
  compact?: boolean;
}) {
  const allShots: ReceiptShot[] = receipt.viewport_shots?.length
    ? receipt.viewport_shots
    : receipt.hero
      ? [receipt.hero]
      : [];
  const chosen =
    (viewport && viewport !== "hero" ? allShots.find((s) => s.viewport === viewport) : undefined) ??
    receipt.hero ??
    allShots[0];
  if (!chosen) return null;

  const gallery: ViewerImage[] = allShots.map((s) => ({
    name: `${s.viewport} (${s.width}×${s.height})`,
    url: urlOf(session, s.attachment),
  }));
  const idx = Math.max(
    0,
    allShots.findIndex((s) => s.attachment === chosen.attachment),
  );
  const src = urlOf(session, chosen.attachment);
  const audit = receipt.audit;

  return (
    <div className="flex flex-col gap-1.5">
      <button
        type="button"
        onClick={() => viewImage(gallery, idx)}
        className="group relative block w-full cursor-pointer overflow-hidden rounded-row border border-divider bg-surface-under text-start focus-visible:focus-ring"
      >
        <img
          src={src}
          alt={`${chosen.viewport} screenshot`}
          loading="lazy"
          className={cx("w-full object-contain object-center transition-transform group-hover:scale-101", compact ? "h-44" : "h-52")}
        />
        <span className="absolute right-2 bottom-2 rounded-capsule bg-popover px-2 py-0.5 text-2xs font-medium text-foreground shadow-raised tabular-nums">
          {chosen.viewport} · {chosen.width}×{chosen.height}
        </span>
      </button>
      {audit && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{RECEIPT_WORDS.auditCounts(audit.broken, audit.weak, audit.viewports.length)}</span>
          {!audit.fresh && <Badge variant="destructive">Stale</Badge>}
          {audit.timings?.total_ms !== undefined && <span>· {audit.timings.total_ms} ms</span>}
        </div>
      )}
    </div>
  );
}

/** Explicit blockers (why not ready) and warnings from the sealed receipt. */
export function BlockersList({ receipt }: { receipt: OvernightReceipt }) {
  if (receipt.blockers.length === 0 && receipt.warnings.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {receipt.blockers.length > 0 && (
        <div className="flex flex-col gap-1.5 rounded-row border border-destructive-border bg-destructive-wash p-3">
          <p className="text-xs font-medium text-destructive">{RECEIPT_WORDS.blockers}</p>
          <ul className="flex flex-col gap-1 text-xs text-foreground">
            {receipt.blockers.map((item, i) => (
              <li key={i} className="flex items-start gap-2">
                <XCircleFilled className="mt-0.5 size-icon-xs shrink-0 text-destructive" />
                <span className="min-w-0 wrap-anywhere">{item}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {receipt.warnings.length > 0 && (
        <div className="flex flex-col gap-1 rounded-row bg-warning-wash px-3 py-2">
          <p className="text-xs font-medium text-warning">{RECEIPT_WORDS.warnings}</p>
          <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            {receipt.warnings.map((item, i) => (
              <li key={i} className="wrap-anywhere">
                · {item}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Concrete "Try first" steps for waking up to the run. */
export function TryFirstList({ receipt }: { receipt: OvernightReceipt }) {
  if (receipt.try_first.length === 0) return null;
  return (
    <div className="flex flex-col gap-1.5 rounded-row bg-fill-subtle p-3">
      <p className="text-xs font-medium text-foreground">{RECEIPT_WORDS.tryFirst}</p>
      <ol className="flex flex-col gap-1 text-xs text-muted-foreground">
        {receipt.try_first.map((step, i) => (
          <li key={i} className="flex items-start gap-2 wrap-anywhere">
            <span className="font-mono text-2xs text-faint-foreground tabular-nums">{i + 1}.</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** "The one thing that must not break" invariant check outcome. */
export function InvariantRow({ receipt }: { receipt: OvernightReceipt }) {
  const inv = receipt.invariant;
  const badgeVariant =
    inv.status === "passed"
      ? "success"
      : inv.status === "missing"
        ? "secondary"
        : "destructive";

  return (
    <div className="flex flex-col gap-1.5 rounded-row border border-divider bg-fill-faint p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <ShieldExclamation className="size-icon-sm text-muted-foreground" />
          {RECEIPT_WORDS.mustNotBreak}
        </span>
        <Badge variant={badgeVariant}>{INVARIANT_LABEL[inv.status]}</Badge>
      </div>
      {inv.statement && <p className="text-xs text-timeline-title wrap-anywhere">{inv.statement}</p>}
      {inv.status === "passed" && (
        <p className="flex items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
          <Check className="size-icon-xs text-success" />
          Broken case caught (exit {inv.negative_exit ?? 1}) · live passed (exit {inv.positive_exit ?? 0})
          {inv.duration_ms !== undefined ? ` · ${inv.duration_ms} ms` : ""}
        </p>
      )}
      {inv.reason && inv.status !== "passed" && <p className="text-2xs text-destructive wrap-anywhere">{inv.reason}</p>}
    </div>
  );
}

/** Real cross-model review tally computed from review records. */
export function ReviewTally({ receipt }: { receipt: OvernightReceipt }) {
  const rev = receipt.review;
  const models = [...new Set(rev.reviewers.map((r) => r.model || r.agent).filter(Boolean))];
  return (
    <div className="flex flex-col gap-1.5 rounded-row border border-divider bg-fill-faint p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <Compare className="size-icon-sm text-muted-foreground" />
          {RECEIPT_WORDS.review}
        </span>
        <span className="text-xs text-muted-foreground tabular-nums">{reviewTallyText(rev)}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant="secondary">{RECEIPT_WORDS.flagged(rev.flagged)}</Badge>
        <Badge variant={rev.fixed > 0 ? "success" : "secondary"}>{RECEIPT_WORDS.fixed(rev.fixed)}</Badge>
        <Badge variant={rev.deferred > 0 ? "warning" : "secondary"}>{RECEIPT_WORDS.deferred(rev.deferred)}</Badge>
        {rev.rejected > 0 && <Badge variant="outline">{RECEIPT_WORDS.rejected(rev.rejected)}</Badge>}
        {rev.stale && <Badge variant="destructive">Stale</Badge>}
      </div>
      {models.length > 0 && <p className="text-2xs text-muted-foreground">Reviewed by {models.join(", ")}</p>}
    </div>
  );
}
