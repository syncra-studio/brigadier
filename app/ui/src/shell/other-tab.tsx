import { cloneElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useState } from "react";

import { shownAddress } from "../browser/address";
import { useBrowserPage } from "../browser/pages";
import { TabProfileDot } from "../browser/profile-mark";
import { BrowserTabIcon, BrowserYourTurn } from "../browser/tab-icon";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { useDaemon } from "../daemon";
import { Pin, X } from "../icons";
import { FileIcon } from "../icons/file-types";
import { boardTabTitle, featureId } from "../../../shared/board";
import { useBoardOf, useViewOf } from "../mockup/board";
import { BoardTabMark } from "../mockup/board-card";
import { useScheduled } from "../scheduled/store";
import { PinMenuItem } from "../sidebar/pin-menu";
import type { Place } from "../../../shared/pins";
import { SCHEDULE_WORDS } from "../../../shared/scheduled";
import { tabName } from "../../../shared/tabs";
import { BUTTON, CLOSE, LOOK, noAutoscroll, TAB, TabMenuItems, TITLE } from "./chat-tab";
import { useNoteEmoji, useNoteProject, useNoteTitle } from "./note-tab";
import { endOf } from "./tab-drag";
import { TabGroupItems } from "./tab-group";
import { groupOf, HOME, justOpened, keepTab, selectTab, type Tab, type TabGroup, TAB_KINDS, useTabsProject } from "./tab-store";

export { tabName };

export function TabIcon({ owner, tab }: { owner: string; tab: Tab }) {
  if (tab.kind === "browser") return <span className="relative flex shrink-0"><BrowserTabIcon tabId={tab.id} /><TabProfileDot owner={owner} tab={tab} /></span>;
  if ((tab.kind === "file" || tab.kind === "attachment") && tab.target !== undefined) return <FileIcon name={tabName(tab)} />;
  const Icon = TAB_KINDS[tab.kind].icon;
  return <Icon className="size-icon-md shrink-0" />;
}

/** A tab's face: its fill, rule and slides, its icon, title and ×. `menu`, its right-click menu; `classes`, another bar's look for its parts. */
export function TabFace({ id, name, label, icon, after, selected, classes, separator, closing, fresh, onFresh, italic, folded, color, group, sortRef, handleRef, onSelect, onClose, onDoubleClick, onKeyDown, menu }: { id: string; name: string; label?: string | undefined; icon: ReactNode; after?: ReactNode; selected: boolean; classes?: { tab: string; button: string; title: string; close?: string }; separator: boolean; closing: boolean; fresh: boolean; onFresh: () => void; italic?: boolean; folded?: boolean; color?: string | undefined; group?: string | undefined; sortRef?: Ref<HTMLDivElement>; handleRef?: Ref<HTMLButtonElement>; onSelect: () => void; onClose: () => void; onDoubleClick?: () => void; onKeyDown?: (event: ReactKeyboardEvent) => void; menu?: ReactNode }) {
  const shell = (
    <div
      ref={sortRef}
      data-session-tab
      data-tab-id={id}
      data-fresh={fresh || undefined}
      onTransitionEnd={(event) => event.target === event.currentTarget && onFresh()}
      data-separator={separator || undefined}
      data-closing={closing || undefined}
      data-group-color={color}
      data-end={group && endOf(group)}
      data-folded={folded || undefined}
      aria-hidden={closing || folded || undefined}
      inert={closing || folded}
      data-active={selected || undefined}
      className={classes?.tab ?? cx(TAB, LOOK(selected))}
    />
  );
  const face = (
    <>
      <button
        ref={handleRef}
        type="button"
        role="tab"
        aria-selected={selected}
        aria-label={label ?? name}
        tabIndex={selected ? 0 : -1}
        title={label ?? name}
        onMouseDown={noAutoscroll}
        onMouseUp={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          onClose();
        }}
        onClick={onSelect}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        className={classes?.button ?? BUTTON}
      >
        {icon}
        <span className={classes?.title ?? cx(TITLE, italic && "italic")}>{name}</span>
        {after}
      </button>
      <button type="button" data-slot="tab-close" aria-label={`Close ${name} tab`} onClick={onClose} className={classes?.close ?? CLOSE}>
        <X className="size-icon-sm" />
      </button>
    </>
  );
  if (!menu) return cloneElement(shell, {}, face);
  return (
    <ContextMenu>
      <ContextMenuTrigger render={shell}>{face}</ContextMenuTrigger>
      <ContextMenuContent>{menu}</ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * A tab it opened: the kind's icon, its name and ×. Its button is the drag handle (tab-drag.tsx); Alt+←/→ moves it from the keyboard.
 * In an agent's `group`, on its outline; folded, it shrinks away (tab-bar.tsx's GroupChip).
 */
