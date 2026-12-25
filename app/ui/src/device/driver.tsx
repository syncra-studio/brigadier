import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Spinner } from "../icons";
import { Stop } from "../icons/thread";
import { useDaemon } from "../daemon";
import { TAGS } from "../sidebar/row";
import { Elapsed } from "./capture";
import { SURFACE } from "./menus";
import { hueOf } from "../sidebar/words";
import { DEVICE_WORDS as W } from "../../../shared/device";

/*
 * Who drives a device, on every view of it (panel, PiP, window): the agent's own cursor, named,
 * on the screen where it last pressed, and the status pill under the phone ("Bare phone, v3"). The chat's project hue
 * colours both, as the sidebar's badge does.
 */

/** The chat holding a device: its title and its project's hue; `working` while its agent works, `waiting` while the owner has the device. */
export type Driving = { session: string; title: string; hue?: number; working: boolean; waiting: boolean; here: boolean; /** Its agent's step under way, from its to-do list. */ doing?: string };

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
  const doing = row?.plan?.find((step) => step.status === "in_progress")?.text;
  return { session: holder, title: row?.title || W.agent, hue, working: row?.mark === "working", waiting, here: shown === holder, doing };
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
 * Under the phone, one line in the bar's glass: who has the device and what it does now, then the hand-over. A chat's
 * colour dot (its name in the tip), the spinner while its agent works, Stop, Take over; paused, your turn and Resume;
 * else you. A recording adds its red dot and time to whichever it shows; its Stop is the bar's alone, as Device Hub's.
 * Take over and Resume only where this view watches the device, so a press reaches it. In a chat that only looks on (`onOpenChat`), the other chat by name, Working while its agent
 * drives, and Open chat: its Stop and Take over stay in that chat.
 */
export function StatusPill({ driving, recording, onTakeOver, onContinue, onStop, onOpenChat }: { driving?: Driving; recording?: number | null; onTakeOver?: () => void; onContinue?: () => void; onStop?: () => void; onOpenChat?: () => void }) {
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    if (!driving?.working) setStopping(false);
  }, [driving?.working, driving?.session]);
  const shell = (lead: ReactNode, line: ReactNode, end?: ReactNode) => (
    <div data-slot="device-status" className={cx("glass flex h-control-md max-w-full shrink-0 items-center gap-2 rounded-capsule p-0.5 ps-3 text-xs", SURFACE)}>
      {lead}
      {recording ? (
        <>
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-destructive motion-safe:animate-pulse" />
          <Elapsed since={recording} className="shrink-0 font-mono tabular-nums text-destructive" />
        </>
      ) : null}
      <span className="min-w-0 truncate">{line}</span>
      {end ? <span className="flex shrink-0 items-center gap-0.5">{end}</span> : <span className="pe-2.5" />}
    </div>
  );
  const chat = driving && <ChatDot driving={driving} />;
  const doing = driving && (driving.doing || (driving.working ? W.working : driving.title));
  const stop = driving && onStop && (
    <TooltipIconButton
      tooltip={W.stopAgent}
      size="icon-round"
      disabled={stopping}
      onClick={() => {
        setStopping(true);
        void Promise.resolve(onStop()).finally(() => setStopping(false));
      }}
    >
      {stopping ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Stop />}
    </TooltipIconButton>
  );
  if (driving && onOpenChat)
    return shell(
      <>
        {chat}
        {driving.working && <span className="inline-flex shrink-0 motion-safe:animate-row-spin"><Spinner className="size-icon-xs text-muted-foreground" /></span>}
      </>,
      <>
        {driving.title}
        <span className="text-muted-foreground"> · {driving.waiting ? W.waits : W.working}</span>
      </>,
      <Button size="xs" variant="soft" onClick={onOpenChat}>{W.openChat}</Button>,
    );
  if (driving?.waiting)
    return shell(
      chat,
      <>
        <span className="text-warning">{W.yourTurn}</span>
        <span className="text-muted-foreground">{W.agentPaused}</span>
      </>,
      onContinue && <Button size="xs" onClick={onContinue}>{W.resume}</Button>,
    );
  if (driving)
    return shell(
      <>
        {chat}
        {driving.working && <span className="inline-flex shrink-0 motion-safe:animate-row-spin"><Spinner className="size-icon-xs text-muted-foreground" /></span>}
      </>,
      doing,
      (stop || onTakeOver) && (
        <>
          {driving.working && stop}
          {onTakeOver && <Button size="xs" variant="soft" onClick={onTakeOver}>{W.takeOver}</Button>}
        </>
      ),
    );
  if (recording) return shell(null, <span className="text-muted-foreground">{W.recording}</span>);
  return shell(
    <span className="size-2 shrink-0 rounded-full bg-fill-active" />,
    <>
      {W.you}
      <span className="text-muted-foreground">{W.noChat}</span>
    </>,
  );
}

/** The chat's colour, its name in the tip; a click opens it. */
export function ChatDot({ driving, className = "size-2", tip = driving.title }: { driving: Driving; className?: string; tip?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={<button type="button" aria-label={tip} onClick={() => openChat(driving.session)} className={cx("shrink-0 cursor-pointer rounded-full", className, driving.hue === undefined ? "bg-fill-active" : TAGS[driving.hue])} />}
      />
      <TooltipContent>{tip}</TooltipContent>
    </Tooltip>
  );
}
