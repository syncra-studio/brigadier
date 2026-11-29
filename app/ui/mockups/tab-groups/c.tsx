// Mockup C, "Side rail": the groups by name in a rail beside the page, as Safari's and Arc's, each with its count and
// its agents' activity, the open one's tabs listed under it; the strip shows Chat, the tabs in no group and the open
// group's tabs only, so one group's agents never crowd another's.
import { type CSSProperties, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator } from "../../src/components/menu";
import { NavList, NavRow } from "../../src/components/nav";
import { store } from "../../src/onboarding/api";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Plus, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabIcon, TabView } from "./fake";

/** The group the strip shows; null for all of them. */
const shown = store<string | null>("mockup");

function Tabs({ strip }: { strip: Strip }) {
  const id = shown.use();
  // Another group's tabs slide shut as the open one's slide out, so switching moves the strip, never jumps it.
  return strip.tabs.map((tab, at) => <TabView key={tab.id} strip={strip} tab={tab} color={strip.groupOf(tab.id)?.color} folded={Boolean(tab.group && id !== null && tab.group !== id)} separator={strip.tabs[at + 1]?.id !== strip.active} />);
}

function GroupRow({ strip, group }: { strip: Strip; group: Group }) {
  const tabs = strip.members(group.id);
  const open = shown.use() === group.id;
  const activity = activityOf(tabs);
  // Opening a group shows the tab of it last in front, else its first.
  const [last, setLast] = useState(tabs[0]?.id);
  const front = tabs.find((tab) => tab.id === strip.active);
  if (front && front.id !== last) setLast(front.id);
  const pick = () => {
    shown.set(group.id);
    if (!front) strip.select(tabs.find((tab) => tab.id === last)?.id ?? tabs[0]!.id);
  };
  return (
    <li style={{ "--group": group.color } as CSSProperties}>
      <ContextMenu>
        <ContextMenuTrigger render={<div />}>
          <Tooltip>
            <TooltipTrigger delay={400} render={<NavRow data-open={open || undefined} data-activity={activity} onClick={pick} className="tg-rail-group" />}>
              <span aria-hidden className="tg-rail-swatch">
                <span className="tg-dot" />
              </span>
              <span className="min-w-0 flex-1 truncate">{group.name}</span>
              {activity === "waiting" && <span className="text-xs font-medium text-warning">Your turn</span>}
              <span key={tabs.length} className="tg-rail-count">
                {tabs.length}
              </span>
            </TooltipTrigger>
            {!open && (
              <TooltipContent side="right" align="start" className="flex-col items-start text-start">
                <span className="font-medium">
                  {group.name} ({countOf(tabs.length)})
                </span>
                <ul className="w-full list-inside list-disc text-muted-foreground">
                  {tabs.map((tab) => (
                    <li key={tab.id} className="truncate">
                      {tab.title}
                    </li>
                  ))}
                </ul>
              </TooltipContent>
            )}
          </Tooltip>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <DropdownMenuItem onClick={() => strip.newTab(group.id)}>
            <Plus />
            New tab in group
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem inset onClick={() => strip.ungroup(group.id)}>
            Ungroup
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => strip.closeGroup(group.id)}>
            <X />
            Close group
          </DropdownMenuItem>
        </ContextMenuContent>
      </ContextMenu>
      {/* Its tabs under it, their room opening and shutting as it opens and closes. */}
      <div className="tg-rail-tabs" data-open={open || undefined} inert={!open}>
        <NavList className="ms-4 mt-px border-s-2 border-(--group) ps-1">
          {tabs.map((tab) => (
            <li key={tab.id}>
              <NavRow data-active={tab.id === strip.active || undefined} onClick={() => strip.select(tab.id)} className="text-label">
                <TabIcon tab={tab} />
                <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                {tab.who && tab.activity === "working" && <span className="text-xs text-muted-foreground">{tab.who}</span>}
              </NavRow>
            </li>
          ))}
          <li>
            <NavRow onClick={() => strip.newTab(group.id)} className="text-label text-muted-foreground">
              <Plus />
              New tab in group
            </NavRow>
          </li>
        </NavList>
      </div>
    </li>
  );
}

function Rail({ strip }: { strip: Strip }) {
  const id = shown.use();
  const loose = strip.tabs.filter((tab) => !tab.group).length;
  return (
    <nav aria-label="Tab groups" className="flex w-60 shrink-0 flex-col gap-1 border-e border-border px-2 py-2">
      <div className="px-2 pb-1 text-xs font-medium text-muted-foreground">Groups</div>
      <NavList>
        <li>
          <NavRow data-active={id === null || undefined} onClick={() => shown.set(null)}>
            <span className="min-w-0 flex-1 truncate">All tabs</span>
            <span className="text-xs text-muted-foreground tabular-nums">{strip.tabs.length}</span>
          </NavRow>
        </li>
        {strip.groups.map((group) => (
          <GroupRow key={group.id} strip={strip} group={group} />
        ))}
      </NavList>
      <div className="mt-auto px-2 text-xs text-faint-foreground">{countOf(loose)} in no group stay in the strip</div>
    </nav>
  );
}

show({
  Tabs,
  Rail,
  // Called on each of the frame's renders, so it can follow the rail's pick.
  count: (strip) => {
    const open = shown.use();
    return strip.tabs.filter((tab) => !strip.closing.has(tab.id) && (!tab.group || [null, tab.group].includes(open))).length;
  },
  tips: [
    "The rail names each group with its count and a dot that breathes while its agents work; the open one's tabs slide open under it.",
    "Pick another group: its tabs slide out in the strip as the last one's slide shut. Chat and the tabs in no group stay. All tabs shows every group's.",
    "Hover a closed group for its tabs; right-click for New tab in group, Ungroup, Close group.",
  ],
});
