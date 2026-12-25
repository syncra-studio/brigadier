import { useRef, useState, type ReactNode } from "react";

import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { Spinner } from "../icons";
import { DEVICE_WORDS as W, type Listed, type Platform } from "../../../shared/device";

type Choices = { runtimes: { id: string; name: string; kinds: { id: string; name: string }[] }[]; runtime: string; kind: string };

/** Since when `device` boots, whoever asked (Rust's list says, with this view's own `bootAt` first). */
export function useBootFrom(device: Listed | undefined, bootAt: number | undefined): number | undefined {
  const from = useRef<number>(undefined);
  if (!device?.booting) from.current = undefined;
  else from.current ??= Date.now() - (device.booting.seconds ?? 0) * 1000;
  return bootAt ?? from.current;
}

/** Add simulator / emulator dialog used in Settings › Simulators. */
export function useAddDevice(onCreated?: () => void): { open: (platform: Platform) => void; dialog: ReactNode } {
  const [asked, setAsked] = useState<{ platform: Platform; choices?: Choices; error?: string; runtime?: string; kind?: string; name?: string; creating?: boolean }>();
  const open = (platform: Platform) => {
    const request = { platform };
    setAsked(request);
    ask({ op: "sim_create", platform, choices: true }, (reply) =>
      setAsked((was) => (was !== request ? was : reply.ok ? { ...was, choices: reply as unknown as Choices, runtime: reply.runtime, kind: reply.kind } : { ...was, error: String(reply.error) })),
    );
  };
  const last = useRef(asked);
  if (asked) last.current = asked;
  const runtime = asked?.choices?.runtimes.find((each) => each.id === asked.runtime);
  const kind = runtime?.kinds.find((each) => each.id === asked?.kind);
  const create = () => {
    if (!asked || !runtime || !kind || asked.creating) return;
    setAsked((was) => was && { ...was, creating: true, error: undefined });
    ask({ op: "sim_create", platform: asked.platform, runtime: runtime.id, kind: kind.id, ...(asked.name?.trim() && { name: asked.name.trim() }) }, (reply) => {
      if (!reply.ok) {
        setAsked((was) => was && { ...was, creating: false, error: String(reply.error) });
        return;
      }
      setAsked(undefined);
      showToast(`Created ${String(reply.name)}`, { tone: "success" });
      onCreated?.();
    });
  };
  const shown = last.current;
  const shownRuntime = shown?.choices?.runtimes.find((each) => each.id === shown.runtime);
  const dialog = (
    <Dialog open={Boolean(asked)} onOpenChange={(next) => !next && !asked?.creating && setAsked(undefined)}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{shown?.platform === "android" ? W.newEmulator : W.newSimulator}</DialogTitle>
          <DialogDescription>{W.newLine}</DialogDescription>
        </DialogHeader>
        {shown?.error && !shown.choices ? (
          <ErrorLine error={shown.error} wrap />
        ) : !shown?.choices ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner className="size-icon-sm motion-safe:animate-spin" />
            {W.readingChoices}
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <Row label={W.system}>
              <Select
                label={W.system}
                align="start"
                className="w-full"
                value={shown.runtime ?? ""}
                options={shown.choices.runtimes.map((each) => ({ value: each.id, label: each.name }))}
                onChange={(id) =>
                  setAsked((was) => {
                    const kinds = was?.choices?.runtimes.find((each) => each.id === id)?.kinds ?? [];
                    return was && { ...was, runtime: id, kind: kinds.some((each) => each.id === was.kind) ? was.kind : kinds[0]?.id };
                  })
                }
              />
            </Row>
            <Row label={W.model}>
              <Select
                label={W.model}
                align="start"
                className="w-full"
                value={shown.kind ?? ""}
                options={(shownRuntime?.kinds ?? []).map((each) => ({ value: each.id, label: each.name }))}
                onChange={(id) => setAsked((was) => was && { ...was, kind: id })}
              />
            </Row>
            <Row label={W.name}>
              <Input
                aria-label={W.name}
                className="h-control-sm!"
                placeholder={shownRuntime?.kinds.find((each) => each.id === shown.kind)?.name}
                value={shown.name ?? ""}
                onChange={(event) => setAsked((was) => was && { ...was, name: event.target.value })}
                onKeyDown={(event) => event.key === "Enter" && create()}
              />
            </Row>
            {shown.error && <ErrorLine error={shown.error} wrap />}
          </div>
        )}
        <DialogFooter data-confirm>
          <Button variant="ghost" disabled={Boolean(shown?.creating)} onClick={() => setAsked(undefined)}>
            Cancel
          </Button>
          {shown?.error && !shown.choices ? (
            <Button onClick={() => asked && open(asked.platform)}>{W.retry}</Button>
          ) : (
            <Button disabled={!kind || Boolean(shown?.creating)} onClick={create}>
              {shown?.creating ? W.creating : W.create}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
  return { open, dialog };
}

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="flex items-center gap-4">
    <span className="w-12 shrink-0 text-muted-foreground">{label}</span>
    <div className="min-w-0 flex-1">{children}</div>
  </div>
);
