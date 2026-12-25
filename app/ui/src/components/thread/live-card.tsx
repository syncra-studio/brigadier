import { type ReactNode, useContext, useEffect, useState, useSyncExternalStore } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { useBrowserPage } from "../../browser/pages";
import { useDaemonStatus, useRow, useRowState } from "../../daemon";
import { toPip, useDeviceList, useViews, whereIs } from "../../device/views";
import { ArrowUpRight, ChevronRightAlt, Cursor, Globe, Phone, Spinner } from "../../icons";
import { PictureInPicture } from "../../icons/note";
import { usePanelMemory } from "../../panel/memory";
import { daemonRun } from "../../session/composer";
import { ToolFixLine } from "../../session/tool-fix";
import { allTabs, own, selectTab, useTabs } from "../../shell/tab-store";
import type { Item, Turn } from "../../thread/item";
import { useKept } from "../../thread/kept";
import { isLive, running } from "../../thread/lines";
import { type PendingApproval, WAITING_FOR_YOU } from "../../../../shared/cards";
import { answering, sendAnswer } from "../../../../shared/cards-state";
import { appName, appOf, deviceOf, LIVE_WORDS as WORDS, siteOf, stepTitle, type Surface, type ToolStep, type Used, usedNames } from "../../../../shared/live-work";
import { liveLine } from "../../../../shared/session/turn";
import { toolFixTarget, useHeld } from "../../../../shared/thread-rows";
import { toolFix } from "../../../../shared/words";
import { Button } from "../button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible";
import { cx } from "../cx";
import { StateDot } from "../state-dot";
import { ROW, TOGGLE } from "./activity-row";
import { useAppIcon, usePicture } from "./live-picture";
import { Swap } from "./swap";

/*
 * A turn's work in the browser, an app or a simulator, as its one card in the chat: the step in words, what it uses, and
 * a live picture of the page or window. It keeps its place and size as the steps go, and is one small row once they're done.
 */

const PICTURE = "aspect-16/10 w-full border-t border-code-card-edge";
/** A card's small quiet line: where the work shows, or how it ended. */
export const QUIET = "mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground svg:size-icon-sm svg:shrink-0";

/** The card. With `onOpen` a press anywhere on it shows the real thing, and it holds no buttons. */
export function LiveCard({ icon, title, using: uses, turn = "", live = false, screen, children, action, onOpen, openLabel }: { icon: ReactNode; title: string; using: string; /** Its turn, whose words change in place. */ turn?: string; live?: boolean; /** What fills its picture's place, held from the start. */ screen?: ReactNode; children?: ReactNode; action?: ReactNode; onOpen?: () => void; openLabel?: string }) {
  return (
    <div role="status" className={cx("relative flex w-88 max-w-full flex-col overflow-hidden rounded-surface border border-code-card-edge bg-code-card text-start", onOpen && "group/card transition-colors hover:border-resize-line")}>
      <span className="flex min-w-0 items-start gap-2.5 px-3 py-2.5">
        <span className="flex h-5.25 shrink-0 items-center text-muted-foreground *:size-4">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm leading-5.25 font-medium">
          <Swap turn={turn} slot="card" name={title} live={live}>
            <span className={cx("max-w-full truncate", live ? "shimmer" : "text-foreground")}>{title}</span>
          </Swap>
          <span className="truncate text-xs font-normal text-muted-foreground">{uses}</span>
          {children}
        </span>
        {onOpen && <ArrowUpRight className="mt-1 size-icon-sm shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-within/card:opacity-100" />}
      </span>
      {screen && <span className={cx(PICTURE, "flex flex-col items-center justify-center overflow-hidden")}>{screen}</span>}
      {action && <span className="flex items-center justify-end gap-1.5 px-3 pb-3">{action}</span>}
      {/* Over the card, so a page on its way in never draws the card anew. */}
      {onOpen && <button type="button" aria-label={`${title}. ${openLabel}`} onClick={onOpen} className="absolute inset-0 cursor-pointer rounded-surface focus-visible:focus-ring" />}
    </div>
  );
}

