import { cloneElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useState } from "react";

import { shownAddress } from "../browser/address";
import { go } from "../browser/layer";
import { duplicateTab, toggleMute, useBrowserPage } from "../browser/pages";
import { userUsed } from "../browser/pause";
import { TabProfileDot } from "../browser/profile-mark";
import { BrowserTabIcon, BrowserYourTurn } from "../browser/tab-icon";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { useDaemon } from "../daemon";
import { Copy, Pin, Reload, Undo, X } from "../icons";
import { Volume, VolumeOff } from "../icons/browser";
import { FileIcon } from "../icons/file-types";
import { boardTabTitle } from "../../../shared/board";
import { useBoardOf } from "../mockup/board";
import { BoardTabMark } from "../mockup/board-card";
import { RunTabIcon, useRunTitle } from "../scheduled/tab";
import { PinMenuItem } from "../sidebar/pin-menu";
import { TabSplitItem } from "../splits/menu";
import type { Place } from "../../../shared/pins";
import { tabName, terminalName } from "../../../shared/tabs";
import { BUTTON, CLOSE, LOOK, noAutoscroll, TAB, TabMenuItems, TITLE } from "./chat-tab";
import { useNoteEmoji, useNoteProject, useNoteTitle } from "./note-tab";
import { endOf } from "./tab-drag";
import { TabGroupItems } from "./tab-group";
import { groupOf, holderOf, HOME, justOpened, keepTab, pageOf, reopenTab, selectTab, type Tab, type TabGroup, TAB_KINDS, useTabs, useTabsProject } from "./tab-store";

export { tabName };

export function TabIcon({ owner, tab }: { owner: string; tab: Tab }) {
  if (tab.kind === "browser") return <span className="relative flex shrink-0"><BrowserTabIcon tabId={tab.id} /><TabProfileDot owner={owner} tab={tab} /></span>;
  if ((tab.kind === "file" || tab.kind === "attachment") && tab.target !== undefined) return <FileIcon name={tabName(tab)} />;
  if (tab.kind === "note") return <NoteTabIcon note={tab.target ?? ""} />;
  if (tab.kind === "run") return <RunTabIcon chat={tab.target ?? ""} />;
  const Icon = TAB_KINDS[tab.kind].icon;
  return <Icon className="size-icon-md shrink-0" />;
}

