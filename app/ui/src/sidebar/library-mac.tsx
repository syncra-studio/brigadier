import { type ReactNode, useEffect } from "react";

import { readAccounts, useAccounts, useNow } from "../accounts/api";
import { primaryLimit, resetsWords, tone } from "../accounts/usage";
import { Button } from "../components/button";
import { ProviderMark } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { useSidebar } from "../components/sidebar";
import { Select } from "../components/select";
import { Switch } from "../components/switch";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { UsageBar } from "../components/usage-bar";
import { Plus } from "../icons";
import { readAgents, useAgents } from "../onboarding/api";
import { useLid as useDaemonLid } from "../daemon-hooks";
import { lidHint, lidShown, seenSlept, setLid, setSetting, type Settings, useLid, useSettings } from "../settings/api";
import { GENERAL_ROWS, useSave } from "../settings/general";
import { SettingsSection } from "../settings/parts";
import { type Account, accountName, limitsOf, visibleAccounts } from "../../../shared/accounts";
import { KEEP_AWAKE, sleptLine } from "../../../shared/settings";
import { useLibrary } from "./library";
import { UpdatesRow } from "./updates";

/*
 * This Mac, the Library's first pane: how much of each account is used, whether the computer stays awake, and what has an
 * update. It shows where things stand; every choice beyond the picker is in Settings, which each block leads to.
 */
export function MacPane({ onSettings }: { onSettings: (route: string) => void }) {
  const { value: settings, error } = useSettings();
  const save = useSave();
  return (
    <div className="app-no-drag scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 py-2.5">
      <Block title="Usage" onMore={() => onSettings("providers")}>
        <UsageRows onAdd={() => onSettings("providers")} />
      </Block>
      <Block title="Keep awake" onMore={() => onSettings("general")}>
        <SettingsRow label="This computer" error={save.error ?? error}>
          {settings && <Select label={GENERAL_ROWS.keepAwake.label} value={settings.awake} options={KEEP_AWAKE} onChange={(value) => save.run(() => setSetting("awake", value))} />}
        </SettingsRow>
        {settings && <LidRows settings={settings} />}
      </Block>
      <Block title="Updates" onMore={() => onSettings("general")}>
        <UpdatesRow />
      </Block>
    </div>
  );
}

/** With the lid closed too, and a night it slept on low battery, as Settings › General shows them. */
function LidRows({ settings }: { settings: Settings }) {
  const save = useSave();
  const lid = useLid();
  const slept = useDaemonLid()?.slept;
  // Seen once the pane is left or its window closes, as Settings marks it; never while it's kept hidden.
  const { library } = useSidebar();
  const shown = useLibrary().pane === "mac" && library;
  useEffect(() => {
    if (!slept || !shown) return;
    const seen = () => seenSlept(slept.at);
    addEventListener("pagehide", seen);
    return () => {
      removeEventListener("pagehide", seen);
      seen();
    };
  }, [slept?.at, shown]);
  return (
    <>
      {lidShown(lid.state) && (
        <SettingsRow label={GENERAL_ROWS.lidClosed.label} description={lidHint(settings, lid)} error={save.error}>
          <Switch aria-label={GENERAL_ROWS.lidClosed.label} checked={settings.awake_lid} disabled={lid.settingUp} onCheckedChange={(on) => save.run(() => setLid(on))} />
        </SettingsRow>
      )}
      {slept && <SettingsRow label={sleptLine(slept)} />}
    </>
  );
}

function Block({ title, onMore, children }: { title: string; onMore: () => void; children: ReactNode }) {
  return (
    <SettingsSection
      title={title}
      actions={
        <Button variant="link-blue" size="inline" aria-label={`${title} settings`} onClick={onMore}>
          Settings
        </Button>
      }
    >
      <SettingsCard>{children}</SettingsCard>
    </SettingsSection>
  );
}

/** Every account signed in, then the way to add one. */
function UsageRows({ onAdd }: { onAdd: () => void }) {
  const { agents: accounts, error } = useAccounts();
  const { list } = useAgents();
  const now = useNow();
  const rows = (accounts ?? []).flatMap((agent) => {
    const card = list?.find((each) => each.name === agent.name);
    if (!agent.installed || card?.enabled === false) return [];
    const signedIn = visibleAccounts(agent).filter((each) => each.check.signed_in === true);
    return signedIn.map((account) => ({ key: `${agent.name}:${account.id}`, label: agent.label, mark: card?.mark ?? null, account, named: signedIn.length > 1 }));
  });
  return (
    <>
      {!accounts &&
        (error ? (
          <SettingsRow label="Usage" error={error}>
            <Button size="sm" variant="outline" onClick={() => void Promise.all([readAccounts(), readAgents()])}>
              Try again
            </Button>
          </SettingsRow>
        ) : (
          <SettingsRow label="Loading…" />
        ))}
      {rows.map(({ key, ...row }) => (
        <UsageRow key={key} {...row} now={now} />
      ))}
      <button
        type="button"
        className="flex cursor-pointer items-center gap-2 px-4 py-2.5 text-start text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
        onClick={onAdd}
      >
        <Plus aria-hidden className="size-icon-md shrink-0" />
        Add an account
      </button>
    </>
  );
}

/** One account: its agent, its name where the agent has several, its tightest limit's bar and when that resets. */
function UsageRow({ label, mark, account, named, now }: { label: string; mark: string | null; account: Account; named: boolean; now: number }) {
  const limit = primaryLimit(limitsOf(account), now);
  const until = limit ? limit.resets : account.limited_until !== null && account.limited_until > now ? account.limited_until : null;
  const words = [limit?.name ?? (until ? "At its limit" : "No usage limit to show"), until && resetsWords(until, now)].filter(Boolean).join(" · ");
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3">
      <span className="flex items-center gap-2 text-label">
        <ProviderMark mark={mark} className="size-icon-md shrink-0" />
        <span className="shrink-0 font-medium">{label}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-quiet-foreground">{named && accountName(account)}</span>
        {limit && <span className={cx("shrink-0 text-xs font-medium tabular-nums", tone(limit.used).text)}>{limit.used}%</span>}
      </span>
      {limit && <UsageBar value={limit.used} fill={tone(limit.used).fill} label={`${label}, ${limit.name}`} />}
      <span className="truncate text-xs text-quiet-foreground">{words}</span>
    </div>
  );
}
