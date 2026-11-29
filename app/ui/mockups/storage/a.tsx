// Mockup A, "At a glance": one big number and bar, the kinds as a legend with sizes, and Free up space as two ticks.
import { useState } from "react";

import { Button } from "../../src/components/button";
import { Checkbox } from "../../src/components/checkbox";
import { cx } from "../../src/components/cx";
import { SettingsCard } from "../../src/components/settings-card";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { GROUPS, type Group, KINDS, gb } from "../../src/settings/storage-data";
import { Recount, Size, Stays, TotalBar } from "../../src/settings/storage-parts";
import { show, storage } from "./fake";

function A() {
  const [picked, setPicked] = useState<readonly Group[]>(["build", "left"]);
  const going = picked.reduce((sum, group) => sum + storage.freeable(group), 0);
  return (
    <SettingsPage title="Storage" actions={<Recount storage={storage} online />}>
      <SettingsCard padded>
        <div className="flex items-end justify-between gap-4">
          <span className="flex flex-col gap-0.5">
            <span className="text-xs text-quiet-foreground">Brigadier uses</span>
            <span className="text-page-title font-medium tabular-nums">{gb(storage.total)}</span>
          </span>
          <span className="text-label text-quiet-foreground">{gb(storage.disk ?? 0)} free on this computer</span>
        </div>
        <TotalBar storage={storage} />
        <ul className="grid grid-cols-2 gap-x-8 gap-y-2.5">
          {KINDS.map(({ kind, label, fill }) => (
            <li key={kind} className="flex items-center gap-2">
              <span aria-hidden className={cx("size-2 shrink-0 rounded-capsule", fill)} />
              <span className="flex-1 text-label text-quiet-foreground">{label}</span>
              <Size value={storage.kindSize(kind)} />
            </li>
          ))}
        </ul>
      </SettingsCard>
      <SettingsSection title="Free up space" description={`${gb(storage.freeable())} can go without losing any work.`}>
        <SettingsCard>
          {GROUPS.map(({ group, label, line }) => (
            <label key={group} className="flex cursor-pointer items-center gap-3 px-4 py-3">
              <Checkbox checked={picked.includes(group)} onCheckedChange={(on) => setPicked(on ? [...picked, group] : picked.filter((each) => each !== group))} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-label font-medium">{label}</span>
                <span className="text-xs text-quiet-foreground">{line}</span>
              </span>
              <Size value={storage.freeable(group)} />
            </label>
          ))}
          <div className="flex items-center gap-6 px-4 py-3">
            <span className="min-w-0 flex-1">
              <Stays />
            </span>
            <Button size="sm" disabled={going === 0}>
              {going === 0 ? "Free up space" : `Free up ${gb(going)}`}
            </Button>
          </div>
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

show(<A />);
