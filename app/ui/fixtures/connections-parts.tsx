// Mockup only: Settings › Connections' fake phones, pairing and parts, shared by the three looks. Not the app.
import { useEffect, useState } from "react";

import { Button } from "../src/components/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "../src/components/dialog";
import { SettingsCard } from "../src/components/settings-card";
import { SettingsRow } from "../src/components/settings-row";
import { Switch } from "../src/components/switch";
import { CheckCircle, type IconProps, Reload } from "../src/icons";

export function Phone(props: IconProps) {
  return (
    <svg width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path fillRule="evenodd" clipRule="evenodd" d="M9 2a3 3 0 0 0-3 3v14a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V5a3 3 0 0 0-3-3H9ZM8 5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V5Zm3 12a1 1 0 1 0 0 2h2a1 1 0 1 0 0-2h-2Z" />
    </svg>
  );
}

export type FakePhone = { id: string; name: string; live: boolean; seen: string; powers: string[] };

export const PAIRED: readonly FakePhone[] = [
  { id: "p1", name: "iPhone 17 Pro", live: true, seen: "Connected now", powers: [] },
  { id: "p2", name: "iPad Air", live: false, seen: "Last seen yesterday", powers: ["Shell"] },
];

const NEW_PHONE: FakePhone = { id: "p3", name: "iPhone 16", live: true, seen: "Connected now", powers: [] };

/** What a phone may do with a fresh Face ID each time, beyond its sessions (the page's five powers). */
export const POWERS = [
  { label: "Shell", line: "Run any command on this Mac" },
  { label: "Full access", line: "Let a session's agent act without asking" },
  { label: "Overnight", line: "Hand a session to its agent to run alone" },
  { label: "Settings and accounts", line: "Change an agent's program or account" },
  { label: "Files outside projects", line: "Hand any file on this Mac to an agent" },
] as const;

export const CHECK = "482 913";

/** A QR-looking square: fixed noise with the three finder squares. */
const QR_PATH = (() => {
  const n = 25;
  let seed = 7;
  const cells: string[] = [];
  const finder = (x: number, y: number) => [[0, 0], [n - 7, 0], [0, n - 7]].some(([fx, fy]) => x >= fx! && x < fx! + 7 && y >= fy! && y < fy! + 7);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      if (!finder(x, y) && (seed >> 8) % 100 < 47) cells.push(`M${x} ${y}h1v1h-1z`);
    }
  const eye = (x: number, y: number) => `M${x} ${y}h7v7h-7zM${x + 1} ${y + 1}v5h5v-5zM${x + 2} ${y + 2}h3v3h-3z`;
  return `${cells.join("")}${eye(0, 0)}${eye(n - 7, 0)}${eye(0, n - 7)}`;
})();

export function Qr({ className }: { className?: string }) {
  return (
    <svg role="img" aria-label="Pairing QR code" viewBox="-2 -2 29 29" className={`rounded-settings border border-divider bg-card text-foreground ${className ?? ""}`}>
      <path fillRule="evenodd" fill="currentColor" d={QR_PATH} />
    </svg>
  );
}

/** ?state=new opens with no phone; ?state=paired (the default) with two. */
export function usePhones() {
  const [phones, setPhones] = useState<FakePhone[]>(() => (new URLSearchParams(location.search).get("state") === "new" ? [] : [...PAIRED]));
  return {
    phones,
    add: () => setPhones((last) => [...last.filter((each) => each.id !== NEW_PHONE.id), NEW_PHONE]),
    remove: (id: string) => setPhones((last) => last.filter((each) => each.id !== id)),
  };
}

export type Step = "qr" | "check" | "done";

/** Connect a phone: the QR, a phone scanning it 4 s later, its check, then done. */
export function usePairing(onPaired: () => void) {
  const [step, setStep] = useState<Step | null>(null);
  useEffect(() => {
    if (step !== "qr") return;
    const timer = setTimeout(() => setStep("check"), 4000);
    return () => clearTimeout(timer);
  }, [step]);
  return {
    step,
    start: () => setStep("qr"),
    close: () => setStep(null),
    allow: () => {
      onPaired();
      setStep("done");
    },
  };
}

