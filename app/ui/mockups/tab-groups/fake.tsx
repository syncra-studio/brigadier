// Mockup only: the app's tab bar on fake tabs, its groups (an agent's, a mockup's) drawn in a variant's look. A group
// here is its own object with an id, as the redesign would make it, not a run of tabs one agent drives.
import { type CSSProperties, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { SidebarPanel, SidebarProvider } from "../../src/components/sidebar";
import { TitlebarTips } from "../../src/components/tooltip";
import { BUTTON, CLOSE, LOOK, TAB, TITLE, TITLE_CLOSABLE } from "../../src/shell/chat-tab";
import { ArrowLeft, ArrowRight, Chat, ComposeEditSquare, FileCode, Globe, Plus, PullRequestOpen, Sidebar, X } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";

/** What a group's agent is doing on a tab: working it (the agent's cursor), waiting on the user, failed, or done. */
export type Activity = "working" | "waiting" | "failed" | "done";
export type Tab = { id: string; title: string; site: string; group?: string; who?: string; activity?: Activity; kind?: "file" | "pr" };
export type Group = { id: string; name: string; color: string };

const GROUPS: Group[] = [
  { id: "mockup", name: "Tab groups mockup", color: "var(--color-tile-violet)" },
  { id: "brigadier", name: "Brigadier", color: "var(--color-tile-tangerine)" },
  { id: "relay", name: "Relay fix", color: "var(--color-tile-mint)" },
];
const TABS: Tab[] = [
  { id: "pr", title: "#412 Tab groups", site: "github.com", kind: "pr" },
  { id: "a", title: "A · Inline chips", site: "localhost:5391", group: "mockup", who: "Variant A", activity: "working" },
  { id: "b", title: "B · Compact stack", site: "localhost:5391", group: "mockup", who: "Variant B", activity: "waiting" },
  { id: "c", title: "C · Side rail", site: "localhost:5391", group: "mockup", who: "Variant C", activity: "done" },
  { id: "chrome", title: "Organize tabs with tab groups", site: "support.google.com", group: "brigadier", who: "Brigadier", activity: "done" },
  { id: "firefox", title: "Use tab groups in Firefox", site: "support.mozilla.org", group: "brigadier", who: "Brigadier", activity: "working" },
  { id: "relay", title: "Relay status", site: "status.brigadier.sh", group: "relay", who: "Relay worker", activity: "failed" },
  { id: "file", title: "tab-bar.tsx", site: "", kind: "file" },
];
const SITES = ["vivaldi.com", "arc.net", "developer.apple.com"];

/** The strip's state, as the redesign's: groups by id, each folded or not, an agent's new tab always inside its group. */
export function useStrip() {
  const [tabs, setTabs] = useState(TABS);
  const [groups, setGroups] = useState(GROUPS);
  const [active, setActive] = useState("a");
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set(["brigadier"]));
  const [opened, setOpened] = useState(0);
  const members = (group: string) => tabs.filter((tab) => tab.group === group);
  const groupOf = (id: string) => groups.find((group) => group.id === tabs.find((tab) => tab.id === id)?.group);
  // Closing the tab in front shows its neighbour, else Chat.
  const [closing, setClosing] = useState<ReadonlySet<string>>(new Set());
  // A closed tab slides shut first, as the app's (CLOSING_MS); the one in front passes to its neighbour, else Chat.
  const close = (ids: string[]) => {
    const left = tabs.filter((tab) => !ids.includes(tab.id));
    if (ids.includes(active)) {
      const at = tabs.findIndex((tab) => tab.id === active);
      setActive(left[Math.min(at, left.length - 1)]?.id ?? "chat");
    }
    setClosing((now) => new Set([...now, ...ids]));
    setTimeout(() => {
      setTabs((now) => now.filter((tab) => !ids.includes(tab.id)));
      setClosing((now) => new Set([...now].filter((id) => !ids.includes(id))));
    }, 200);
  };
  return {
    tabs,
    closing,
    // The tabs the strip shows, for their widths: a folded group's but the one in front are hidden.
    shown: tabs.filter((tab) => !closing.has(tab.id) && (!tab.group || !folded.has(tab.group) || tab.id === active)).length,
    groups: groups.filter((group) => members(group.id).length > 0),
    active,
    folded,
    members,
    groupOf,
    select: setActive,
    // Folding keeps the tab in front where it is, as Firefox's: no new tab, no jump.
    fold: (group: string) => setFolded((now) => (now.has(group) ? new Set([...now].filter((each) => each !== group)) : new Set([...now, group]))),
    close: (id: string) => close([id]),
    closeGroup: (group: string) => close(members(group).map((tab) => tab.id)),
    ungroup: (group: string) => setTabs((now) => now.map((tab) => (tab.group === group ? { ...tab, group: undefined, who: undefined, activity: undefined } : tab))),
    rename: (group: string, name: string) => setGroups((now) => now.map((each) => (each.id === group ? { ...each, name } : each))),
    // In the group, after its last tab, folded or not: never at the strip's end.
    newTab: (group: string, by?: string) => {
      const id = `new-${opened}`;
      const site = SITES[opened % SITES.length]!;
      setOpened(opened + 1);
      setTabs((now) => {
        const at = now.findLastIndex((tab) => tab.group === group) + 1;
        const tab: Tab = { id, title: site, site, group, who: by, activity: by ? "working" : undefined };
        // The agent moves on to it: its other tab it worked is done.
        const rest = now.map((each) => (by && each.who === by && each.activity === "working" ? { ...each, activity: "done" as const } : each));
        return [...rest.slice(0, at), tab, ...rest.slice(at)];
      });
      if (!by) setActive(id);
    },
  };
}
export type Strip = ReturnType<typeof useStrip>;

