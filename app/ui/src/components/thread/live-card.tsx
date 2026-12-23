import { type ReactNode, useContext, useEffect } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { useBrowserPage } from "../../browser/pages";
import { useDaemonStatus, useRow, useRowState } from "../../daemon";
import { toPip, useDeviceList, useViews, whereIs } from "../../device/views";
import { ArrowUpRight, ChevronRightAlt, Cursor, Globe, Phone } from "../../icons";
import { PictureInPicture } from "../../icons/note";
import { usePanelMemory } from "../../panel/memory";
import { daemonRun } from "../../session/composer";
import { sendMessage } from "../../session/sent";
import { ToolFixLine } from "../../session/tool-fix";
import { allTabs, own, selectTab, useTabs } from "../../shell/tab-store";
import type { Item, Turn } from "../../thread/item";
import { useKept } from "../../thread/kept";
import { running } from "../../thread/lines";
import { type PendingApproval, WAITING_FOR_YOU } from "../../../../shared/cards";
import { sendAnswer } from "../../../../shared/cards-state";
import { appName, appOf, deviceOf, failureOf, LIVE_WORDS as WORDS, siteOf, stepTitle, type Surface, type ToolStep, using } from "../../../../shared/live-work";
import { liveLine } from "../../../../shared/session/turn";
import { toolFix } from "../../../../shared/words";
import { Button } from "../button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../collapsible";
import { cx } from "../cx";
import { ErrorLine } from "../error-line";
import { Skeleton } from "../skeleton";
import { StateDot } from "../state-dot";
import { useAppIcon, usePicture } from "./live-picture";

/*
 * Work in the browser, an app or a simulator, as a card in the chat: its step in words, what it uses, and a live
 * picture of the page or window. It changes in place as the steps go, and folds to one row once they're done.
 */

const PICTURE = "aspect-16/10 w-full border-t border-code-card-edge";
/** A card's small quiet line: where the work shows, or how it ended. */
export const QUIET = "mt-1.5 flex items-center gap-1.5 text-xs text-muted-foreground svg:size-icon-sm svg:shrink-0";

