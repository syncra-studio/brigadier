// Mockup only: B, "QR on the page". No dialog: the QR and three numbered steps sit on the page, the check takes the
// steps' place when a phone scans. One three-way choice, Off · This Wi-Fi · Anywhere, is both the on/off and the route.
// Not the app.
import { useEffect, useState } from "react";

import { Button } from "../src/components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../src/components/collapsible";
import { cx } from "../src/components/cx";
import { Segmented } from "../src/components/segmented";
import { RowText, SettingsCard } from "../src/components/settings-card";
import { SettingsRow } from "../src/components/settings-row";
import { StateDot } from "../src/components/state-dot";
import { Switch } from "../src/components/switch";
import { CheckCircle, ChevronRight, Plus } from "../src/icons";
import { SettingsPage, SettingsSection } from "../src/settings/parts";
import { CheckBlock, type FakePhone, Phone, POWERS, QrBlock, usePairing, usePhones } from "./connections-parts";

type Reach = "off" | "wifi" | "anywhere";

const REACH_LINE: Record<Reach, string> = {
  off: "Phones can't connect to this Mac",
  wifi: "Your phone connects when it's on the same Wi-Fi as this Mac",
  anywhere: "Through Brigadier's relay, encrypted end to end · 1.2 GB of 10 GB this month",
};

function Steps() {
  const steps = ["Get Brigadier on your iPhone", "Open it and scan this code", "Check the code matches, then Allow"];
  return (
    <ol className="flex flex-col gap-3">
      {steps.map((step, index) => (
        <li key={step} className="flex items-center gap-3 text-label">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-capsule bg-fill-subtle text-xs font-medium">{index + 1}</span>
          {step}
          {index === 0 && (
            <Button variant="link-blue" size="inline">
              App Store
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

/** The QR beside its steps; the check, then "connected", in the steps' place. */
function ConnectCard({ pairing, onCancel }: { pairing: ReturnType<typeof usePairing>; onCancel?: () => void }) {
  const { step, allow, close, start } = pairing;
  return (
    <SettingsCard padded className="flex-row items-center gap-8 p-6">
      <QrBlock size="size-40" />
      <div className="flex min-w-0 flex-1 flex-col gap-5">
        {step === "check" ? (
          <CheckBlock allow={allow} deny={start} />
        ) : step === "done" ? (
          <div className="flex flex-col items-center gap-3 text-center">
            <CheckCircle aria-hidden className="size-icon-lg text-success" />
            <div className="text-base font-medium">iPhone 16 is connected</div>
            <Button size="sm" onClick={close}>
              Done
            </Button>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <div className="text-base font-medium">Control this Mac from your phone</div>
              <div className="text-label text-quiet-foreground">Pick up sessions, start new ones and answer your agents from anywhere.</div>
            </div>
            <Steps />
            {onCancel && (
              <Button variant="ghost" size="sm" className="self-start" onClick={onCancel}>
                Cancel
              </Button>
            )}
          </>
        )}
      </div>
    </SettingsCard>
  );
}

function PhoneRow({ phone, off, remove }: { phone: FakePhone; off: boolean; remove: () => void }) {
  const [open, setOpen] = useState(false);
  const [on, setOn] = useState<string[]>(phone.powers);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col">
      <div className="flex items-center gap-3 px-4 py-3">
        <CollapsibleTrigger className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-control text-start focus-visible:focus-ring">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle">
            <Phone className="size-icon-md" />
          </span>
          <RowText
            title={phone.name}
            line={
              <span className="flex items-center gap-1.5">
                {phone.live && !off && <StateDot tone="ready" />}
                {off ? "Can't connect while off" : phone.seen}
                {on.length > 0 && ` · Also: ${on.join(", ")}`}
              </span>
            }
          />
          <ChevronRight aria-hidden className={cx("size-icon-sm shrink-0 text-quiet-foreground transition-transform", open && "rotate-90")} />
        </CollapsibleTrigger>
        <Button variant="soft" size="sm" onClick={remove}>
          Remove
        </Button>
      </div>
      <CollapsibleContent className="flex flex-col pb-2">
        <div className="px-4 ps-15 pb-1 text-xs text-quiet-foreground">Also allow, with Face ID each time</div>
        {POWERS.map(({ label, line }) => (
          <SettingsRow key={label} label={label} description={line} className="ps-15">
            <Switch aria-label={label} checked={on.includes(label)} onCheckedChange={(next) => setOn((last) => (next ? [...last, label] : last.filter((each) => each !== label)))} />
          </SettingsRow>
        ))}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function VariantB() {
  const { phones, add, remove } = usePhones();
  const pairing = usePairing(add);
  const [adding, setAdding] = useState(false);
  const [reach, setReach] = useState<Reach>("anywhere");
  const [notify, setNotify] = useState(true);
  const [awake, setAwake] = useState(false);
  const none = phones.length === 0;
  // The QR is live while it shows: first time always, after that once Connect another phone is pressed.
  const showing = none || adding || pairing.step !== null;
  useEffect(() => {
    if (showing && pairing.step === null) pairing.start();
  }, [showing, pairing.step]);
  const stop = () => {
    pairing.close();
    setAdding(false);
  };
  const finish = { ...pairing, close: stop };
  return (
    <SettingsPage title="Connections">
      {!none && (
        <SettingsSection title="Phones">
          <SettingsCard className={cx(reach === "off" && "opacity-disabled")}>
            {phones.map((phone) => (
              <PhoneRow key={phone.id} phone={phone} off={reach === "off"} remove={() => remove(phone.id)} />
            ))}
            {!showing && (
              <button type="button" onClick={() => setAdding(true)} className="flex cursor-pointer items-center gap-3 px-4 py-3 text-start text-label text-link hover:bg-fill-subtle focus-visible:focus-ring">
                <span className="flex size-8 items-center justify-center">
                  <Plus className="size-icon-md" />
                </span>
                Connect another phone
              </button>
            )}
          </SettingsCard>
        </SettingsSection>
      )}
      {showing && <ConnectCard pairing={finish} onCancel={none ? undefined : stop} />}
      {!none && (
        <SettingsSection title="Options">
          <SettingsCard>
            <SettingsRow label="Phones can connect" description={REACH_LINE[reach]}>
              <Segmented
                label="Phones can connect"
                value={reach}
                options={[
                  { value: "off", label: "Off" },
                  { value: "wifi", label: "This Wi-Fi" },
                  { value: "anywhere", label: "Anywhere" },
                ]}
                onChange={setReach}
              />
            </SettingsRow>
            <SettingsRow label="Notifications" description="When an agent needs you or finishes">
              <Switch aria-label="Notifications" checked={notify} onCheckedChange={setNotify} />
            </SettingsRow>
            <SettingsRow label="Keep this Mac awake" description="While it's plugged in, so your phone can always reach it">
              <Switch aria-label="Keep this Mac awake" checked={awake} onCheckedChange={setAwake} />
            </SettingsRow>
          </SettingsCard>
          <Button variant="link-blue" size="inline" className="self-start px-1 pt-1">
            Use Tailscale instead of Brigadier's relay
          </Button>
        </SettingsSection>
      )}
    </SettingsPage>
  );
}
