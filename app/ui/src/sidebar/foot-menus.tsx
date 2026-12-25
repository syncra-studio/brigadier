import { type ReactNode, useEffect, useRef, useState } from "react";

import { setAtLimit, useAccounts, useNow } from "../accounts/api";
import { activeLimits, resetsWords } from "../accounts/usage";
import { ConfirmDialog, LONG_CONFIRM } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useRows } from "../daemon";
import { ChevronRight } from "../icons";
import { errorText, readAgents, useAgents } from "../onboarding/api";
import { useSettings } from "../settings/api";
import { openSettings } from "../settings/shell";
import { type Account, accountId, accountName, atLimit, type AtLimit, cantRun, DEFAULT, fullUntil, isBurned, type Limit, limitsOf, nowOn, SWITCH_ASKS, visibleAccounts } from "../../../shared/accounts";
import { keptAwakeTip, type Settings } from "../../../shared/settings";
import { ink, lower, MinimalSubmenus, tightestOf } from "./status-menu";

/*
 * The sidebar foot's combined Keep awake and Usage trigger (a ringed bulb) and its minimal submenu menu. The parts
 * shared with the updates' menus (updates.tsx) are exported here too.
 */

/** The menu's card: the model picker's usage menu's own (popover glass, 6px in). */
export const MENU = "flex max-h-available w-72 flex-col overflow-y-auto p-1.5";

export const Line = () => <span aria-hidden className="my-1 h-px shrink-0 bg-border" />;

/** The menu's last row: on to this part in Settings, as the model picker's All accounts row. */
export function SettingsLink({ label, route, close }: { label: string; route: Parameters<typeof openSettings>[0]; close: () => void }) {
  return (
    <button
      type="button"
      onClick={() => (close(), openSettings(route))}
      className="mt-0.5 flex h-nav-row shrink-0 cursor-pointer items-center justify-between gap-2 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
    >
      <span className="truncate">{label}</span>
      <ChevronRight aria-hidden className="size-icon-sm shrink-0" />
    </button>
  );
}

export type UsageAccount = {
  key: string;
  agent: string;
  id: string;
  label: string;
  mark: string | null;
  name: string;
  many: boolean;
  inUse: boolean;
  picked: boolean;
  disabled: boolean;
  nowName: string;
  /** New chats start on `nowName` meanwhile, and till when. */
  away: string;
  limits: Limit[];
  limited: number | null;
  /** Its plan ended or its credits ran out: said in place of its usage. */
  cant?: string | null;
  top: number;
};

export type AgentGroup = {
  agent: string;
  label: string;
  mark: string | null;
  rows: UsageAccount[];
  picked: UsageAccount;
  inUse: UsageAccount;
  used: number | null;
};

export type UsageState = { rows: UsageAccount[]; agents: AgentGroup[]; top: UsageAccount | null; loading: boolean; error: string | undefined; now: number };
export type AwakeState = { settings: Settings | undefined; error: string | undefined; mode: Settings["awake"] | undefined; night: boolean; on: boolean; words: string };
export type FallbackState = { mode: AtLimit; error: string | null; asking: () => boolean; choose: (to: AtLimit) => void; dialog: ReactNode };

