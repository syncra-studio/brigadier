import { Button } from "../components/button";
import { RailItem } from "../components/composer/rail";
import { Globe, HandRaised } from "../icons";
import { shownAddress } from "../browser/address";
import { stopDriving, takeOver, useAgentDoing, useAgentHoldsAny } from "../browser/overlay";
import { useBrowserPage } from "../browser/pages";
import { handBack, pauseNoteOf, type SignInStop, useAgentPause } from "../browser/pause";
import { useDriverName } from "../browser/tab-icon";
import { selectTab, type Tab, useTabs } from "../shell/tab-store";
import { WAITING_FOR_YOU } from "../../../shared/cards";

/** The rail's quiet row (rail.tsx's RailRow): an icon, the words, then the buttons. */
const ROW = "flex min-h-control-md items-center gap-2 px-3 text-sm text-muted-foreground";

/** What the agent stopped for, in a few words. */
function reasonOf(stop: SignInStop | undefined, devtools: boolean): string {
  if (devtools) return "DevTools is open";
  if (!stop) return "you're using the page";
  if (stop.kind === "ask") return stop.what || "it asks you to do something";
  if (stop.kind === "captcha") return "solve the captcha";
  if (stop.kind === "rejected") return "Google refused the sign-in";
  return `sign in to ${stop.site}`;
}

/**
 * The session's browser tabs on the composer rail: each its agent waits on for the user (an ask, a sign-in, a
 * captcha, their takeover), with Open tab, first; then each a worker is driving now, with what it does, Watch and Stop.
 * The chat's own driving shows on its card, whose press opens the page, with Take over and Stop on it.
 * Nothing while no agent holds or waits on a tab.
 */
export function BrowserActivityRail({ session }: { session: string }) {
  const tabs = useTabs(session).tabs.filter((tab) => tab.kind === "browser" && tab.driver);
  const pause = useAgentPause();
  const waits = (tab: Tab) => tab.id in pause.paused || tab.id in pause.asked;
  return (
    <>
      {tabs.filter(waits).map((tab) => (
        <WaitingTab
          key={tab.id}
          session={session}
          tab={tab}
          reason={reasonOf(pause.asked[tab.id], tab.id in pause.devtools)}
          devtools={tab.id in pause.devtools}
          asked={Boolean(pause.asked[tab.id])}
        />
      ))}
      {tabs.filter((tab) => !waits(tab) && tab.driver !== session).map((tab) => <DrivenTab key={tab.id} session={session} tab={tab} />)}
    </>
  );
}

function useSite(tab: Tab): { site: string; title?: string } {
  const page = useBrowserPage(tab.id);
  return { site: shownAddress(page?.url || tab.target || "", false) || "a page", title: page?.title || undefined };
}

function WaitingTab({ session, tab, reason, devtools, asked }: { session: string; tab: Tab; reason: string; devtools: boolean; asked: boolean }) {
  const driver = useDriverName(tab.driver) ?? "The agent";
  const { site, title } = useSite(tab);
  return (
    <RailItem variant="decision" label={WAITING_FOR_YOU}>
      <div data-slot="browser-rail-waiting" className={ROW}>
        <HandRaised aria-hidden className="size-icon-sm shrink-0 text-warning" />
        <span className="min-w-0 flex-1 truncate" title={title}>
          <span className="font-medium text-foreground">{driver}</span> waits in {site}: {reason}
        </span>
        {!devtools && (
          <Button size="xs" variant="ghost" onClick={() => handBack(tab.id, true, undefined, pauseNoteOf(tab.id))}>
            {asked ? "Hand back" : "Continue"}
          </Button>
        )}
        <Button size="xs" onClick={() => selectTab(session, tab.id)}>
          Open tab
        </Button>
      </div>
    </RailItem>
  );
}

function DrivenTab({ session, tab }: { session: string; tab: Tab }) {
  const held = useAgentHoldsAny([tab.id]);
  const doing = useAgentDoing(tab.id);
  const driver = useDriverName(tab.driver) ?? "The agent";
  const { site, title } = useSite(tab);
  return (
    <RailItem label={`${driver} is working in ${site}`} shown={held}>
      <div data-slot="browser-rail-driving" className={ROW}>
        <Globe aria-hidden className="size-icon-sm shrink-0 motion-safe:animate-pulse" />
        <span className="min-w-0 flex-1 truncate" title={title}>
          <span className="font-medium text-foreground">{driver}</span> is working in {site}
          {doing && ` · ${doing}…`}
        </span>
        <Button size="xs" variant="ghost" onClick={() => selectTab(session, tab.id)}>
          Watch
        </Button>
        <Button size="xs" variant="ghost" onClick={() => { takeOver(tab.id); selectTab(session, tab.id); }}>
          Take over
        </Button>
        <Button size="xs" variant="ghost" onClick={() => stopDriving(tab.id)}>
          Stop
        </Button>
      </div>
    </RailItem>
  );
}
