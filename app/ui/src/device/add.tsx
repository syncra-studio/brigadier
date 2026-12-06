import { useEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "../components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Select } from "../components/select";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { Spinner } from "../icons";
import { DEVICE_WORDS as W, type Listed, type Platform } from "../../../shared/device";
import { closeTab, heard, swap, useViews, viewsProject } from "./views";

/*
 * Add simulator… and Add emulator… (simulator.md "Controls"): what to make, a model and an OS, the usual one picked;
 * only Create makes it. Its tab shows at once, as Creating, under a stand-in id till Rust answers with the real one,
 * so it never reads as gone or shows a raw id.
 */

type Choices = { runtimes: { id: string; name: string; kinds: { id: string; name: string }[] }[]; runtime: string; kind: string };

/** Devices being made, and made but not listed yet, by id: a view shows these as Creating, then Booting. */
export const making = new Map<string, Listed>();
/** A stand-in id, for the tab of a device still being made. */
export const standIn = (id: string) => id.startsWith("new:");
let count = 0;

/**
 * Where a new device goes: `placed` puts its stand-in somewhere; `made` swaps in the real one, or takes the stand-in
 * away (`real` null) when it couldn't be made.
 */
export type Placing = { placed: (standIn: string) => void; made: (standIn: string, real: string | null) => void };

/**
 * A card's Add: the new device takes `was`'s place. `pick` is a main-area tab's own choice; `undefined`, a window,
 * whose new card opens in another page, so it waits for the real one; `null`, anywhere else. `then` boots it.
 */
export function inPlace(was: string, pick: ((id: string) => void) | undefined | null, then: (real: string) => void): Placing {
  const put = (from: string, to: string) => (pick ? pick(to) : pick === null && swap(from, to));
  return {
    placed: (temp) => put(was, temp),
    made: (temp, real) => {
      if (!real) return put(temp, was);
      if (pick === undefined) swap(was, real);
      else put(temp, real);
      then(real);
    },
  };
}

/**
 * Since when `device` boots, whoever asked (Rust's list says, with this view's own `bootAt` first); a stand-in counts
 * as booting from the start. Once listed it's no longer one Add is making; a stand-in left from before a reload goes.
 */
export function useBootFrom(device: Listed | undefined, all: Listed[], id: string | undefined, bootAt: number | undefined): number | undefined {
  const from = useRef<number>(undefined);
  if (!device?.booting && !(device && standIn(device.id))) from.current = undefined;
  else from.current ??= Date.now() - (device.booting?.seconds ?? 0) * 1000;
  const listed = Boolean(device && all.some((each) => each.id === device.id));
  useEffect(() => {
    if (listed && device) making.delete(device.id);
    if (id && standIn(id) && !making.has(id)) closeTab(id);
  }, [listed, device?.id, id]);
  return bootAt ?? from.current;
}

/** Add's chooser for one card or panel: call `open`, render `dialog`. */
export function useAddDevice(): { open: (platform: Platform, placing: Placing) => void; dialog: ReactNode } {
  const { project } = useViews();
  const [asked, setAsked] = useState<{ project: string; platform: Platform; placing: Placing; choices?: Choices; error?: string; runtime?: string; kind?: string }>();
  const open = (platform: Platform, placing: Placing) => {
    const request = { project, platform, placing };
    setAsked(request);
    ask({ op: "sim_create", project, platform, choices: true }, (reply) =>
      setAsked((was) => (was !== request ? was : reply.ok ? { ...was, choices: reply as unknown as Choices, runtime: reply.runtime, kind: reply.kind } : { ...was, error: String(reply.error) })),
    );
  };
  // What it asked stays drawn while it closes.
  const last = useRef(asked);
  if (asked) last.current = asked;
  const runtime = asked?.choices?.runtimes.find((each) => each.id === asked.runtime);
  const kind = runtime?.kinds.find((each) => each.id === asked?.kind);
  const create = () => {
    if (!asked || asked.project !== project || !runtime || !kind) return;
    setAsked(undefined);
    const temp = `new:${++count}`;
    const { platform, placing } = asked;
    making.set(temp, { id: temp, name: kind.name, os: runtime.name, platform, booted: false, holder: null });
    heard([{ id: temp, name: kind.name }]);
    placing.placed(temp);
    ask({ op: "sim_create", project, platform, runtime: runtime.id, kind: kind.id }, (reply) => {
      if (project !== viewsProject()) {
        making.delete(temp);
        return;
      }
      // A stand-in stays known, so a view of it still on screen till the swap lands reads Creating, not gone.
      if (!reply.ok) {
        making.delete(temp);
        showToast(String(reply.error), { tone: "error" });
        return placing.made(temp, null);
      }
      making.set(reply.device, { id: reply.device, name: reply.name, os: runtime.name, platform, booted: false, holder: null });
      heard([{ id: reply.device, name: reply.name }]);
      placing.made(temp, reply.device);
    });
  };
  useEffect(() => {
    if (asked && asked.project !== project) setAsked(undefined);
  }, [asked, project]);
  const shown = last.current;
  const shownRuntime = shown?.choices?.runtimes.find((each) => each.id === shown.runtime);
  const dialog = (
    <Dialog open={Boolean(asked)} onOpenChange={(next) => !next && setAsked(undefined)}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{shown?.platform === "android" ? W.newEmulator : W.newSimulator}</DialogTitle>
          <DialogDescription>{W.newLine}</DialogDescription>
        </DialogHeader>
        {shown?.error ? (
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
              // Another OS keeps the model where it has it, else takes its first.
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
          </div>
        )}
        <DialogFooter data-confirm>
          <Button variant="ghost" onClick={() => setAsked(undefined)}>
            Cancel
          </Button>
          {shown?.error ? (
            <Button onClick={() => asked && open(asked.platform, asked.placing)}>{W.retry}</Button>
          ) : (
            <Button disabled={!kind} onClick={create}>{W.create}</Button>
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
