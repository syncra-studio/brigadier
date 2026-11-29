// Mockup only: C, "Status and tiles". One card on top says in big words whether a phone can reach this Mac, with the
// on/off beside it and how (a select) under it; phones are tiles with a Connect tile among them; the rest folds under
// More. Pairing is the same one dialog as A. Not the app.
import { useState } from "react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../src/components/collapsible";
import { cx } from "../src/components/cx";
import { Select } from "../src/components/select";
import { SettingsCard } from "../src/components/settings-card";
import { SettingsRow } from "../src/components/settings-row";
import { StateDot } from "../src/components/state-dot";
import { Switch } from "../src/components/switch";
import { ChevronRight, Plus } from "../src/icons";
import { SettingsPage, SettingsSection } from "../src/settings/parts";
import { type FakePhone, PairDialog, Phone, PhoneDialog, usePairing, usePhones } from "./connections-parts";

type Route = "wifi" | "relay" | "tailscale";

const ROUTES = [
  { value: "relay", label: "Anywhere", shown: "Anywhere", hint: "Through Brigadier's relay, encrypted end to end" },
  { value: "tailscale", label: "Anywhere, with Tailscale", shown: "Tailscale", hint: "Through your own tailnet" },
  { value: "wifi", label: "This Wi-Fi only", shown: "This Wi-Fi", hint: "Your phone on the same network" },
] as const;

const HEADLINE: Record<Route, string> = {
  relay: "Your phones can reach this Mac from anywhere",
  tailscale: "Your phones can reach this Mac on your tailnet",
  wifi: "Your phones can reach this Mac on this Wi-Fi",
};

export function VariantC() {
  const { phones, add, remove } = usePhones();
  const pairing = usePairing(add);
  const [on, setOn] = useState(() => phones.length > 0);
  const [route, setRoute] = useState<Route>("relay");
  const [notify, setNotify] = useState(true);
  const [awake, setAwake] = useState(false);
  const [open, setOpen] = useState<FakePhone | null>(null);
  const [more, setMore] = useState(false);
  const none = phones.length === 0;
  const connect = () => {
    setOn(true);
    pairing.start();
  };
  return (
    <SettingsPage title="Connections">
      <SettingsCard>
        <div className="flex items-center gap-4 px-4 py-4">
          <span className={cx("relative flex size-11 shrink-0 items-center justify-center rounded-surface", on ? "bg-success-wash text-success" : "bg-fill-subtle text-quiet-foreground")}>
            <Phone className="size-icon-lg" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="text-base font-medium">{none ? "Control this Mac from your phone" : on ? HEADLINE[route] : "Phones can't connect right now"}</div>
            <div className="text-label text-quiet-foreground">
              {none ? "Pick up sessions, start new ones and answer your agents from anywhere." : on ? `${phones.filter((each) => each.live).length} connected now · ${phones.length} allowed` : "Turn on to let your phones in again"}
            </div>
          </div>
          {!none && <Switch aria-label="Allow phones to connect" checked={on} onCheckedChange={setOn} />}
        </div>
        {on && (
          <SettingsRow label="Reach" description={ROUTES.find((each) => each.value === route)?.hint}>
            <Select label="Reach" value={route} options={ROUTES} onChange={setRoute} />
          </SettingsRow>
        )}
      </SettingsCard>
      <SettingsSection title={none ? undefined : "Phones"}>
        <div className={cx("grid gap-3", none ? "grid-cols-1" : "grid-cols-3", !on && !none && "opacity-disabled")}>
          {phones.map((phone) => (
            <button key={phone.id} type="button" onClick={() => setOpen(phone)} className="flex cursor-pointer flex-col items-start gap-3 rounded-settings border border-divider bg-card p-4 text-start hover:bg-fill-subtle focus-visible:focus-ring">
              <Phone className="size-icon-lg" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="truncate text-label font-medium">{phone.name}</span>
                <span className="flex items-center gap-1.5 text-xs text-quiet-foreground">
                  {phone.live && on && <StateDot tone="ready" />}
                  {phone.seen}
                </span>
              </span>
            </button>
          ))}
          <button
            type="button"
            onClick={connect}
            className={cx(
              "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-settings border border-dashed border-border p-4 text-label text-quiet-foreground hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring",
              none && "py-10 text-foreground",
            )}
          >
            <Plus className="size-icon-md" />
            Connect a phone
          </button>
        </div>
      </SettingsSection>
      {!none && (
        <Collapsible open={more} onOpenChange={setMore} className="flex flex-col gap-1.5">
          <CollapsibleTrigger className="flex cursor-pointer items-center gap-1.5 self-start rounded-control text-sm font-medium focus-visible:focus-ring">
            More
            <ChevronRight aria-hidden className={cx("size-icon-sm text-quiet-foreground transition-transform", more && "rotate-90")} />
          </CollapsibleTrigger>
          <CollapsibleContent>
            <SettingsCard>
              <SettingsRow label="Notifications" description="When an agent needs you or finishes">
                <Switch aria-label="Notifications" checked={notify} onCheckedChange={setNotify} />
              </SettingsRow>
              <SettingsRow label="Keep this Mac awake" description="While it's plugged in, so your phone can always reach it">
                <Switch aria-label="Keep this Mac awake" checked={awake} onCheckedChange={setAwake} />
              </SettingsRow>
              {route === "relay" && <SettingsRow label="Relay use this month" description="1.2 GB of 10 GB" />}
            </SettingsCard>
          </CollapsibleContent>
        </Collapsible>
      )}
      <PairDialog pairing={pairing} />
      <PhoneDialog phone={open} onClose={() => setOpen(null)} remove={remove} />
    </SettingsPage>
  );
}
