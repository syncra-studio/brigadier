// Mockup B, "Compact stack": each group one tab-wide stacked card in the strip, Vivaldi's stack, showing the tab of its
// in front (or its name), its count and its agents' activity; clicked, its tabs open in a second row under the bar.
import { type CSSProperties, Fragment, type ReactNode } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/menu";
import { store } from "../../src/onboarding/api";
import { BUTTON, LOOK, TAB, TITLE } from "../../src/shell/chat-tab";
import { ChevronDown, DotsHorizontal, Plus, Spinner, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabIcon, TabView } from "./fake";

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
  const front = tabs.find((tab) => tab.id === strip.active);
  const open = opened.use() === group.id;
  const activity = activityOf(tabs);
  const shown = front ?? tabs.find((tab) => tab.activity === "working") ?? tabs[0]!;
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={<div data-session-tab data-active={front ? "" : undefined} data-open={open || undefined} className={cx(TAB, LOOK(Boolean(front)), "group-stack")} style={{ "--group": group.color } as CSSProperties} />}
      >
        <button type="button" aria-expanded={open} aria-label={`${group.name}, ${countOf(tabs.length)}`} title={tabs.map((tab) => tab.title).join("\n")} onClick={() => opened.set(open ? null : group.id)} className={BUTTON}>
          {activity === "working" ? <Spinner className="size-icon-md shrink-0 text-(--group)" /> : <TabIcon tab={shown} />}
          <span className={cx(TITLE, "flex flex-col leading-tight")}>
            <span className="group-stack-name">{group.name}</span>
            <span className="truncate">{front?.title ?? (activity === "waiting" ? "Your turn" : countOf(tabs.length))}</span>
          </span>
          <span className="group-stack-count">{tabs.length}</span>
          <ChevronDown className={cx("size-icon-sm shrink-0 transition-transform", open && "rotate-180")} />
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
    return strip.tabs[at - 1]?.group !== group.id ? (
      <Fragment key={group.id}>
        <Stack strip={strip} group={group} />
      </Fragment>
    ) : null;
  });
}

/** The open group's tabs, a second row under the bar in its colour, with its own "+" and menu. */
function Under({ strip }: { strip: Strip }) {
  const id = opened.use();
  const group = strip.groups.find((each) => each.id === id);
  if (!group) return null;
  const tabs = strip.members(group.id);
  return (
    <div className="group-row" style={{ "--group": group.color } as CSSProperties}>
      <span className="group-row-name">{group.name}</span>
      <div data-count={tabs.length + 1} data-groups={0} className="session-tab-list flex h-8 min-w-0 items-center">
        {tabs.map((tab, at) => (
          <TabView key={tab.id} strip={strip} tab={tab} separator={tabs[at + 1]?.id !== strip.active} />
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
  );
}

show({
  Tabs,
  Under,
  tips: [
    "Each group is one card in the strip: its name, the tab of it in front, its count, a spinner while an agent works.",
    "Click a card to open its tabs in a second row under the bar; click it again to close the row. The tab in front stays in front.",
    "The row has its own + and menu: New tab in group, Ungroup, Close group. An agent's new tab lands in its group's row.",
  ],
});
