// Mockup only: A, "Phones first". One button to start; then the phones and three plain switches. The on/off is the
// page's own switch by its title. Pairing is one dialog: scan, check the code, done. Not the app.
import { useState } from "react";

import { Button } from "../src/components/button";
import { cx } from "../src/components/cx";
import { RowText, SettingsCard } from "../src/components/settings-card";
import { SettingsRow } from "../src/components/settings-row";
import { StateDot } from "../src/components/state-dot";
import { Switch } from "../src/components/switch";
import { ChevronRight, Plus } from "../src/icons";
import { SettingsPage, SettingsSection } from "../src/settings/parts";
import { type FakePhone, PairDialog, Phone, PhoneDialog, usePairing, usePhones } from "./connections-parts";

export function VariantA() {
  const { phones, add, remove } = usePhones();
  const pairing = usePairing(add);
  const [on, setOn] = useState(true);
  const [anywhere, setAnywhere] = useState(true);
  const [notify, setNotify] = useState(true);
  const [awake, setAwake] = useState(false);
  const [open, setOpen] = useState<FakePhone | null>(null);
  const none = phones.length === 0;
  return (
    <SettingsPage
      title="Connections"
      description={
        !none && (
          <span className="flex items-center gap-2">
            <StateDot tone={on ? "ready" : "off"} />
            {on ? (anywhere ? "Your phones can reach this Mac from anywhere" : "Your phones can reach this Mac on this Wi-Fi") : "Off · phones can't connect"}
          </span>
        )
      }
      actions={!none && <Switch aria-label="Allow phones to connect" checked={on} onCheckedChange={setOn} />}
    >
      {none ? (
        <SettingsCard padded className="items-center py-10 text-center">
          <span className="flex size-12 items-center justify-center rounded-surface bg-fill-subtle">
            <Phone className="size-icon-lg" />
          </span>
          <div className="flex flex-col gap-1">
            <div className="text-base font-medium">Control this Mac from your phone</div>
            <div className="text-label text-quiet-foreground">Pick up sessions, start new ones and answer your agents from anywhere.</div>
          </div>
          <Button autoFocus onClick={pairing.start}>
            Connect a phone
          </Button>
        </SettingsCard>
      ) : (
        <>
          <SettingsSection title="Phones">
            <SettingsCard className={cx(!on && "opacity-disabled")}>
              {phones.map((phone) => (
                <button key={phone.id} type="button" onClick={() => setOpen(phone)} className="flex cursor-pointer items-center gap-3 px-4 py-3 text-start hover:bg-fill-subtle focus-visible:focus-ring">
                  <span className="flex size-8 items-center justify-center rounded-control bg-fill-subtle">
                    <Phone className="size-icon-md" />
                  </span>
                  <RowText
                    title={phone.name}
                    line={
                      <span className="flex items-center gap-1.5">
                        {phone.live && on && <StateDot tone="ready" />}
                        {on ? phone.seen : "Can't connect while off"}
                      </span>
                    }
                  />
                  <ChevronRight aria-hidden className="size-icon-sm text-quiet-foreground" />
                </button>
              ))}
              <button type="button" onClick={pairing.start} className="flex cursor-pointer items-center gap-3 px-4 py-3 text-start text-label text-link hover:bg-fill-subtle focus-visible:focus-ring">
                <span className="flex size-8 items-center justify-center">
                  <Plus className="size-icon-md" />
                </span>
                Connect another phone
              </button>
            </SettingsCard>
          </SettingsSection>
          <SettingsSection title="Options">
            <SettingsCard>
              <SettingsRow
                label="Reach from anywhere"
                description={
                  anywhere ? (
                    <>
                      Through Brigadier's relay, encrypted end to end · 1.2 GB of 10 GB this month ·{" "}
                      <Button variant="link-blue" size="inline">
                        Use Tailscale instead
                      </Button>
                    </>
                  ) : (
                    "Off: your phone connects only on the same Wi-Fi"
                  )
                }
              >
                <Switch aria-label="Reach from anywhere" checked={anywhere} onCheckedChange={setAnywhere} />
              </SettingsRow>
              <SettingsRow label="Notifications" description="When an agent needs you or finishes">
                <Switch aria-label="Notifications" checked={notify} onCheckedChange={setNotify} />
              </SettingsRow>
              <SettingsRow label="Keep this Mac awake" description="While it's plugged in, so your phone can always reach it">
                <Switch aria-label="Keep this Mac awake" checked={awake} onCheckedChange={setAwake} />
              </SettingsRow>
            </SettingsCard>
          </SettingsSection>
        </>
      )}
      <PairDialog pairing={pairing} />
      <PhoneDialog phone={open} onClose={() => setOpen(null)} remove={remove} />
    </SettingsPage>
  );
}