function useUsage(): UsageState {
  const { agents: accounts, error } = useAccounts();
  const { list } = useAgents();
  const now = useNow();
  const rows = (accounts ?? []).flatMap((agent): UsageAccount[] => {
    const card = list?.find((each) => each.name === agent.name);
    if (!agent.installed || card?.enabled === false) return [];
    if (!agent.accounts) {
      const limits = activeLimits(agent.usage, now);
      if (!limits.length) return [];
      const most = Math.max(-1, ...limits.map((each) => each.used));
      const limited = limits.find((each) => each.used >= 100)?.resets ?? null;
      return [{ key: `${agent.name}:`, agent: agent.name, id: "", label: agent.label, mark: card?.mark ?? null, name: agent.label, many: false, inUse: true, picked: true, disabled: false, nowName: "", away: "", limits, limited, top: limited !== null ? 101 : most }];
    }
    const signedIn = visibleAccounts(agent).filter((each) => each.check.signed_in === true);
    const on = nowOn(agent);
    const onId = on !== undefined ? accountId(agent, on) : undefined;
    const pickedId = agent.accounts.use !== null ? accountId(agent, agent.accounts.use) : null;
    const onNow = signedIn.find((each) => each.id === onId);
    return signedIn.map((account: Account): UsageAccount => {
      const cant = cantRun(account, now);
      const limits = cant ? [] : activeLimits(limitsOf(account), now);
      const most = Math.max(-1, ...limits.map((each) => each.used));
      const limited = account.limited_until !== null && account.limited_until > now ? account.limited_until : (limits.find((each) => each.used >= 100)?.resets ?? null);
      const till = fullUntil(account, now);
      return {
        key: `${agent.name}:${account.id}`,
        agent: agent.name,
        id: account.id,
        label: agent.label,
        mark: card?.mark ?? null,
        name: accountName(account),
        many: signedIn.length > 1,
        inUse: account.id === onId,
        picked: account.id === pickedId,
        disabled: account.check.kept_apart === false || Boolean(account.check.profile_unavailable),
        nowName: onNow ? accountName(onNow) : "",
        away: onNow ? DEFAULT.away(!cant && isBurned(account, now), till === null ? null : resetsWords(till, now), accountName(onNow)) : "",
        limits,
        limited,
        cant,
        top: limited !== null ? 101 : most,
      };
    });
  });
  const agents: AgentGroup[] = [...new Set(rows.map((row) => row.agent))].map((agent) => {
    const own = rows.filter((row) => row.agent === agent);
    const picked = own.find((row) => row.picked) ?? own[0]!;
    const inUse = own.find((row) => row.inUse) ?? picked;
    const used = inUse.top < 0 ? null : Math.min(100, inUse.top);
    return { agent, label: own[0]!.label, mark: own[0]!.mark, rows: own, picked, inUse, used };
  });
  // The accounts in use only: one at its limit that nothing runs on never colours the ring.
  const top = agents.reduce<UsageAccount | null>((most, { inUse }) => (most && most.top >= inUse.top ? most : inUse), null);
  return { rows, agents, top: top && top.top >= 0 ? top : null, loading: !accounts, error, now };
}

const agentsCount = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** Whether the computer is held awake now and by what, as the daemon decides it (awake.rs): a night holds it whatever the setting. */
function useAwake(): AwakeState {
  const { value: settings, error } = useSettings();
  const rows = useRows();
  const mode = settings?.awake;
  const working = rows?.filter((row) => row.works).length ?? 0;
  const night = rows?.some((row) => row.overnight?.state === "night") ?? false;
  const on = keptAwakeTip(mode ?? "off", working, night, window.brigadier?.platform) !== null;
  const base = night
    ? "Awake for an overnight run"
    : mode === "always"
      ? "Awake until you turn it off"
      : mode === "work"
        ? working > 0
          ? `Awake while ${agentsCount(working)} ${working === 1 ? "works" : "work"}`
          : "Awake when an agent works · none now"
        : mode === "off"
          ? "Keep awake is off"
          : "Keep awake";
  const lid = settings?.awake_lid && (night || mode !== "off") ? ", lid closed too" : "";
  return { settings, error, mode, night, on, words: base + lid };
}

function useFallback(): FallbackState {
  const { switchAgents, switchAccounts, agents } = useAccounts();
  const { list } = useAgents();
  const [asking, setAsking] = useState(false);
  const askingRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setOpenAsk = (next: boolean) => {
    askingRef.current = next;
    setAsking(next);
  };
  const set = (to: AtLimit) => {
    setError(null);
    return setAtLimit(to).catch((cause: unknown) => setError(errorText(cause)));
  };
  const targets = (list ?? [])
    .filter((each) => each.path && each.enabled !== false && (each.signed_in === true || visibleAccounts(agents?.find((item) => item.name === each.name)).some((row) => row.check.signed_in === true && row.check.kept_apart !== false)))
    .map((each) => each.label);
  return {
    mode: atLimit(switchAgents, switchAccounts),
    error,
    asking: () => asking || askingRef.current,
    choose: (to: AtLimit) => (to === "switch" ? setOpenAsk(true) : void set(to)),
    dialog: (
      <ConfirmDialog
        open={asking}
        onOpenChange={setOpenAsk}
        busy={busy}
        title={asking ? SWITCH_ASKS.agentsTitle : null}
        description={SWITCH_ASKS.agents(targets)}
        frame={LONG_CONFIRM}
        confirm="Turn on"
        onConfirm={() => {
          setBusy(true);
          void set("switch").finally(() => (setBusy(false), setOpenAsk(false)));
        }}
      />
    ),
  };
}

