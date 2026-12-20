import { type ReactNode, useEffect, useState } from "react";

import { readAccounts, useAccounts, useNow } from "../accounts/api";
import { activeLimits, resetsWords, tone } from "../accounts/usage";
import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { itemClasses, MenuRow } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Switch } from "../components/switch";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { UsageBar } from "../components/usage-bar";
import { useDaemon, useRows } from "../daemon";
import { Check, ChevronRight, Plus } from "../icons";
import { readAgents, useAgents } from "../onboarding/api";
import { lidHint, lidShown, seenSlept, setLid, setSetting, useLid, useSettings } from "../settings/api";
import { GENERAL_ROWS, useSave } from "../settings/general";
import { openSettings } from "../settings/shell";
import { type Account, accountName, type Limit, limitsOf, visibleAccounts } from "../../../shared/accounts";
import { KEEP_AWAKE, keptAwakeTip, sleptLine } from "../../../shared/settings";
import { hhmm } from "../../../shared/words";

/*
 * The sidebar foot's Keep awake and Usage: each an icon button like the gear, its numbers in its tip and its menu. The
 * parts their menus share with the updates' (updates.tsx) are here too.
 */

/** A foot icon button that opens a menu: the gear's own part and size; its tip above, never while its menu is open. */
function MenuButton({ tip, open, className, children, ...props }: { tip: string; open: boolean; className?: string; children: ReactNode } & Record<string, unknown>) {
  return (
    <Tooltip disabled={open}>
      <TooltipTrigger render={<PopoverTrigger render={<button type="button" aria-label={tip} className={cx("sidebar-foot-button", className)} {...props} />} />}>{children}</TooltipTrigger>
      <TooltipContent side="top">{tip}</TooltipContent>
    </Tooltip>
  );
}

/** The menu's card: the model picker's usage menu's own (popover glass, 6px in). */
export const MENU = "flex max-h-available w-72 flex-col overflow-y-auto p-1.5";

export const Line = () => <span aria-hidden className="my-1 h-px shrink-0 bg-border" />;

/** The menu's last row: on to this part in Settings, as the model picker's All accounts row. */
export function SettingsLink({ label, route, close }: { label: string; route: Parameters<typeof openSettings>[0]; close: () => void }) {
  return (
    <button
      type="button"
      onClick={() => {
        close();
        openSettings(route);
      }}
      className="mt-0.5 flex h-nav-row shrink-0 cursor-pointer items-center justify-between gap-2 rounded-menu-item px-2 text-xs text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
    >
      <span className="truncate">{label}</span>
      <ChevronRight aria-hidden className="size-icon-sm shrink-0" />
    </button>
  );
}

/** The sidebar's Lightbulb, its glass filled while it keeps the computer awake. */
function Bulb({ on }: { on: boolean }) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      {on && <path d="M12 3c3.585 0 6.5 2.923 6.5 6.538A6.542 6.542 0 0 1 15.575 15h-7.15A6.542 6.542 0 0 1 5.5 9.538C5.5 5.923 8.415 3 12 3Z" />}
      <path d="M12 3c3.585 0 6.5 2.923 6.5 6.538A6.542 6.542 0 0 1 15.575 15h-7.15A6.542 6.542 0 0 1 5.5 9.538C5.5 5.923 8.415 3 12 3Zm2.865 14v1h-5.73v-1h5.73Zm-1.133 3a2 2 0 0 1-3.464 0h3.464Zm-5.606 0a4.002 4.002 0 0 0 7.748 0 1 1 0 0 0 .991-1v-2.46A8.54 8.54 0 0 0 20.5 9.539C20.5 4.828 16.7 1 12 1S3.5 4.828 3.5 9.538a8.54 8.54 0 0 0 3.635 7.003V19a1 1 0 0 0 .991 1Z" />
    </svg>
  );
}

const agents = (count: number) => `${count} ${count === 1 ? "agent" : "agents"}`;

/** Whether the computer is held awake now and by what, as the daemon decides it (awake.rs): a night holds it whatever the setting. */
function useAwake() {
  const { value: settings, error } = useSettings();
  const rows = useRows();
  const mode = settings?.awake;
  const working = rows?.filter((row) => row.works).length ?? 0;
  const night = rows?.some((row) => row.overnight?.state === "night") ?? false;
  return { settings, error, mode, working, night, awake: keptAwakeTip(mode ?? "off", working, night) !== null };
}