export function OtherTab({ owner, tab, onStep, selected, separator, closing, entering, order, onClose, group }: { owner: string; tab: Tab; onStep: (forward: boolean) => void; selected: boolean; separator: boolean; closing: boolean; entering: boolean; order: string[]; onClose: () => void; group?: TabGroup | undefined }) {
  const folded = Boolean(group?.folded);
  // It grows in once: a node moved in the DOM (a drag, a drop) would otherwise replay it [D432].
  const [fresh, setFresh] = useState(() => justOpened(tab.id) || entering);
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  const noteEmoji = useNoteEmoji(tab.kind === "note" ? (tab.target ?? "") : "");
  const knownNoteProject = useNoteProject(tab.kind === "note" ? (tab.target ?? "") : "");
  const { rows } = useDaemon();
  const tabsProject = useTabsProject();
  // A page is named by its title, else its site, as a browser's tab.
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  // A schedule by its name; one not made yet, New schedule.
  const schedules = useScheduled().schedules;
  const scheduleName = tab.target ? schedules?.find((each) => each.id === tab.target)?.name : SCHEDULE_WORDS.new;
  // Each Mockups tab shows one app area (feature) by `target`, named after it; no target is the front feature.
  const mockupFeature = tab.kind === "mockups" && tab.target !== undefined && tab.target !== "" ? Number(tab.target) : undefined;
  const mockupId = useBoardOf(owner, (board) => (board ? featureId(board) : (mockupFeature ?? 0)), mockupFeature);
  const mockupUnread = useViewOf(owner, (view) => tab.kind === "mockups" && !selected && !!view.unseen[mockupId]);
  const feature = useBoardOf(owner, (board) => (tab.kind === "mockups" && board?.title) || "", mockupFeature);
  const mockupLabel = useBoardOf(owner, (board) => (tab.kind === "mockups" ? boardTabTitle(board, mockupUnread) : ""), mockupFeature);
  const name = tab.kind === "schedule" ? scheduleName ?? TAB_KINDS.schedule.name : tab.kind === "note" ? note : tab.kind === "notes" || tab.kind === "scheduled" ? TAB_KINDS[tab.kind].name : tab.kind === "browser" ? page?.title || shownAddress(tab.target ?? "", false) || TAB_KINDS.browser.name : tab.kind === "mockups" ? feature || TAB_KINDS.mockups.name : tabName(tab);
  const browserUrl = tab.kind === "browser" ? (page?.url || tab.target || "") : "";
  const noteProject = knownNoteProject ?? (owner === HOME ? (tabsProject ?? "") : (rows?.find((row) => row.id === owner)?.project ?? ""));
  // What its sidebar pin keeps: the page, the note, or the tab itself; a New tab, a schedule not made yet and a page not on the web, none.
  const place: Place | null =
    tab.kind === "browser"
      ? /^https?:\/\//i.test(browserUrl)
        ? { kind: "web", url: browserUrl, label: page?.title || shownAddress(browserUrl, false), icon: page?.favicon ?? null }
        : null
      : tab.kind === "notes" || tab.kind === "scheduled"
        ? { kind: "page", page: tab.kind }
        : tab.kind === "note"
          ? tab.target
            ? { kind: "note", project: noteProject, note: tab.target, label: note, emoji: noteEmoji ?? null }
            : null
          : tab.kind === "new" || (tab.kind === "schedule" && !tab.target)
            ? null
            : { kind: "tab", owner: owner === HOME ? "" : owner, project: owner === HOME ? (tabsProject ?? "") : "", tab: tab.id, tabKind: tab.kind, ...(tab.target === undefined ? {} : { target: tab.target }), label: name };
  return (
    <TabFace
      id={tab.id}
      name={name}
      label={tab.kind === "mockups" ? mockupLabel || name : undefined}
      icon={<TabIcon owner={owner} tab={tab} />}
      after={tab.kind === "browser" ? tab.driver && <BrowserYourTurn tabId={tab.id} /> : tab.kind === "mockups" && <BoardTabMark session={owner} feature={mockupFeature} selected={selected} />}
      selected={selected}
      separator={separator}
      closing={closing}
      fresh={fresh}
      onFresh={() => setFresh(false)}
      italic={tab.preview}
      folded={folded}
      color={group?.color}
      group={group && groupOf(tab)}
      onSelect={() => selectTab(owner, tab.id)}
      onClose={onClose}
      onDoubleClick={() => tab.preview && keepTab(owner, tab.id)}
      onKeyDown={(event) => {
        if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
        event.preventDefault();
        onStep(event.key === "ArrowRight");
      }}
      menu={
        <>
          {tab.preview && (
            <>
              <DropdownMenuItem onClick={() => keepTab(owner, tab.id)}>
                <Pin />
                Keep open
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {place && (
            <>
              <PinMenuItem place={place} />
              <DropdownMenuSeparator />
            </>
          )}
          <TabGroupItems owner={owner} tab={tab} />
          <TabMenuItems owner={owner} id={tab.id} order={order} onClose={onClose} />
        </>
      }
    />
  );
}
