import type { ReactElement } from "react";

import { countdown, tightest } from "../../accounts/usage";
import type { Limit } from "../../accounts/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { cx } from "../cx";
import { UsageBar } from "../usage-bar";

import type { Quota } from "../../../../shared/session/model";
export type { Quota } from "../../../../shared/session/model";

/**
 * What an account has left, in one short piece of the picker's strip [D337, D2039]: its name, a bar of its tightest
 * limit and % left, the window and reset in its tip (on hover, or Tab to it); a dash while every window is unknown or
 * past its reset [D379].
 */
const PIECE = "flex h-6 shrink-0 items-center rounded-control text-xs outline-none focus-visible:focus-ring";

/** Its words in a tip, and to a screen reader; a stop for Tab, so the keyboard reaches them too. */
const Tip = ({ words, children }: { words: string; children: ReactElement }) => (
  <Tooltip>
    <TooltipTrigger render={children} tabIndex={0} aria-label={words} />
    <TooltipContent side="top">{words}</TooltipContent>
  </Tooltip>
);

export function QuotaLeft({ account: { name, limits } }: { account: Quota }) {
  const now = Date.now();
  const over = (limit: Quota["limits"][number]) => limit.resets !== null && limit.resets <= now;
  const top = tightest(limits.filter((limit): limit is Limit => limit.used !== null && !over(limit)));
  if (!top) return <Tip words={`${name}: ${limits.find(over)?.name ?? "No recent reading"}`}><span className={cx(PIECE, "text-placeholder")}>{name} · –</span></Tip>;
  const left = 100 - top.used;
  const resets = top.resets === null ? null : countdown(top.resets, now);
  return (
    <Tip words={`${name} · ${top.name}: ${left}% left${resets ? `, resets in ${resets}` : ""}`}>
      <span className={cx(PIECE, "gap-1.5 tabular-nums")}>
        <span className="max-w-24 truncate text-muted-foreground">{name}</span>
        <UsageBar value={left} fill={left < 20 ? "bg-warning" : "bg-foreground"} label={`${name} ${top.name} left`} className="w-8" />
        <span>{left}%</span>
      </span>
    </Tip>
  );
}
