// Mockup A, "Inline chips": Chrome's group chip before its tabs, with the group's name, count and its agents' activity;
// a line in its colour under its tabs; folded, it keeps the tab in front beside it, as Firefox's.
import { type CSSProperties, Fragment, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator } from "../../src/components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Pencil, Plus, Spinner, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabView } from "./fake";

function Chip({ strip, group }: { strip: Strip; group: Group }) {
  const tabs = strip.members(group.id);
  const folded = strip.folded.has(group.id);
  const activity = activityOf(tabs);
  const [renaming, setRenaming] = useState(false);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span className="contents" />}>
        <Tooltip>
          <TooltipTrigger
            delay={250}
            render={<button type="button" aria-expanded={!folded} aria-label={`${group.name}, ${countOf(tabs.length)}`} onClick={() => strip.fold(group.id)} onDoubleClick={() => setRenaming(true)} className="browser-tab-group group-chip app-no-drag" style={{ "--color-agent-group": group.color } as CSSProperties} />}
          >
            <span>
              {activity === "working" && <Spinner className="size-3 shrink-0" />}
              {activity === "waiting" && <span aria-label="Waiting on you" className="size-1.5 shrink-0 rounded-full bg-warning" />}
              {renaming ? (
                <input
                  autoFocus
                  defaultValue={group.name}
                  className="w-24 bg-transparent outline-none"
                  onClick={(event) => event.stopPropagation()}
                  onBlur={(event) => {
                    strip.rename(group.id, event.currentTarget.value || group.name);
                    setRenaming(false);
                  }}
                  onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
                />
              ) : (
                <span className="min-w-0 truncate">{group.name}</span>
              )}
              <span className="group-chip-count">{tabs.length}</span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="flex-col items-start text-start">
            <span className="font-medium">
              {group.name} ({countOf(tabs.length)})
            </span>
            <ul className="w-full list-inside list-disc text-muted-foreground">
              {tabs.map((tab) => (
                <li key={tab.id} className="truncate">
                  {tab.title}
                  {tab.activity === "working" ? ` · ${tab.who} working` : tab.activity === "waiting" ? " · your turn" : ""}
                </li>
              ))}
            </ul>
          </TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <DropdownMenuItem onClick={() => strip.newTab(group.id)}>
          <Plus />
          New tab in group
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => setRenaming(true)}>
          <Pencil />
          Rename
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
  );
}

function Tabs({ strip }: { strip: Strip }) {
  return strip.tabs.map((tab, at) => {
    const group = strip.groupOf(tab.id);
    const leads = group && strip.tabs[at - 1]?.group !== group.id;
    // Folded, its tabs hide but the one in front.
    const hidden = group && strip.folded.has(group.id) && tab.id !== strip.active;
    return (
      <Fragment key={tab.id}>
        {leads && <Chip strip={strip} group={group} />}
        {!hidden && <TabView strip={strip} tab={tab} color={group?.color} separator={strip.tabs[at + 1]?.id !== strip.active} />}
      </Fragment>
    );
  });
}

show({
  Tabs,
  tips: [
    "Click a chip to fold its group: the tab in front stays beside it, nothing new opens.",
    "Hover a chip for its tabs and who works them; right-click for New tab in group, Rename, Ungroup, Close group.",
    "Double-click a chip to rename it. An agent's new tab lands inside its group, even folded.",
  ],
});