/** A group's activity at a glance, what needs the user first: failed, else waiting, else working, else none. */
export const activityOf = (tabs: readonly Tab[]): Activity | undefined => (["failed", "waiting", "working"] as const).find((each) => tabs.some((tab) => tab.activity === each));
export const countOf = (n: number) => `${n} ${n === 1 ? "tab" : "tabs"}`;

/** The agent's orange cursor, as the app's tab icon while an agent holds it (browser-tab-icon[data-agent]). */
export const AgentCursor = () => (
  <span data-slot="browser-tab-icon" data-agent aria-hidden className="browser-tab-icon">
    <svg viewBox="0 0 20 22">
      <path d="M2 1.5 L2 17.5 L6.4 13.6 L9.3 20 L12.2 18.7 L9.4 12.4 L15.4 12.2 Z" />
    </svg>
  </span>
);

export function TabIcon({ tab }: { tab: Tab }) {
  if (tab.activity === "working") return <AgentCursor />;
  if (tab.kind === "file") return <FileCode className="size-icon-md shrink-0" />;
  if (tab.kind === "pr") return <PullRequestOpen className="size-icon-md shrink-0" />;
  return <Globe className="size-icon-md shrink-0" />;
}

/** One tab, the app's own look: icon, title, "Your turn" while its agent waits, ×. `color`: its group's line under it
 *  and a tint of it in its fill; `folded`, it shrinks out as a closed tab does, and grows back. */
export function TabView({ strip, tab, color, separator, folded = false }: { strip: Strip; tab: Tab; color?: string | undefined; separator?: boolean; folded?: boolean }) {
  const selected = tab.id === strip.active;
  const gone = folded || strip.closing.has(tab.id);
  return (
    <div
      data-session-tab
      data-tab-id={tab.id}
      data-active={selected || undefined}
      data-fresh={tab.id.startsWith("new-") || undefined}
      data-separator={(separator && !selected) || undefined}
      data-group={color ? "" : undefined}
      data-folded={gone || undefined}
      aria-hidden={gone || undefined}
      inert={gone}
      style={color ? ({ "--group": color } as CSSProperties) : undefined}
      className={cx(TAB, LOOK(selected))}
    >
      <button type="button" role="tab" aria-selected={selected} title={tab.title} onClick={() => strip.select(tab.id)} className={BUTTON}>
        {/* Waiting on the user: an amber dot on its icon, the tab's title kept whole. */}
        <span className="relative flex shrink-0" title={tab.activity === "waiting" ? "Your turn" : tab.activity === "failed" ? "Failed" : undefined}>
          <TabIcon tab={tab} />
          {(tab.activity === "waiting" || tab.activity === "failed") && <span aria-label={tab.activity === "waiting" ? "Your turn" : "Failed"} data-failed={tab.activity === "failed" || undefined} className="tg-waiting" />}
        </span>
        <span className={cx(TITLE, TITLE_CLOSABLE)}>{tab.title}</span>
      </button>
      <button type="button" aria-label={`Close ${tab.title} tab`} onClick={() => strip.close(tab.id)} className={CLOSE}>
        <X className="size-icon-sm" />
      </button>
    </div>
  );
}

export function ChatTabView({ strip }: { strip: Strip }) {
  const selected = strip.active === "chat";
  return (
    <div data-session-tab data-tab-id="chat" data-active={selected || undefined} className={cx(TAB, LOOK(selected))}>
      <button type="button" role="tab" aria-selected={selected} onClick={() => strip.select("chat")} className={BUTTON}>
        <Chat className="size-icon-md shrink-0" />
        <span className={TITLE}>We have a few issues</span>
      </button>
    </div>
  );
}

