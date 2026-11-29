// Mockup B, "Compact stack": each group one tab in the strip, Vivaldi's stack, as the strip's other tabs in every way
// but its fill in its colour (no two alike in a session) and its agents' state where the icon goes: a spinner while one
// works, a dot when one needs the user, a red one when one failed. In front, its tabs slide down in a second row.
import { type CSSProperties, type ReactNode, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { ConfirmDialog } from "../../src/components/confirm-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/menu";
import { store } from "../../src/onboarding/api";
import { BUTTON, CLOSE, LOOK, TAB, TITLE, TITLE_CLOSABLE } from "../../src/shell/chat-tab";
import { DotsHorizontal, Plus, Spinner, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabIcon, TabView } from "./fake";

/** The group whose close asks first: its × and its menus' Close group. */
const asking = store<string | null>(null);

function CloseGroupDialog({ strip }: { strip: Strip }) {
  const id = asking.use();
  const group = strip.groups.find((each) => each.id === id);
  const count = group ? strip.members(group.id).length : 0;
  return (
    <ConfirmDialog
      open={Boolean(group)}
      onOpenChange={(open) => !open && asking.set(null)}
      title={group ? `Close ${group.name}?` : null}
      description={`Its ${countOf(count)} close${count === 1 ? "s" : ""}.`}
      confirm="Close"
      destructive
      onConfirm={() => {
        if (id) strip.closeGroup(id);
        asking.set(null);
      }}
    />
  );
}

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
      <DropdownMenuItem onClick={() => asking.set(group.id)}>
        <X />
        Close group…
      </DropdownMenuItem>
    </>
  );
}

/** A group as one tab, as the strip's others in every way (width, front and back, ×, its rule), only its fill in its
 *  colour, faint in back and plain in front, and its agents' state where the icon goes. */
function Stack({ strip, group, separator }: { strip: Strip; group: Group; separator: boolean }) {
  const tabs = strip.members(group.id);
  const selected = tabs.some((tab) => tab.id === strip.active);
  // Picked, it brings back the tab of it last in front, else its first.
  const [last, setLast] = useState(tabs[0]?.id);
  if (selected && strip.active !== last) setLast(strip.active);
  const activity = activityOf(tabs);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            data-session-tab
            data-active={selected || undefined}
            data-separator={(separator && !selected) || undefined}
            data-closing={tabs.every((tab) => strip.closing.has(tab.id)) || undefined}
            className={cx(TAB, LOOK(selected), "tg-stack")}
            style={{ "--group": group.color } as CSSProperties}
          />
        }
      >
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          aria-label={`${group.name}, ${countOf(tabs.length)}`}
          title={tabs.map((tab) => tab.title).join("\n")}
          onClick={() => strip.select(tabs.find((tab) => tab.id === last)?.id ?? tabs[0]!.id)}
          className={BUTTON}
        >
          {activity === "working" ? (
            <Spinner className="size-icon-md shrink-0" />
          ) : (
            <span className="relative flex shrink-0">
              <TabIcon
                tab={{
                  ...(tabs.find((tab) => tab.id === last) ?? tabs[0]!),
                  activity: undefined,
                }}
              />
              {activity && <span aria-label={activity === "failed" ? "Failed" : "Needs you"} data-failed={activity === "failed" || undefined} className="tg-waiting" />}
            </span>
          )}
          <span className={cx(TITLE, TITLE_CLOSABLE)}>{group.name}</span>
        </button>
        <button type="button" aria-label={`Close ${group.name}`} onClick={() => asking.set(group.id)} className={CLOSE}>
          <X className="size-icon-sm" />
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
    if (strip.tabs[at - 1]?.group === group.id) return null;
    const next = strip.tabs.slice(at).find((each) => each.group !== group.id);
    return <Stack key={group.id} strip={strip} group={group} separator={!next || (next.id !== strip.active && strip.groupOf(next.id)?.id !== strip.groupOf(strip.active)?.id)} />;
  });
}

/** The group in front's tabs: a row under the bar that slides down, its tabs coming in one after another. It keeps the
 *  last group it showed while it slides up. */
function Under({ strip }: { strip: Strip }) {
  const id = strip.groupOf(strip.active)?.id ?? null;
  const [last, setLast] = useState(id);
  if (id && id !== last) setLast(id);
  const group = strip.groups.find((each) => each.id === (id ?? last));
  const tabs = group ? strip.members(group.id) : [];
  return (
    <>
      <CloseGroupDialog strip={strip} />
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
    </>
  );
}

show({
  Tabs,
  Under,
  count: (strip) => strip.tabs.filter((tab) => !tab.group && !strip.closing.has(tab.id)).length + strip.groups.length,
  tips: [
    "Each group is one tab, as the others: same width, front and back, × and rule. Only its fill is its colour, faint in back, plain in front.",
    "A spinner while its agents work, an amber dot when one needs you, a red dot when one failed. No two groups in a session share a colour.",
    "Its × (on hover, as any tab's) asks before it closes the group's tabs. Click it as any tab: its tabs slide down in a row under the bar, the one last in front picked. Pick a tab outside it and the row slides up.",
  ],
});
