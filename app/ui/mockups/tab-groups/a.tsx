// Mockup A, "Inline chips": Chrome's group chip before its tabs and a line in its colour under them. Folding slides its
// tabs shut into the chip, which then shows how many it holds; the tab in front stays out beside it, as Firefox's, and
// nothing new opens. A dot on the chip breathes while its agents work.
import { type CSSProperties, Fragment, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { DropdownMenuItem, DropdownMenuSeparator } from "../../src/components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Pencil, Plus, X } from "../../src/icons";
import { activityOf, countOf, type Group, show, type Strip, TabView } from "./fake";

function Chip({ strip, group }: { strip: Strip; group: Group }) {
  const tabs = strip.members(group.id);
  const folded = strip.folded.has(group.id);
  const hidden = tabs.filter((tab) => tab.id !== strip.active).length;
  const [renaming, setRenaming] = useState(false);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<span className="contents" />}>
        <Tooltip>
          <TooltipTrigger
            delay={400}
            render={
              <button
                type="button"
                aria-expanded={!folded}
                aria-label={`${group.name}, ${countOf(tabs.length)}`}
                data-activity={activityOf(tabs)}
                data-joined={!folded || tabs.some((tab) => tab.id === strip.active) || undefined}
                data-closing={tabs.every((tab) => strip.closing.has(tab.id)) || undefined}
                onClick={() => strip.fold(group.id)}
                onDoubleClick={() => setRenaming(true)}
                className="tg-chip app-no-drag"
                style={{ "--group": group.color } as CSSProperties}
              />
            }
          >
            <span className="tg-chip-face">
              <span aria-hidden className="tg-chip-dot" />
              {renaming ? (
                <input
                  autoFocus
                  defaultValue={group.name}
                  size={Math.max(group.name.length, 4)}
                  className="min-w-0 bg-transparent outline-none"
                  onClick={(event) => event.stopPropagation()}
                  onBlur={(event) => {
                    strip.rename(group.id, event.currentTarget.value.trim() || group.name);
                    setRenaming(false);
                  }}
                  onKeyDown={(event) => (event.key === "Enter" || event.key === "Escape") && event.currentTarget.blur()}
                />
              ) : (
                <span className="tg-chip-name">{group.name}</span>
              )}
              {/* Folded, how many it holds out of sight slides in. */}
              <span className="tg-chip-more" data-shown={(folded && hidden > 0) || undefined}>
                <span key={hidden}>+{hidden}</span>
              </span>
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" align="start" className="flex-col items-start gap-1 text-start">
            <span className="font-medium">
              {group.name} · {countOf(tabs.length)}
            </span>
            {tabs.map((tab) => (
              <span key={tab.id} className="flex w-full items-center gap-2 text-muted-foreground">
                <span className="min-w-0 flex-1 truncate">{tab.title}</span>
                {tab.activity === "working" && <span className="text-foreground">{tab.who} working</span>}
                {tab.activity === "waiting" && <span className="text-warning">Your turn</span>}
                {tab.activity === "failed" && <span className="text-destructive">Failed</span>}
              </span>
            ))}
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
          Rename group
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
    return (
      <Fragment key={tab.id}>
        {leads && <Chip strip={strip} group={group} />}
        <TabView strip={strip} tab={tab} color={group?.color} folded={Boolean(group && strip.folded.has(group.id) && tab.id !== strip.active)} separator={strip.tabs[at + 1]?.id !== strip.active} />
      </Fragment>
    );
  });
}

show({
  Tabs,
  tips: [
    "Click a chip: its tabs slide shut into it and it shows how many it holds. The tab in front stays out beside it; nothing new opens.",
    "Click it again and they slide back out. A dot on the chip breathes while its agents work.",
    "Hover a chip for its tabs and who works them; right-click for New tab in group, Rename, Ungroup, Close group.",
    "An agent's new tab grows in at the end of its group, folded or not.",
  ],
});