export function AwakeButton() {
  const { settings, mode, working, night, awake } = useAwake();
  const [open, setOpen] = useState(false);
  const words = night
    ? "Awake for an overnight run"
    : mode === "always"
      ? "Awake until you turn it off"
      : mode === "work"
        ? working > 0
          ? `Awake while ${agents(working)} ${working === 1 ? "works" : "work"}`
          : "Awake when an agent works · none now"
        : mode === "off"
          ? "Keep awake is off"
          : "Keep awake";
  const lid = settings?.awake_lid && (night || mode !== "off") ? ", lid closed too" : "";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <MenuButton open={open} tip={words + lid} data-lit={awake || undefined}>
        <Bulb on={awake} />
      </MenuButton>
      <PopoverContent side="top" align="start" padded={false} className={MENU}>
        <AwakeMenu close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

function AwakeMenu({ close }: { close: () => void }) {
  const { settings, error, mode, working, night, awake } = useAwake();
  const save = useSave();
  const lidSave = useSave();
  const lid = useLid();
  const slept = useDaemon().lid?.slept;
  // Seen once the menu closes or its window does, as Settings marks it.
  useEffect(() => {
    if (!slept) return;
    const seen = () => seenSlept(slept.at);
    addEventListener("pagehide", seen);
    return () => {
      removeEventListener("pagehide", seen);
      seen();
    };
  }, [slept?.at]);
  if (!settings) return <span className="px-2 py-1.5 text-xs text-muted-foreground">{error ?? "Loading…"}</span>;
  const now = night
    ? "Awake now, for an overnight run"
    : mode === "always"
      ? "Awake now, until you turn this off"
      : mode === "off"
        ? "Sleeps as usual: Keep awake is off"
        : working > 0
          ? `Awake now: ${agents(working)} ${working === 1 ? "is" : "are"} working`
          : "Sleeps as usual: no agent is working";
  return (
    <>
      {/* Now: a lit dot while it holds the computer awake. */}
      <div className={cx("flex items-center gap-2 px-2 py-1.5 text-xs", awake ? "text-foreground" : "text-muted-foreground")}>
        <span aria-hidden className={cx("size-1.5 shrink-0 rounded-capsule", awake ? "bg-success" : "bg-placeholder")} />
        <span className="min-w-0 flex-1">{now}</span>
      </div>
      <Line />
      <div role="radiogroup" aria-label={GENERAL_ROWS.keepAwake.label} className="flex flex-col">
        {KEEP_AWAKE.map((option) => {
          const chosen = settings.awake === option.value;
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={chosen}
              onClick={() => save.run(() => setSetting("awake", option.value))}
              className={cx(itemClasses, "w-full text-start hover:bg-fill focus-visible:focus-ring")}
            >
              <MenuRow title={option.label} hint={chosen ? <Check aria-label="Chosen" className="size-icon-md text-foreground" /> : undefined} />
            </button>
          );
        })}
      </div>
      {save.error && (
        <div role="alert" className="px-2 py-1">
          <ErrorLine error={save.error} />
        </div>
      )}
      {lidShown(lid.state) && (
        <>
          <Line />
          <div className="flex flex-col gap-0.5 px-2 py-1.5">
            <span className="flex items-center gap-2 text-label">
              <span className="min-w-0 flex-1 truncate">{GENERAL_ROWS.lidClosed.label}</span>
              <Switch aria-label={GENERAL_ROWS.lidClosed.label} checked={settings.awake_lid} disabled={lid.settingUp} onCheckedChange={(on) => lidSave.run(() => setLid(on))} />
            </span>
            <span className="text-2xs text-faint-foreground">{lidHint(settings, lid)}</span>
            {lidSave.error && (
              <div role="alert" className="pt-1">
                <ErrorLine error={lidSave.error} />
              </div>
            )}
          </div>
        </>
      )}
      {slept && <span className="px-2 pb-1.5 text-2xs text-warning">{sleptLine(slept)}</span>}
      <Line />
      <SettingsLink label="Keep awake settings" route="general" close={close} />
    </>
  );
}

type UsageAccount = { key: string; label: string; mark: string | null; name: string | null; limits: Limit[]; limited: number | null; top: number };

/** Every account signed in, the tightest first, each with its limits tightest first. */
function useUsage() {
  const { agents: accounts, error } = useAccounts();
  const { list } = useAgents();
  const now = useNow();
  const rows = (accounts ?? []).flatMap((agent) => {
    const card = list?.find((each) => each.name === agent.name);
    if (!agent.installed || card?.enabled === false) return [];
    const signedIn = visibleAccounts(agent).filter((each) => each.check.signed_in === true);
    return signedIn.map((account: Account): UsageAccount => {
      const limits = [...activeLimits(limitsOf(account), now)].sort((a, b) => b.used - a.used);
      const limited = account.limited_until !== null && account.limited_until > now ? account.limited_until : (limits.find((each) => each.used >= 100)?.resets ?? null);
      return { key: `${agent.name}:${account.id}`, label: agent.label, mark: card?.mark ?? null, name: signedIn.length > 1 ? accountName(account) : null, limits, limited, top: limited !== null ? 101 : (limits[0]?.used ?? -1) };
    });
  });
  rows.sort((a, b) => b.top - a.top);
  return { rows, loading: !accounts, error, now };
}