/** A note's emoji, else the yellow note. */
function NoteTabIcon({ note }: { note: string }) {
  const emoji = useNoteEmoji(note);
  return emoji ? <span aria-hidden className="flex size-icon-md shrink-0 items-center justify-center leading-none">{emoji}</span> : <TAB_KINDS.note.icon className="size-icon-md shrink-0 text-group-yellow" />;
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

/** The speaker of a tab whose page plays a sound or is muted; a click mutes it, as its menu does for the keyboard. */
function TabSound({ id }: { id: string }) {
  const page = useBrowserPage(id);
  if (!page?.audible && !page?.muted) return null;
  const Icon = page.muted ? VolumeOff : Volume;
  return (
    <span
      data-slot="tab-sound"
      title={page.muted ? "Unmute tab" : "Mute tab"}
      className="flex shrink-0 text-muted-foreground hover:text-foreground"
      onClick={(event) => {
        event.stopPropagation();
        toggleMute(id);
      }}
    >
      <Icon aria-hidden className="size-icon-sm" />
    </span>
  );
}

/** A browser tab's own menu items. */
function PageItems({ owner, tab }: { owner: string; tab: Tab }) {
  const page = useBrowserPage(tab.id);
  return (
    <>
      <DropdownMenuItem disabled={!page?.ready} onClick={() => (userUsed(tab.id), go(tab.id, "reload"))}>
        <Reload />
        Reload
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!page?.url && !tab.target} onClick={() => duplicateTab(owner, tab)}>
        <Copy />
        Duplicate
      </DropdownMenuItem>
      <DropdownMenuItem disabled={!page} onClick={() => toggleMute(tab.id)}>
        {page?.muted ? <Volume /> : <VolumeOff />}
        {page?.muted ? "Unmute" : "Mute"}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}

/** A tab's own name as its page, note, run or board gives it. */
export function useTabName(owner: string, tab: Tab): string {
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  const run = useRunTitle(tab.kind === "run" ? (tab.target ?? "") : "");
  // A page is named by its title, else its site, as a browser's tab.
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  const feature = useBoardOf(owner, (board) => (tab.kind === "mockups" && board?.title) || "", tab.kind === "mockups" && tab.target ? Number(tab.target) : undefined);
  // Several terminals are told apart by number.
  const { tabs } = useTabs(owner);
  return tab.kind === "note" ? note : tab.kind === "run" ? run || tabName(tab) : tab.kind === "terminal" ? terminalName(tab.id, tabs) : tab.kind === "browser" ? page?.title || shownAddress(tab.target ?? "", false) || TAB_KINDS.browser.name : tab.kind === "mockups" ? feature || TAB_KINDS.mockups.name : tabName(tab);
}

/**
 * A tab it opened: the kind's icon, its name and ×. Its button is the drag handle (tab-drag.tsx); Alt+←/→ moves it from the keyboard.
 * In an agent's `group`, on its outline; folded, it shrinks away (tab-bar.tsx's GroupChip).
 */
export function OtherTab({ owner: strip, tab, onStep, selected, separator, closing, entering, order, onClose, group }: { owner: string; tab: Tab; onStep: (forward: boolean) => void; selected: boolean; separator: boolean; closing: boolean; entering: boolean; order: string[]; onClose: () => void; group?: TabGroup | undefined }) {
  const owner = holderOf(strip, tab.id);
  const folded = Boolean(group?.folded);
  // It grows in once: a node moved in the DOM (a drag, a drop) would otherwise replay it [D432].
  const [fresh, setFresh] = useState(() => justOpened(tab.id) || entering);
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  const noteEmoji = useNoteEmoji(tab.kind === "note" ? (tab.target ?? "") : "");
  const knownNoteProject = useNoteProject(tab.kind === "note" ? (tab.target ?? "") : "");
  const { rows } = useDaemon();
  const tabsProject = useTabsProject();
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  // Each Mockups tab shows one app area (feature) by `target`, named after it; no target is the front feature.
  const mockupFeature = tab.kind === "mockups" && tab.target !== undefined && tab.target !== "" ? Number(tab.target) : undefined;
  const mockupUnread = useBoardOf(owner, (board) => tab.kind === "mockups" && !selected && !!board?.unseen, mockupFeature);
  const mockupLabel = useBoardOf(owner, (board) => (tab.kind === "mockups" ? boardTabTitle(board, mockupUnread) : ""), mockupFeature);
  const name = useTabName(owner, tab);
  const browserUrl = tab.kind === "browser" ? (page?.url || tab.target || "") : "";
  const noteProject = knownNoteProject ?? (owner === HOME ? (tabsProject ?? "") : (rows?.find((row) => row.id === owner)?.project ?? ""));
  // What its sidebar pin keeps: the page, the note, or the tab itself; a New tab, a page not on the web and an app page's own terminal and the like, none.
  const place: Place | null =
    tab.kind === "browser"
      ? /^https?:\/\//i.test(browserUrl)
        ? { kind: "web", url: browserUrl, label: page?.title || shownAddress(browserUrl, false), icon: page?.favicon ?? null }
        : null
      : tab.kind === "note"
        ? tab.target
          ? { kind: "note", project: noteProject, note: tab.target, label: note, emoji: noteEmoji ?? null }
          : null
        : tab.kind === "new" || pageOf(owner)
          ? null
          : { kind: "tab", owner: owner === HOME ? "" : owner, project: owner === HOME ? (tabsProject ?? "") : "", tab: tab.id, tabKind: tab.kind, ...(tab.target === undefined ? {} : { target: tab.target }), label: name };
  return (
    <TabFace
      id={tab.id}
      name={name}
      label={tab.kind === "mockups" ? mockupLabel || name : undefined}
      icon={<TabIcon owner={owner} tab={tab} />}
      after={tab.kind === "browser" ? <>{tab.driver && <BrowserYourTurn tabId={tab.id} />}<TabSound id={tab.id} /></> : tab.kind === "mockups" && <BoardTabMark session={owner} feature={mockupFeature} selected={selected} />}
      selected={selected}
      separator={separator}
      closing={closing}
      fresh={fresh}
      onFresh={() => setFresh(false)}
      italic={tab.preview}
      folded={folded}
      color={group?.color}
      group={group && groupOf(tab)}
      onSelect={() => selectTab(strip, tab.id)}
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
          {tab.kind === "browser" && <PageItems owner={owner} tab={tab} />}
          <TabGroupItems owner={owner} tab={tab} />
          {strip === owner && <TabSplitItem owner={owner} tab={tab.id} />}
          <TabMenuItems owner={strip} id={tab.id} order={order} onClose={onClose} />
          <DropdownMenuItem onClick={() => reopenTab(strip)}>
            <Undo />
            Reopen closed tab
          </DropdownMenuItem>
        </>
      }
    />
  );
}