/** Combined Keep awake and Usage trigger: ringed bulb with minimal submenu menu. */
export function StatusButton() {
  const [open, setOpen] = useState(false);
  const usage = useUsage();
  const awake = useAwake();
  const fallback = useFallback();
  useEffect(() => {
    if (open) void readAgents();
  }, [open]);
  const used = usage.top ? Math.min(100, usage.top.top) : null;
  const lines = [awake.words, usageLine(usage.top, usage.now)];

  return (
    <>
      <DropdownMenu modal={false} open={open} onOpenChange={(next) => !fallback.asking() && setOpen(next)}>
        <Tooltip disabled={open}>
          <TooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <button type="button" aria-label={lines.join(". ")} data-status="" data-lit={awake.on || undefined} className="sidebar-foot-button">
                    <RingedBulb on={awake.on} used={used} />
                  </button>
                }
              />
            }
          />
          <TooltipContent side="top" align="start">
            <span className="flex flex-col items-start text-start tabular-nums">
              <span>{lines[0]}</span>
              <span>{lines[1]}</span>
            </span>
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="top" align="start" collisionAvoidance={{ side: "none" }} aria-label="Usage and keep awake" className="w-64">
          <MinimalSubmenus usage={usage} awake={awake} fallback={fallback} close={() => setOpen(false)} />
        </DropdownMenuContent>
      </DropdownMenu>
      {fallback.dialog}
    </>
  );
}

/** The limit nearest its end and when it resets: "Agent Work · 5-hour limit 34% · resets in 2h 10m". */
function usageLine(top: UsageAccount | null, now: number) {
  if (!top) return "No usage reported yet";
  const who = top.many ? `${top.label} ${top.name}` : top.label;
  if (top.cant) return `${who} · ${top.cant}`;
  const limit = tightestOf(top);
  const at = top.limited ?? limit?.resets ?? null;
  const when = at === null ? "" : ` · ${lower(resetsWords(at, now))}`;
  return top.limited !== null ? `${who} is at its ${limit ? `${limit.name} ` : ""}limit${when}` : `${who} · ${limit!.name} limit ${limit!.used}%${when}`;
}

const GLASS = "M12 3c3.585 0 6.5 2.923 6.5 6.538A6.542 6.542 0 0 1 15.575 15h-7.15A6.542 6.542 0 0 1 5.5 9.538C5.5 5.923 8.415 3 12 3Z";
const BULB =
  "M12 3c3.585 0 6.5 2.923 6.5 6.538A6.542 6.542 0 0 1 15.575 15h-7.15A6.542 6.542 0 0 1 5.5 9.538C5.5 5.923 8.415 3 12 3Zm2.865 14v1h-5.73v-1h5.73Zm-1.133 3a2 2 0 0 1-3.464 0h3.464Zm-5.606 0a4.002 4.002 0 0 0 7.748 0 1 1 0 0 0 .991-1v-2.46A8.54 8.54 0 0 0 20.5 9.539C20.5 4.828 16.7 1 12 1S3.5 4.828 3.5 9.538a8.54 8.54 0 0 0 3.635 7.003V19a1 1 0 0 0 .991 1Z";

const Bulb = ({ on, size, x = 0, y = 0 }: { on: boolean; size: number; x?: number; y?: number }) => (
  <g transform={`translate(${x} ${y}) scale(${size / 24})`} fill="currentColor">
    {on && <path d={GLASS} />}
    <path d={BULB} />
  </g>
);

function Arc({ at, r, used }: { at: number; r: number; used: number | null }) {
  const round = 2 * Math.PI * r;
  const filled = (Math.max(0, Math.min(100, used ?? 0)) / 100) * round;
  return (
    <>
      <circle cx={at} cy={at} r={r} fill="none" strokeWidth="2" className="usage-ring-track" />
      {used ? <circle cx={at} cy={at} r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${filled.toFixed(2)} ${round.toFixed(2)}`} transform={`rotate(-90 ${at} ${at})`} className={cx("sidebar-status-arc", ink(used))} /> : null}
    </>
  );
}

const RingedBulb = ({ on, used }: { on: boolean; used: number | null }) => (
  <svg aria-hidden viewBox="0 0 26 26" className="sidebar-status-icon">
    <Arc at={13} r={11.5} used={used} />
    <Bulb on={on} size={14} x={6} y={6} />
  </svg>
);
