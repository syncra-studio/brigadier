import type { ReactElement } from "react";

import { countdown, tightest, tone } from "../../accounts/usage";
import { type Limit, useNow } from "../../accounts/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip";
import { cx } from "../cx";
import { UsageBar } from "../usage-bar";

import type { Quota } from "../../../../shared/session/model";
import { maskEmails } from "../../../../shared/accounts";
export type { Quota } from "../../../../shared/session/model";

/**
 * What an account has used, in one short piece of the picker's strip [D337, D2039]: its name, a bar of its tightest
 * limit and % used, drawn as Providers draws it (accounts/usage), the window and reset in its tip (on hover, or Tab to it); a dash while every window is unknown or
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

export function QuotaUsed({ account: { name: label, limits } }: { account: Quota }) {
  // Rust names an unnamed account by its email: half hidden [D133].
  const name = maskEmails(label);
  const now = useNow();
  const over = (limit: Quota["limits"][number]) => limit.resets !== null && limit.resets <= now;
  const top = tightest(limits.filter((limit): limit is Limit => limit.used !== null && !over(limit)), now);
  if (!top) return <Tip words={`${name}: ${limits.find(over)?.name ?? "No recent reading"}`}><span className={cx(PIECE, "text-placeholder")}>{name} · –</span></Tip>;
  const { text, fill } = tone(top.used);
  const resets = top.resets === null ? null : countdown(top.resets, now);
  return (
    <Tip words={`${name} · ${top.name}: ${top.used}% used${resets ? `, resets in ${resets}` : ""}`}>
      <span className={cx(PIECE, "gap-1.5 tabular-nums")}>
        <span className="max-w-24 truncate text-muted-foreground">{name}</span>
        <UsageBar value={top.used} fill={fill} label={`${name} ${top.name} used`} className="w-10" />
        <span className={cx("font-medium", text)}>{top.used}%</span>
      </span>
    </Tip>
  );
}