/** Finished work on one row: a small picture, what it did and what it used; it opens to its steps. */
export function DoneRow({ picture, icon, summary, used, dim = false, open, onToggle, children }: { picture?: string; icon: ReactNode; summary: string; used: string; dim?: boolean; open: boolean; onToggle: (open: boolean) => void; children: ReactNode }) {
  return (
    <Collapsible open={open} onOpenChange={onToggle} className="flex min-w-0 flex-col">
      <CollapsibleTrigger className="group flex w-fit max-w-full min-w-0 cursor-pointer items-center gap-3 rounded-control text-start text-row-foreground hover:text-foreground focus-visible:text-foreground focus-visible:focus-ring">
        <span className={cx("h-9 w-14 shrink-0 overflow-hidden rounded-control border border-code-card-edge bg-code-card", dim && "opacity-60")}>
          {picture ? <img src={picture} alt="" className="size-full object-cover object-top" /> : <span className="flex size-full items-center justify-center text-muted-foreground *:size-5">{icon}</span>}
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex min-w-0 items-center gap-2 text-sm leading-5.25">
            <span className="truncate">{summary}</span>
            <ChevronRightAlt className="-ms-0.5 size-icon-sm shrink-0 chevron-motion opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-aria-expanded:rotate-90 group-aria-expanded:opacity-100" />
          </span>
          <span className="truncate text-xs text-faint-foreground">{used}</span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="ms-7 mt-2 flex min-w-0 flex-col gap-2 border-s border-divider ps-9.75 text-sm leading-5.25 text-row-foreground">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What the card says of one surface: `name`, a simulator's own; `of`, what to take pictures of; `note`, where the real thing shows instead. */
type Shows = { icon: ReactNode; uses: string; name?: string | null; of: { tab: string } | { session: string } | null; onOpen?: () => void; note?: ReactNode };

// Windows has no picture of a window behind others, and a simulator shows for itself.
const pictured = (surface: Surface) => surface !== "sim" && !(surface === "computer" && navigator.userAgent.includes("Windows"));

/** A turn's one card for its work on screen, from its first such step to the turn's end; then its row. */
export function LiveRow({ item, used, turn }: { item: Extract<Item, { kind: "live" }>; used: Used; turn: Turn | undefined }) {
  const session = useContext(SessionOfThread)?.id ?? "";
  const live = isLive(turn);
  const works = liveLine(useRowState(session)) !== null;
  const newest = used.steps.at(-1)!;
  const surface = newest.uses!.surface;
  const on = (each: Surface) => used.steps.filter((step) => step.uses!.surface === each);
  // All three each time, so going from the page to an app keeps the card.
  const shows: Record<Surface, Shows> = {
    browser: useBrowserWork(session, on("browser"), live),
    computer: useComputerWork(session, on("computer"), live),
    sim: useDeviceWork(session, on("sim"), live && surface === "sim"),
  };
  const { icon, uses, of, onOpen, note } = shows[surface];
  const taken = usePicture(session, item.picture, live ? of : null);
  const picture = pictured(surface) ? taken : null;
  // On to other work, or waiting, the card rests on what was done.
  const moves = live && used.now && works;
  const step = moves ? newest : (used.steps.findLast((each) => each.progress === "done") ?? newest);
  const said = useHeld({ title: stepTitle(step, moves), uses, moves }, (words) => (live ? `${words.title}\n${words.uses}` : undefined));
  if (!live) {
    const names = usedNames(used.steps, shows.sim.name);
    return <WorkedRow icon={icon} picture={picture} title={stepTitle(step)} used={newest.progress === "cancelled" ? WORDS.stopped(names) : names} onOpen={onOpen} />;
  }
  // What only the user can put right shows here; any other failure is the agent's to get past.
  const command = newest.command ?? newest.input;
  const fix = newest.progress === "failed" ? toolFix(command, newest.output) : null;
  const stuck = fix && toolFixTarget(fix) !== "retry" ? fix : null;
  return (
    <LiveCard
      icon={icon}
      title={said.title}
      using={said.uses}
      turn={item.turnId}
      live={said.moves}
      screen={note ?? (picture ? <img src={picture} alt="" className="size-full object-cover object-top" /> : <span className="flex text-muted-foreground *:size-5">{icon}</span>)}
      onOpen={stuck ? undefined : onOpen}
      openLabel={WORDS.openTab}
    >
      {stuck && <ToolFixLine fix={stuck} command={command} />}
    </LiveCard>
  );
}

/** The turn's work on screen once it's over: a small picture, what was done and what was used, or one line as any step's where it has no picture; a press opens its tab, if it's still there. */
function WorkedRow({ icon, picture, title, used, onOpen }: { icon: ReactNode; picture: string | null | undefined; title: string; used: string; onOpen?: () => void }) {
  const line = picture === null;
  const look = line ? ROW : "flex w-fit max-w-full min-w-0 items-center gap-3 rounded-surface border border-code-card-edge bg-code-card p-2 pe-3 text-start";
  const inside = line ? (
    <>
      <span className="flex shrink-0 *:size-4">{icon}</span>
      <span className="min-w-0 truncate">
        {title}
        <span className="text-row-object"> · {used}</span>
      </span>
    </>
  ) : (
    <>
      <span className="h-9 w-14 shrink-0 overflow-hidden rounded-control">{picture && <img src={picture} alt="" className="size-full object-cover object-top" />}</span>
      <span className="flex min-h-9 min-w-0 flex-col justify-center">
        <span className="truncate text-sm leading-5.25 text-foreground">{title}</span>
        <span className="truncate text-xs text-muted-foreground">{used}</span>
      </span>
    </>
  );
  if (!onOpen) return <div className={look}>{inside}</div>;
  return (
    <button type="button" aria-label={`${title}. ${WORDS.openTab}`} onClick={onOpen} className={cx(look, line ? TOGGLE : "cursor-pointer transition-colors hover:border-resize-line focus-visible:focus-ring")}>
      {inside}
    </button>
  );
}

function useBrowserWork(session: string, steps: ToolStep[], live: boolean): Shows {
  // A worker's tabs are in its lead's chat.
  const owner = allTabs().find(({ tab }) => tab.driver === session)?.owner ?? session;
  const { tabs, active } = useTabs(owner);
  const site = siteOf(steps);
  const driven = tabs.filter((tab) => tab.kind === "browser" && tab.driver === session);
  // The tab its newest step names, else the one at the site it opened, else the last it opened.
  const named = steps.toReversed().flatMap((step) => driven.filter((tab) => `${step.command ?? step.input}\n${step.output}`.includes(tab.id)));
  // A page on its way into a new tab isn't known yet: never another tab's in its place.
  const newest = steps.at(-1);
  const fresh = live && newest && running(newest) && newest.uses!.verb === "open" && /\s--new\b/.test(newest.command ?? newest.input);
  const tab = fresh || !steps.length ? undefined : (named[0] ?? driven.findLast((each) => site && each.target?.includes(site)) ?? (live ? driven.at(-1) : undefined));
  const page = useBrowserPage(tab?.id ?? "");
  const url = page?.url ?? tab?.target;
  return {
    icon: page?.favicon ? <img src={page.favicon} alt="" className="object-contain" /> : <Globe />,
    uses: WORDS.usingBrowser(site ?? (live && url && URL.canParse(url) ? new URL(url).host : null)),
    // A tab in front covers the chat: no pictures of it meanwhile.
    of: tab && active !== tab.id ? { tab: tab.id } : null,
    onOpen: tab && (() => selectTab(owner, tab.id)),
  };
}

function useComputerWork(session: string, steps: ToolStep[], live: boolean): Shows {
  const use = useRow(session)?.computerUse;
  const app = (live && use?.app) || appOf(steps);
  const url = useAppIcon(app, use?.app === app ? use?.path : undefined);
  // Its window, once its app is up.
  return { icon: <AppIcon url={url} />, uses: WORDS.using(app, "computer"), of: use?.window && pictured("computer") ? { session } : null };
}

const AppIcon = ({ url }: { url: string | undefined }) => (url ? <img src={url} alt="" className="object-contain" /> : <Cursor />);

function useDeviceWork(session: string, steps: ToolStep[], live: boolean): Shows {
  const { daemon } = useDaemonStatus();
  const [listed, list] = useDeviceList();
  useEffect(() => {
    if (daemon && live) list();
  }, [daemon, list, live]);
  const devices = Array.isArray(listed) ? listed : [];
  const said = deviceOf(steps);
  const device = said ? devices.find((each) => each.name === said || each.id === said) : devices.find((each) => each.holder === session);
  const name = device?.name ?? said;
  const { views, loaded, session: viewed } = useViews();
  const panel = usePanelMemory(session);
  const at = device ? whereIs(views, device.id) : null;
  const mine = live && loaded && viewed === own(session) && device?.booted === true && !views.away[device.id];
  // The Devices panel is shut: the device it holds comes out as the pip, so its work still shows.
  const id = mine && at === "panel" && panel.known && !(panel.open && panel.device) ? device.id : undefined;
  useEffect(() => {
    if (id) toPip(id);
  }, [id]);
  return {
    icon: <Phone />,
    uses: WORDS.using(name, "sim"),
    name,
    of: null,
    note: mine ? (
      at === null ? (
        <Button variant="outline" size="xs" onClick={() => toPip(device.id)}>
          <PictureInPicture />
          {WORDS.showPip}
        </Button>
      ) : (
        <span className={cx(QUIET, "mt-0")}>
          {at === "pip" ? <PictureInPicture /> : <Phone />}
          {at === "pip" ? WORDS.inPip : at === "panel" ? WORDS.inPanel : WORDS.inWindow}
        </span>
      )
    ) : undefined,
  };
}

/** The line of a card that waits on the user. */
export const WaitingLine = () => (
  <span className="mt-1.5 flex items-center gap-1.5 text-xs text-warning">
    <StateDot tone="needs" />
    {WAITING_FOR_YOU}
  </span>
);

/** An app the agent asks to use, answered here as on the composer's card; turned down, it's a quiet row. */
export function AppApproval({ keep, request, denied }: { keep: string; request: PendingApproval; denied: boolean }) {
  const at = useContext(SessionOfThread);
  const [open, setOpen] = useKept(keep);
  const [busy, setBusy] = useState<"allow" | "deny" | null>(null);
  const error = useSyncExternalStore(answering.subscribe, () => answering.get().get(at?.id ?? "")?.get(request.id)?.error);
  const app = request.input ? appName(request.input) : null;
  const icon = <AppIcon url={useAppIcon(app, request.input)} />;
  const name = app ?? "the app";
  if (denied) {
    return (
      <DoneRow icon={icon} summary={WORDS.denied(name)} used={WORDS.youDenied(name)} dim open={open} onToggle={setOpen}>
        {WORDS.askedToUse(name)}
      </DoneRow>
    );
  }
  const answer = (decision: "allow" | "deny") => () => {
    if (!at || busy) return;
    setBusy(decision);
    void sendAnswer(daemonRun, at.id, { request, decision }).finally(() => setBusy(null));
  };
  return (
    <LiveCard
      icon={icon}
      title={app ? WORDS.useApp(app) : (request.reason ?? "Use this app?")}
      using={request.body?.split("\n")[0] ?? ""}
      action={
        at && !at.offline && (
          <>
            <Button variant="ghost" size="xs" disabled={busy !== null} onClick={answer("deny")}>
              {busy === "deny" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Deny
            </Button>
            <Button size="xs" disabled={busy !== null} onClick={answer("allow")}>
              {busy === "allow" && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
              Allow in this chat
            </Button>
          </>
        )
      }
    >
      <WaitingLine />
      {error && <span className="mt-1 text-xs text-destructive">{error}</span>}
    </LiveCard>
  );
}
