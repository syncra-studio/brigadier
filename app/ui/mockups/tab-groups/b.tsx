// Mockup B, "Compact stack": each group one tab-wide card in the strip, Vivaldi's stack, sheets peeking behind it, its
// name, count and its agents' dot. Clicked, its tabs slide down in a second row under the bar, one after another; again,
// the row slides up. The tab in front stays in front either way; nothing new opens.
import { type CSSProperties, type ReactNode, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/menu";
import { store } from "../../src/onboarding/api";
import { BUTTON, LOOK, TAB } from "../../src/shell/chat-tab";
import { ChevronDown, DotsHorizontal, Plus, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabView } from "./fake";

/** The one group whose row is open; the group in front's to start. */
const opened = store<string | null>("mockup");

function GroupItems({ strip, group }: { strip: Strip; group: Group }) {
  return (
    <>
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
    </>
  );
}

function Stack({ strip, group }: { strip: Strip; group: Group }) {
  const tabs = strip.members(group.id);
  const front = tabs.some((tab) => tab.id === strip.active);
  const open = opened.use() === group.id;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div data-session-tab data-active={front || undefined} data-open={open || undefined} data-activity={activityOf(tabs)} className={cx(TAB, LOOK(front || open), "tg-stack")} style={{ "--group": group.color } as CSSProperties} />}
      >
        <span aria-hidden className="tg-stack-sheets" />
        <button type="button" aria-expanded={open} aria-label={`${group.name}, ${countOf(tabs.length)}`} title={tabs.map((tab) => tab.title).join("\n")} onClick={() => opened.set(open ? null : group.id)} className={BUTTON}>
          <span aria-hidden className="tg-dot" />
          <span className="tab-title min-w-0 flex-1 text-start">{group.name}</span>
          <span key={tabs.length} className="tg-stack-count">
            {tabs.length}
          </span>
          <ChevronDown className="tg-stack-chevron size-icon-sm shrink-0" />
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <GroupItems strip={strip} group={group} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function Tabs({ strip }: { strip: Strip }) {
  return strip.tabs.map((tab, at): ReactNode => {
    const group = strip.groupOf(tab.id);
    if (!group) return <TabView key={tab.id} strip={strip} tab={tab} separator={strip.tabs[at + 1]?.id !== strip.active} />;
    return strip.tabs[at - 1]?.group !== group.id ? <Stack key={group.id} strip={strip} group={group} /> : null;
  });
}

/** The open group's tabs: a row under the bar that slides down, its tabs coming in one after another. It keeps the last
 *  group it showed while it slides up. */
function Under({ strip }: { strip: Strip }) {
  const id = opened.use();
  const [last, setLast] = useState(id);
  if (id && id !== last) setLast(id);
  const group = strip.groups.find((each) => each.id === (id ?? last));
  const tabs = group ? strip.members(group.id) : [];
  return (
    <div className="tg-row" data-open={(id && group) || undefined} style={group && ({ "--group": group.color } as CSSProperties)} inert={!id}>
      <div>
        {group && (
          <div key={group.id} className="tg-row-inner">
            <span className="tg-row-name">{group.name}</span>
            <div data-count={tabs.length + 1} data-groups={0} className="session-tab-list flex h-8 min-w-0 flex-1 items-center">
              {tabs.map((tab, at) => (
                <span key={tab.id} className="tg-row-tab contents" style={{ "--at": at } as CSSProperties}>
                  <TabView strip={strip} tab={tab} color={group.color} separator={tabs[at + 1]?.id !== strip.active} />
                </span>
              ))}
            </div>
            <TooltipIconButton look="bar" tooltip="New tab in group" onClick={() => strip.newTab(group.id)}>
              <Plus />
            </TooltipIconButton>
            <DropdownMenu>
              <DropdownMenuTrigger render={<TooltipIconButton look="bar" tooltip="Group" />}>
                <DotsHorizontal />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <GroupItems strip={strip} group={group} />
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
    </div>
  );
}

show({
  Tabs,
  Under,
  count: (strip) => strip.tabs.filter((tab) => !tab.group && !strip.closing.has(tab.id)).length + strip.groups.length,
  tips: [
    "Each group is one card in the strip, sheets behind it: its name, its count, a dot that breathes while its agents work.",
    "Click a card: its tabs slide down in a row under the bar. Click it again and the row slides up; the tab in front stays in front.",
    "Click the other card and the row swaps to its tabs. The row's + and menu: New tab in group, Ungroup, Close group.",
  ],
});
