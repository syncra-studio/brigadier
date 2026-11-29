import { countdown, tightest } from "../../accounts/usage";
import type { Limit } from "../../accounts/api";
import { UsageBar } from "../usage-bar";

import type { Quota } from "../../../../shared/session/model";
export type { Quota } from "../../../../shared/session/model";

/**
 * What an account has left, in one short piece of the picker's strip [D337, D2039]: its name, a bar of its tightest
 * limit and % left, the window and reset on hover; a dash while every window is unknown or past its reset [D379].
 */
export function QuotaLeft({ account: { name, limits } }: { account: Quota }) {
  const now = Date.now();
  const over = (limit: Quota["limits"][number]) => limit.resets !== null && limit.resets <= now;
  const top = tightest(limits.filter((limit): limit is Limit => limit.used !== null && !over(limit)));
  if (!top) return <span className="shrink-0 text-xs text-placeholder" title={limits.find(over)?.name ?? "No recent reading"}>{name} · –</span>;
  const left = 100 - top.used;
  const resets = top.resets === null ? null : countdown(top.resets, now);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums" title={`${name} · ${top.name}: ${left}% left${resets ? `, resets in ${resets}` : ""}`}>
      <span className="max-w-24 truncate text-muted-foreground">{name}</span>
      <UsageBar value={left} fill={left < 20 ? "bg-warning" : "bg-foreground"} label={`${name} ${top.name} left`} className="w-8" />
      <span>{left}%</span>
    </span>
  );
}