/** The QR with its New code button and the typed code under it. */
export function QrBlock({ size = "size-48" }: { size?: string }) {
  const [typed, setTyped] = useState(false);
  return (
    <div className="flex flex-col items-center gap-2">
      <Qr className={size} />
      <div className="flex items-center gap-1">
        {typed ? (
          <span className="font-mono text-sm tracking-wider select-all">K7QX-2MPD</span>
        ) : (
          <Button variant="link-blue" size="inline" onClick={() => setTyped(true)}>
            Enter a code instead
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="New code">
          <Reload aria-hidden />
        </Button>
      </div>
    </div>
  );
}

/** "Allow iPhone 16?" with the code both screens show. */
export function CheckBlock({ allow, deny }: { allow: () => void; deny: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 text-center">
      <div className="flex flex-col gap-1">
        <div className="text-base font-medium">Allow “{NEW_PHONE.name}”?</div>
        <div className="text-label text-quiet-foreground">Check your phone shows the same code.</div>
      </div>
      <p className="font-mono text-page-title tracking-widest">{CHECK}</p>
      <div className="flex justify-center gap-2">
        <Button variant="secondary" onClick={deny}>
          Deny
        </Button>
        <Button onClick={allow}>Allow</Button>
      </div>
    </div>
  );
}

/** Connect a phone in one dialog: scan, check, done. No Allow step before it: asking to connect is the allow. */
export function PairDialog({ pairing }: { pairing: ReturnType<typeof usePairing> }) {
  const { step, close, allow } = pairing;
  return (
    <Dialog open={step !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent showCloseButton={step !== "check"} frame="max-w-dialog gap-5 p-6 text-center">
        {step === "qr" && (
          <>
            <div className="flex flex-col gap-1.5">
              <DialogTitle className="text-lg">Scan with your phone</DialogTitle>
              <DialogDescription>Open Brigadier on your iPhone and point it at this code.</DialogDescription>
            </div>
            <QrBlock />
            <p className="text-xs text-quiet-foreground">
              No app yet?{" "}
              <Button variant="link-blue" size="inline">
                Get Brigadier for iPhone
              </Button>
            </p>
          </>
        )}
        {step === "check" && (
          <>
            <DialogTitle className="sr-only">Allow this phone</DialogTitle>
            <CheckBlock allow={allow} deny={close} />
          </>
        )}
        {step === "done" && (
          <>
            <CheckCircle aria-hidden className="mx-auto size-icon-lg text-success" />
            <div className="flex flex-col gap-1.5">
              <DialogTitle className="text-lg">{NEW_PHONE.name} is connected</DialogTitle>
              <DialogDescription>Pick up any session on it, start new ones and answer your agents.</DialogDescription>
            </div>
            <div className="flex justify-center">
              <Button onClick={close}>Done</Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A phone's own page as a dialog: what it may do with Face ID, and Remove. */
export function PhoneDialog({ phone, onClose, remove }: { phone: FakePhone | null; onClose: () => void; remove: (id: string) => void }) {
  const [on, setOn] = useState<string[]>([]);
  useEffect(() => setOn(phone?.powers ?? []), [phone]);
  return (
    <Dialog open={phone !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent frame="max-w-project-dialog gap-4 p-5">
        {phone && (
          <>
            <div className="flex items-center gap-3">
              <span className="flex size-10 items-center justify-center rounded-control bg-fill-subtle">
                <Phone className="size-icon-md" />
              </span>
              <div className="flex flex-col gap-0.5">
                <DialogTitle className="text-base">{phone.name}</DialogTitle>
                <DialogDescription className="text-xs">{phone.seen}</DialogDescription>
              </div>
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="text-label font-medium">Also allow, with Face ID each time</div>
              <SettingsCard>
                {POWERS.map(({ label, line }) => (
                  <SettingsRow key={label} label={label} description={line}>
                    <Switch aria-label={label} checked={on.includes(label)} onCheckedChange={(next) => setOn((last) => (next ? [...last, label] : last.filter((each) => each !== label)))} />
                  </SettingsRow>
                ))}
              </SettingsCard>
            </div>
            <div className="flex justify-between">
              <Button variant="soft-destructive" size="sm" onClick={() => (remove(phone.id), onClose())}>
                Remove phone
              </Button>
              <Button size="sm" onClick={onClose}>
                Done
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
