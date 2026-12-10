import { UsageBar } from "../components/usage-bar";
import { cx } from "../components/cx";
import {
  type Limit,
  activeLimits,
  countdown,
  primaryLimit,
  resetsCompact,
  resetsWords,
  shortAgo,
  tightest,
  tightestScoped,
} from "../../../shared/accounts";

export { activeLimits, countdown, primaryLimit, resetsCompact, resetsWords, shortAgo, tightest, tightestScoped };

/** Usage's text and bar colours, the old app's: normal below 80% used, warning from 80%, danger from 90%; the model picker's too. */
export function tone(used: number) {
  if (used >= 90) return { text: "text-destructive", fill: "bg-destructive" };
  if (used >= 80) return { text: "text-warning", fill: "bg-warning" };
  return { text: "text-foreground", fill: "bg-placeholder" };
}

/** A closed account row's figure: its primary limit's name, a short bar and the share used. */
export function TightestUsage({ limit }: { limit: Limit }) {
  const { text, fill } = tone(limit.used);
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs tabular-nums" title={`${limit.name}: ${limit.used}% used`}>
      <span className="truncate text-muted-foreground">{limit.name}</span>
      <UsageBar value={limit.used} fill={fill} label={limit.name} className="w-10" />
      <span className={cx("font-medium", text)}>{limit.used}%</span>
    </span>
  );
}

/** An open account row's limit: its name, a bar, the share used, when it resets, and a quiet age hint if stale (never hiding reset time). */
export function LimitLine({ limit, now }: { limit: { name: string; used: number | null; resets: number | null; at?: number }; now: number }) {
  if (limit.used === null) {
    return (
      <span className="flex items-center gap-3 text-xs tabular-nums">
        <span className="w-33 shrink-0 truncate text-foreground">{limit.name}</span>
        <UsageBar value={0} fill="bg-placeholder" label={limit.name} className="max-w-85 min-w-16 flex-1 shrink opacity-disabled" />
        <span className="w-18 shrink-0 text-right text-muted-foreground">Reset</span>
        <span className="w-40 shrink-0 truncate text-muted-foreground">Pending refresh</span>
      </span>
    );
  }
  const { text, fill } = tone(limit.used);
  const age = shortAgo(limit as Limit, now);
  const reset = limit.resets !== null ? resetsWords(limit.resets, now) : null;
  const meta = [reset, age].filter(Boolean).join(" · ");
  return (
    <span className="flex items-center gap-3 text-xs tabular-nums">
      <span className="w-33 shrink-0 truncate text-foreground">{limit.name}</span>
      <UsageBar value={limit.used} fill={fill} label={limit.name} className="max-w-85 min-w-16 flex-1 shrink" />
      <span className={cx("w-18 shrink-0 text-right font-medium", text)}>{limit.used}% used</span>
      <span className="w-40 shrink-0 truncate text-muted-foreground" title={meta || undefined}>
        {meta}
      </span>
    </span>
  );
}

/** The sidebar's Usage row's figure, the old app's Share: a short bar and the share used. */
export function Share({ limit }: { limit: Limit }) {
  const { text, fill } = tone(limit.used);
  return (
    <span className="flex shrink-0 items-center gap-2 tabular-nums">
      <UsageBar value={limit.used} fill={fill} label={limit.name} className="w-12" />
      <span className={cx("w-9 shrink-0 text-end text-xs font-medium", text)}>{limit.used}%</span>
    </span>
  );
}

/** The overview row's figure: the in-use account's primary limit over its bar, plus reset time and secondary window summary. */
export function UsageMeter({
  limit,
  limits = [],
  account,
  now,
  dim = false,
}: {
  limit: Limit;
  limits?: readonly Limit[];
  account?: string | null;
  now: number;
  dim?: boolean;
}) {
  const { text, fill } = tone(limit.used);
  const reset = limit.resets !== null ? resetsWords(limit.resets, now) : null;
  const other = limits.find((each) => each.name !== limit.name && !each.scoped) ?? limits.find((each) => each.name !== limit.name);
  const label = [limit.name, account].filter(Boolean).join(" · ");
  const tip = [`${limit.name}: ${limit.used}% used`, reset, other && `${other.name}: ${other.used}%`].filter(Boolean).join(" · ");
  return (
    <div className={cx("flex w-52 min-w-0 flex-col gap-1", dim && "opacity-disabled")} title={tip}>
      <span className="flex items-baseline justify-between gap-2 text-xs whitespace-nowrap tabular-nums">
        <span className="truncate text-muted-foreground">{label}</span>
        <span className={cx("shrink-0 font-medium", text)}>{limit.used}% used</span>
      </span>
      <UsageBar value={limit.used} fill={fill} label={limit.name} />
      {(reset || other) && (
        <span className="flex items-baseline justify-between gap-2 text-2xs whitespace-nowrap text-quiet-foreground tabular-nums">
          <span className="truncate">{reset ?? ""}</span>
          {other && <span className="shrink-0">{shortWindow(other)}</span>}
        </span>
      )}
    </div>
  );
}

/** Short label for secondary windows ("Weekly 24%", "Opus 92%", "Flash 12%"). */
export function shortWindow(limit: Limit): string {
  const tail = limit.name.includes(" · ") ? limit.name.split(" · ").at(-1)! : limit.name;
  return `${tail} ${limit.used}%`;
}