/** The page under the strip: the tab in front, and what to try in this variant. */
function Page({ strip, tips }: { strip: Strip; tips: string[] }) {
  const tab = strip.tabs.find((each) => each.id === strip.active);
  const group = strip.groupOf(strip.active);
  const play = (id: string) => strip.newTab(id, strip.members(id)[0]?.who ?? "Brigadier");
  return (
    <div className="m-auto flex max-w-120 flex-col items-center gap-2 text-center">
      <div className="text-lg font-medium">{tab?.title ?? "We have a few issues"}</div>
      <div className="text-sm text-muted-foreground">
        {tab ? (group ? `In ${group.name}${tab.who ? `, ${tab.who} driving` : ""}` : tab.site || "Not in a group") : "The chat"}
      </div>
      <ul className="mt-4 list-inside list-disc text-start text-xs text-faint-foreground">
        {tips.map((tip) => (
          <li key={tip}>{tip}</li>
        ))}
      </ul>
      <div className="mt-2 flex gap-2">
        {strip.groups.map((each) => (
          <button key={each.id} type="button" className="cursor-pointer rounded-capsule border border-border px-3 py-1 text-xs hover:bg-fill" onClick={() => play(each.id)}>
            An agent opens a tab in {each.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Draws a variant: `Tabs` its tabs after Chat, `count` how many show, for their widths; `Under` a row below the bar (B's); `Rail` beside the page (C's). */
export function show({ Tabs, Under, Rail, tips, count = (strip) => strip.shown }: { Tabs: (props: { strip: Strip }) => ReactNode; Under?: (props: { strip: Strip }) => ReactNode; Rail?: (props: { strip: Strip }) => ReactNode; tips: string[]; count?: (strip: Strip) => number }) {
  function Frame() {
    const strip = useStrip();
    return (
      <div className="fixed inset-0 select-none">
        <SidebarProvider open onOpenChange={() => {}}>
          <SidebarPanel>
            <NavHeader title="Brigadier" />
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
              <NavList>
                <li>
                  <NavRow>
                    <ComposeEditSquare />
                    New chat
                  </NavRow>
                </li>
                <li>
                  <NavRow>
                    <StickyNote />
                    Notes
                  </NavRow>
                </li>
              </NavList>
              <NavSection title="brigadier">
                <NavList>
                  <li>
                    <NavRow aria-current="page">We have a few issues</NavRow>
                  </li>
                  <li>
                    <NavRow>Relay timeouts</NavRow>
                  </li>
                </NavList>
              </NavSection>
            </div>
          </SidebarPanel>
          <div className="main-surface relative flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">
            {Under && <Under strip={strip} />}
            <div className="flex min-h-0 flex-1">
              {Rail && <Rail strip={strip} />}
              <Page strip={strip} tips={tips} />
            </div>
          </div>
          <header data-slot="session-tabs" data-settled data-ruled className="app-drag titlebar-clear session-tab-bar fixed start-0 end-2 top-0 flex h-tab-bar items-center gap-2">
            <div className="@container flex min-w-0 flex-1 items-center gap-2 self-stretch">
              <div role="tablist" aria-label="Tabs" data-count={count(strip) + 1} data-groups={strip.groups.length} className="session-tab-list app-no-drag flex h-8 min-w-0 items-center">
                <ChatTabView strip={strip} />
                <div className="tab-scroll scroll-edge-fade-x hide-scrollbar flex min-w-0 items-center self-stretch overflow-x-auto">
                  <Tabs strip={strip} />
                </div>
              </div>
              <TooltipIconButton look="bar" tooltip="New tab" className="app-no-drag session-tab-new">
                <Plus />
              </TooltipIconButton>
            </div>
          </header>
          <div className="titlebar-nav app-no-drag fixed z-20 flex items-center gap-0.5">
            <TitlebarTips>
              <TooltipIconButton look="strip" tooltip="Back">
                <ArrowLeft />
              </TooltipIconButton>
              <TooltipIconButton look="strip" tooltip="Forward">
                <ArrowRight />
              </TooltipIconButton>
              <TooltipIconButton look="strip" tip={false} tooltip="Hide sidebar">
                <Sidebar />
              </TooltipIconButton>
            </TitlebarTips>
          </div>
        </SidebarProvider>
      </div>
    );
  }
  createRoot(document.getElementById("root")!).render(<Frame />);
}