/** The ring filled to the tightest limit, toned as the model picker's (warning from 80, red from 90); empty till one reports. */
export function UsageButton() {
  const [open, setOpen] = useState(false);
  const { rows, now } = useUsage();
  const top = rows[0];
  const reported = top !== undefined && top.top >= 0;
  const limited = top?.limited !== null && top?.limited !== undefined;
  const used = reported ? Math.min(100, top.top) : null;
  const limit = top?.limits[0];
  const when = (at: number | null | undefined) => (at == null ? "" : at - now < 86_400_000 ? ` · resets ${hhmm(at)}` : ` · ${resetsWords(at, now).replace(/^R/, "r")}`);
  const tip = !reported
    ? "Usage · none reported yet"
    : limited
      ? `${top.label} is at its ${limit?.name ?? ""} limit${when(top.limited)}`
      : `${top.label} · ${limit!.name} limit ${used}%${when(limit!.resets)}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <MenuButton open={open} tip={tip} data-usage="" data-lit={(used !== null && used >= 80) || undefined}>
        <UsageRing used={used} />
      </MenuButton>
      <PopoverContent side="top" align="start" padded={false} className={MENU}>
        <UsageMenu close={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** The model picker's ring at the foot's icon size: the track, and the tightest limit's share in its tone (the icon's own ink below 80%). */
function UsageRing({ used }: { used: number | null }) {
  const round = 2 * Math.PI * 6;
  const filled = (Math.max(0, Math.min(100, used ?? 0)) / 100) * round;
  return (
    <svg aria-hidden viewBox="0 0 16 16" className={cx(used !== null && used >= 80 && tone(used).text)}>
      <circle cx="8" cy="8" r="6" fill="none" strokeWidth="2" className="usage-ring-track" />
      {used ? <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${filled.toFixed(2)} ${round.toFixed(2)}`} transform="rotate(-90 8 8)" /> : null}
    </svg>
  );
}

function UsageMenu({ close }: { close: () => void }) {
  const { rows, loading, error, now } = useUsage();
  // Four or more: each shows its tightest limit, the rest a click away, so five never make a wall.
  const folded = rows.length > 3;
  return (
    <>
      {loading &&
        (error ? (
          <div role="alert" className="flex flex-col items-start gap-1.5 px-2 py-1.5">
            <ErrorLine error={error} />
            <Button size="xs" variant="soft" onClick={() => void Promise.all([readAccounts(), readAgents()])}>
              Try again
            </Button>
          </div>
        ) : (
          <span className="px-2 py-1.5 text-xs text-muted-foreground">Loading…</span>
        ))}
      <div className="flex flex-col gap-1">
        {rows.map((row) => (
          <UsageAccountBlock key={row.key} row={row} folded={folded} now={now} />
        ))}
      </div>
      <Line />
      <button type="button" onClick={() => (close(), openSettings("providers"))} className={cx(itemClasses, "w-full text-start hover:bg-fill focus-visible:focus-ring")}>
        <MenuRow icon={<Plus />} title="Add an account" />
      </button>
      <SettingsLink label="Usage settings" route="providers" close={close} />
    </>
  );
}

function UsageAccountBlock({ row, folded, now }: { row: UsageAccount; folded: boolean; now: number }) {
  const [more, setMore] = useState(false);
  const shown = folded && !more ? row.limits.slice(0, 1) : row.limits;
  const hidden = row.limits.length - shown.length;
  return (
    <div className="flex flex-col gap-1.5 px-2 py-1.5">
      <span className="flex items-center gap-2 text-label">
        <ProviderMark mark={row.mark} className="size-icon-sm shrink-0" />
        <span className="shrink-0 font-medium">{row.label}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{row.name}</span>
        {(hidden > 0 || more) && (
          <button type="button" onClick={() => setMore(!more)} className="shrink-0 cursor-pointer rounded-sm px-1 text-2xs text-faint-foreground hover:text-foreground focus-visible:focus-ring">
            {more ? "Less" : `+${hidden} more`}
          </button>
        )}
      </span>
      {shown.map((limit) => (
        <LimitBar key={limit.name} limit={limit} label={row.label} hit={row.limited !== null && (limit.used >= 100 || limit === row.limits[0])} until={row.limited} now={now} />
      ))}
      {row.limits.length === 0 &&
        (row.limited !== null ? (
          <span className="ps-5.5 text-xs text-destructive">At its limit · {resetsWords(row.limited, now)}</span>
        ) : (
          <span className="ps-5.5 text-2xs text-faint-foreground">No usage reported yet. It shows after this account's first chat.</span>
        ))}
    </div>
  );
}

/** One limit: its name and when it resets, the share used (toned as the model picker's), its bar. At its limit, said so. */
function LimitBar({ limit, label, hit, until, now }: { limit: Limit; label: string; hit: boolean; until: number | null; now: number }) {
  const used = hit ? 100 : limit.used;
  const { text, fill } = tone(used);
  const resets = hit && until !== null ? until : limit.resets;
  const when = resets !== null ? resetsWords(resets, now) : null;
  return (
    <div className="flex flex-col gap-1 ps-5.5">
      <span className="flex items-baseline gap-2 text-xs tabular-nums">
        <span className="shrink-0 text-foreground">{limit.name}</span>
        {when ? <span className="min-w-0 flex-1 truncate text-2xs text-faint-foreground">{when}</span> : <span className="flex-1" />}
        <span className={cx("shrink-0 font-medium", text)}>{hit ? "Limit reached" : `${used}%`}</span>
      </span>
      <UsageBar value={used} fill={fill} label={`${label}, ${limit.name}`} className="w-full" />
    </div>
  );
}
