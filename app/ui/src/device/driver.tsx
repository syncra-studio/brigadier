import { useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { HandRaised, Play } from "../icons";
import { Chat, Stop } from "../icons/thread";
import { useDaemon } from "../daemon";
import { RowMark, TAGS } from "../sidebar/row";
import { hueOf } from "../sidebar/words";
import { DEVICE_WORDS as W } from "../../../shared/device";

/*
 * Who drives a device, on every view of it (panel, PiP, window): the agent's own cursor, named,
 * on the screen where it last pressed, and a tag under the phone naming the chat and its project, with Open chat and
 * Take over (mockup round 1, C). The chat's project hue colours both, as the sidebar's badge does.
 */

/** The chat holding a device: its title, project and hue; `working` while its agent works, `waiting` while the owner has the device. */
export type Driving = { session: string; title: string; project?: string; hue?: number; working: boolean; waiting: boolean; here: boolean };

const hearHash = (listener: () => void) => (addEventListener("hashchange", listener), () => removeEventListener("hashchange", listener));
// A device window shows no chat, whatever route its main window handed it.
const shownChat = () => (!new URLSearchParams(location.search).has("device") && location.hash.startsWith("#thread/") ? decodeURIComponent(location.hash.slice("#thread/".length)) : "");

/** `holder`'s chat as a driver, read from the session list; none while nobody holds the device. */
export function useDriving(holder: string | null | undefined, waiting: boolean): Driving | undefined {
  const { rows, projects } = useDaemon();
  const shown = useSyncExternalStore(hearHash, shownChat);
  if (!holder) return undefined;
  const row = rows?.find((each) => each.id === holder);
  const project = row?.project ? projects?.find((each) => each.id === row.project) : undefined;
  // The hue its badge shows: one picked in its settings, else its name's.
  const hue = project ? (project.colour ?? hueOf(project.name, TAGS.length)) : undefined;
  return { session: holder, title: row?.title || W.agent, project: project?.name, hue, working: row?.mark === "working", waiting, here: shown === holder };
}

/** The chat, in front: the main window's own hash, or from a device window its main window's. */
export function openChat(session: string) {
  if (new URLSearchParams(location.search).has("device")) window.brigadier?.openChat(session);
  else window.location.hash = `#thread/${encodeURIComponent(session)}`;
}

/** The agent's cursor where it last pressed (0–1 of the screen, the middle before its first), named; faded while it waits. */
export function DriverCursor({ driving, at, small }: { driving?: Driving; at?: { x: number; y: number }; small?: boolean }) {
  if (!driving) return null;
  return (
    <div aria-hidden className="device-agent-cursor" data-hue={driving.hue} data-x={at?.x} data-y={at?.y} data-flip={(at?.x ?? 0.5) > 0.5 || undefined} data-small={small || undefined} data-waiting={driving.waiting || undefined}>
      <svg viewBox="0 0 20 22">
        <path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z" />
      </svg>
      <span className="brigadier-agent-name">{driving.waiting ? `${driving.title} · ${W.waits}` : driving.title}</span>
    </div>
  );
}

/**
 * Under the phone, always while a chat holds it: who, its project, and the ways in, Stop while its agent works; `small` in
 * a PiP, who and its icons alone. Narrow, its buttons wrap under who, and a long project name gives way before the chat's.
 * Take over and Continue only where this view watches the device, so a press reaches it.
 */
export function DriverTag({ driving, small, onTakeOver, onContinue, onStop }: { driving?: Driving; small?: boolean; onTakeOver?: () => void; onContinue?: () => void; onStop?: () => void }) {
  if (!driving) return null;
  const stop = !driving.waiting && driving.working && onStop;
  const hand = driving.waiting ? onContinue : onTakeOver;
  if (small)
    return (
      <span data-slot="device-driver" className="flex max-w-full shrink-0 items-center gap-1 rounded-capsule border border-border bg-menu py-0.5 ps-2 pe-0.5 text-xs shadow-overlay">
        <span className={cx("size-2.5 shrink-0 rounded-full", driving.hue === undefined ? "bg-fill-active" : TAGS[driving.hue])} />
        <span className="min-w-0 truncate font-medium">{driving.title}</span>
        {driving.waiting ? <span className="shrink-0 text-warning">{W.waits}</span> : driving.working && <RowMark mark="working" label={driving.title} />}
        {stop && (
          <TooltipIconButton tooltip={W.stop} size="icon-round" onClick={onStop}>
            <Stop />
          </TooltipIconButton>
        )}
        {hand && (
          <TooltipIconButton tooltip={driving.waiting ? W.continue : W.takeOver} size="icon-round" variant="default" onClick={hand}>
            {driving.waiting ? <Play /> : <HandRaised />}
          </TooltipIconButton>
        )}
      </span>
    );
  return (
    // The pen's agent pill (brigadier.pen Q5726): one glass capsule, the hand back as blue words.
    <span data-slot="device-driver" className="glass flex max-w-full min-h-control-md shrink-0 flex-wrap items-center justify-center gap-x-1.5 gap-y-0.5 rounded-capsule py-1 ps-3 pe-1 text-xs">
      <span className="flex min-w-0 items-center gap-1.5 pe-1">
        <span className={cx("size-2.5 shrink-0 rounded-full", driving.hue === undefined ? "bg-fill-active" : TAGS[driving.hue])} />
        <span className="min-w-12 truncate font-medium">{driving.title}</span>
        {driving.project && <span className="max-w-32 min-w-0 truncate text-muted-foreground">{driving.project}</span>}
        {driving.waiting ? <span className="shrink-0 text-warning">{W.waitsForYou}</span> : driving.working && <RowMark mark="working" label={driving.title} />}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        {!driving.here && (
          <TooltipIconButton tooltip={W.openChat} size="icon-round" onClick={() => openChat(driving.session)}>
            <Chat />
          </TooltipIconButton>
        )}
        {stop && (
          <TooltipIconButton tooltip={W.stop} size="icon-round" onClick={onStop}>
            <Stop />
          </TooltipIconButton>
        )}
        {hand && (
          <Button size="xs" variant="link-blue" className="font-semibold" onClick={hand}>
            {driving.waiting ? W.continue : W.takeOver}
          </Button>
        )}
      </span>
    </span>
  );
}