/** The card. With `onOpen` all of it is the button that shows the real thing, and it holds no buttons. */
export function LiveCard({ icon, title, using: uses, live = false, picture, starting = false, children, action, onOpen, openLabel }: { icon: ReactNode; title: string; using: string; live?: boolean; picture?: string; /** Its first picture is still to come. */ starting?: boolean; children?: ReactNode; action?: ReactNode; onOpen?: () => void; openLabel?: string }) {
  const inside = (
    <>
      <span className="flex min-w-0 items-start gap-2.5 px-3 py-2.5">
        <span className="flex h-5.25 shrink-0 items-center text-muted-foreground *:size-4">{icon}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span key={title} className={cx("max-w-full truncate text-sm leading-5.25 font-medium", live ? "w-fit shimmer" : "text-foreground")}>
            {title}
          </span>
          <span className="truncate text-xs text-muted-foreground">{uses}</span>
          {children}
        </span>
        {onOpen && <ArrowUpRight className="mt-1 size-icon-sm shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/card:opacity-100 group-focus-visible/card:opacity-100" />}
      </span>
      {picture ? (
        <span className={cx(PICTURE, "block overflow-hidden")}>
          <img src={picture} alt="" className="size-full object-cover object-top" />
        </span>
      ) : (
        starting && <Skeleton className={cx(PICTURE, "block rounded-none!")} />
      )}
      {action && <span className="flex items-center justify-end gap-1.5 px-3 pb-3">{action}</span>}
    </>
  );
  const look = "flex w-88 max-w-full flex-col overflow-hidden rounded-surface border border-code-card-edge bg-code-card text-start";
  return onOpen ? (
    <button type="button" aria-label={`${title}. ${openLabel}`} onClick={onOpen} className={cx(look, "group/card cursor-pointer transition-colors hover:border-resize-line focus-visible:focus-ring")}>
      {inside}
    </button>
  ) : (
    <div role="status" className={look}>
      {inside}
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

type Run = {
  steps: Item[];
  turn: Turn | undefined;
  /** The run goes on, so between its steps the card stays up. */
  going: boolean;
  /** Its opened state, the group's; without it, its own. */
  opened?: { open: boolean; onToggle: () => void };
  /** One step, drawn as a row of the opened list. */
  draw: (step: Item) => ReactNode;
};
type Shown = Run & { tools: ToolStep[]; live: boolean; /** The agent works now: its words shimmer. */ moves: boolean; keep: string };

/** A run's steps in one place (the browser, an app, a simulator): the card while they go, then their row. */
export function WorkRun({ surface, ...run }: Run & { surface: Surface }) {
  const works = liveLine(useRowState(useContext(SessionOfThread)?.id)) !== null;
  const tools = run.steps.filter((step): step is ToolStep => using(step) !== null);
  const goes = tools.some(running);
  const shown: Shown = { ...run, tools, live: goes || run.going, moves: goes || works, keep: tools[0]!.id };
  return surface === "browser" ? <BrowserRun {...shown} /> : surface === "computer" ? <ComputerRun {...shown} /> : <DeviceRun {...shown} />;
}

/** The running step, else the last one: what the card's title says. */
const titled = (tools: ToolStep[]) => tools.findLast(running) ?? tools.at(-1)!;

/** A run that's over: its row, or a card saying why its last step failed while its turn still goes. */
function Over({ steps, tools, turn, keep, opened, draw, icon, picture, what, uses, hint }: Shown & { icon: ReactNode; picture?: string; what: string; uses: string; hint?: string }) {
  const at = useContext(SessionOfThread);
  const [open, setOpen] = useKept(`${keep}:work`);
  const step = tools.at(-1)!;
  const command = step.command ?? step.input;
  if (step.progress === "failed" && turn?.status === "running") {
    const fix = toolFix(command, step.output);
    const again = !fix && at && !at.offline && (
      <Button variant="outline" size="xs" onClick={() => void sendMessage(daemonRun, at.id, `Run \`${command}\` again.`)}>
        {WORDS.tryAgain}
      </Button>
    );
    return (
      <LiveCard icon={icon} title={stepTitle(step)} using={uses} action={again}>
        {fix ? <ToolFixLine fix={fix} command={command} /> : <ErrorLine error={failureOf(step)} className="mt-1.5 line-clamp-3" />}
        {!fix && hint && <span className="text-xs text-muted-foreground">{hint}</span>}
      </LiveCard>
    );
  }
  const stopped = step.progress === "cancelled";
  return (
    <DoneRow
      picture={picture}
      icon={icon}
      summary={stepTitle(step)}
      used={stopped ? WORDS.stopped(what) : what}
      dim={stopped || step.progress === "failed"}
      open={opened?.open ?? open}
      onToggle={opened?.onToggle ?? setOpen}
    >
      {steps.filter((each) => !(each.kind === "reasoning" && each.streaming)).map((each) => (
        <div key={each.id} data-step={each.id}>
          {draw(each)}
        </div>
      ))}
    </DoneRow>
  );
}

function BrowserRun(run: Shown) {
  const { tools, live, moves, keep } = run;
  const session = useContext(SessionOfThread)?.id ?? "";
  // A worker's tabs are in its lead's chat.
  const owner = allTabs().find(({ tab }) => tab.driver === session)?.owner ?? session;
  const { tabs, active } = useTabs(owner);
  const site = siteOf(tools);
  const driven = tabs.filter((tab) => tab.kind === "browser" && tab.driver === session);
  // The tab its newest step names, else the one at the site it opened, else the last it opened.
  const named = tools.toReversed().flatMap((step) => driven.filter((tab) => `${step.command ?? step.input}\n${step.output}`.includes(tab.id)));
  // A page on its way into a new tab isn't known yet: never another tab's in its place.
  const step = titled(tools);
  const opening = live && running(step) && using(step)!.verb === "open";
  const fresh = opening && /\s--new\b/.test(step.command ?? step.input);
  const tab = fresh ? undefined : (named[0] ?? driven.findLast((each) => site && each.target?.includes(site)) ?? driven.at(-1));
  const url = useBrowserPage(tab?.id ?? "")?.url ?? tab?.target;
  // A tab in front covers the chat: no pictures of it meanwhile.
  const picture = usePicture(keep, live && tab && active !== tab.id ? { tab: tab.id } : null);
  const uses = WORDS.usingBrowser(site ?? (live && url && URL.canParse(url) ? new URL(url).host : null));
  if (!live) return <Over {...run} icon={<Globe />} picture={picture} what={WORDS.browser} uses={uses} hint={/^(?:localhost|127\.0\.0\.1)\b/.test(site ?? "") ? WORDS.startServer : undefined} />;
  return <LiveCard icon={<Globe />} title={stepTitle(step, true)} using={uses} live={moves} picture={picture} starting={opening || tab !== undefined} onOpen={tab && (() => selectTab(owner, tab.id))} openLabel={WORDS.openTab} />;
}

function ComputerRun(run: Shown) {
  const { tools, live, moves, keep } = run;
  const session = useContext(SessionOfThread)?.id;
  const use = useRow(session)?.computerUse;
  const app = (live && use?.app) || appOf(tools);
  const url = useAppIcon(app, use?.app === app ? use?.path : undefined);
  // Its window, once its app is up; Windows has no such picture of a window behind others.
  const looks = live && session !== undefined && Boolean(use?.window) && !navigator.userAgent.includes("Windows");
  const picture = usePicture(keep, looks ? { session: session! } : null);
  const icon = <AppIcon url={url} />;
  const uses = WORDS.using(app, "computer");
  if (!live) return <Over {...run} icon={icon} picture={picture} what={app ?? WORDS.computer} uses={uses} />;
  return <LiveCard icon={icon} title={stepTitle(titled(tools), true)} using={uses} live={moves} picture={picture} starting={looks} />;
}

const AppIcon = ({ url }: { url: string | undefined }) => (url ? <img src={url} alt="" className="object-contain" /> : <Cursor />);

function DeviceRun(run: Shown) {
  const { tools, live, moves } = run;
  const session = useContext(SessionOfThread)?.id ?? "";
  const { daemon } = useDaemonStatus();
  const [listed, list] = useDeviceList();
  useEffect(() => {
    if (daemon) list();
  }, [daemon, list, live]);
  const devices = Array.isArray(listed) ? listed : [];
  const said = deviceOf(tools);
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
  const uses = WORDS.using(name, "sim");
  if (!live) return <Over {...run} icon={<Phone />} what={name ?? WORDS.sim} uses={uses} />;
  return (
    <LiveCard
      icon={<Phone />}
      title={stepTitle(titled(tools), true)}
      using={uses}
      live={moves}
      action={
        mine && at === null && (
          <Button variant="outline" size="xs" onClick={() => toPip(device.id)}>
            <PictureInPicture />
            {WORDS.showPip}
          </Button>
        )
      }
    >
      {mine && at !== null && (
        <span className={QUIET}>
          {at === "pip" && <PictureInPicture />}
          {at === "pip" ? WORDS.inPip : at === "panel" ? WORDS.inPanel : WORDS.inWindow}
        </span>
      )}
    </LiveCard>
  );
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
  const answer = (decision: "allow" | "deny") => () => void sendAnswer(daemonRun, at!.id, { request, decision });
  return (
    <LiveCard
      icon={icon}
      title={app ? WORDS.useApp(app) : (request.reason ?? "Use this app?")}
      using={request.body?.split("\n")[0] ?? ""}
      action={
        at && !at.offline && (
          <>
            <Button variant="ghost" size="xs" onClick={answer("deny")}>
              Deny
            </Button>
            <Button size="xs" onClick={answer("allow")}>
              Allow in this chat
            </Button>
          </>
        )
      }
    >
      <WaitingLine />
    </LiveCard>
  );
}
