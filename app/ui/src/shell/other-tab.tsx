import { useSortable } from "@dnd-kit/react/sortable";
import { cloneElement, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type Ref, useState } from "react";

import { shownAddress } from "../browser/address";
import { useBrowserPage } from "../browser/pages";
import { TabProfileDot } from "../browser/profile-mark";
import { BrowserTabIcon, BrowserYourTurn } from "../browser/tab-icon";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { baseName } from "../files/tree";
import { useDaemon } from "../daemon";
import { Pin, Unpin, X } from "../icons";
import { DeviceTabIcon, useDeviceTitle } from "../device/places";
import { FileIcon } from "../icons/file-types";
import { useMockup } from "../mockup/live";
import { findNotePin, findWebPin, toggleNotePin, toggleWebPin, usePins } from "../sidebar/pins";
import { PIN_WORDS } from "../../../shared/pins";
import { BUTTON, BUTTON_CLOSABLE, CLOSE, Keycap, LOOK, noAutoscroll, TAB, TabMenuItems, TITLE, TITLE_CLOSABLE } from "./chat-tab";
import { useNoteEmoji, useNoteTitle } from "./note-tab";
import { SLIDE, TabGroupItems } from "./tab-group";
import { HOME, justOpened, keepTab, selectTab, type Tab, type TabGroup, TAB_KINDS, useTabsProject } from "./tab-store";

/** A file tab is named by its file, a PR tab by its number; a Review or Agents tab keeps its kind's name, whatever it shows. */
const pathName = (tab: Tab) => (tab.target === undefined || ["review", "workers", "subagents"].includes(tab.kind) ? TAB_KINDS[tab.kind].name : tab.kind === "pr" ? (tab.target === "list" ? "Pull requests" : tab.target.includes("#") ? tab.target.slice(tab.target.indexOf("/") + 1).replace("#", " #") : `#${tab.target}`) : baseName(tab.target));
const nameOf = (tab: Tab) => (tab.kind === "attachment" ? (tab.target?.split("/")[1] ?? TAB_KINDS.attachment.name) : pathName(tab));

function TabIcon({ owner, tab }: { owner: string; tab: Tab }) {
  if (tab.kind === "browser") return <span className="relative flex shrink-0"><BrowserTabIcon tabId={tab.id} /><TabProfileDot owner={owner} tab={tab} /></span>;
  if (tab.kind === "device") return <DeviceTabIcon owner={owner} device={tab.target} />;
  if ((tab.kind === "file" || tab.kind === "attachment") && tab.target !== undefined) return <FileIcon name={nameOf(tab)} />;
  const Icon = TAB_KINDS[tab.kind].icon;
  return <Icon className="size-icon-md shrink-0" />;
}

/** A tab's face: its fill, rule and slides, its icon, title and ×. `menu`, its right-click menu; `classes`, another bar's look for its parts. */
export function TabFace({ id, name, icon, after, selected, classes, separator, closing, fresh, onFresh, keycap, italic, folded, color, sortRef, handleRef, onSelect, onClose, onDoubleClick, onKeyDown, menu }: { id: string; name: string; icon: ReactNode; after?: ReactNode; selected: boolean; classes?: { tab: string; button: string; title: string; close?: string }; separator: boolean; closing: boolean; fresh: boolean; onFresh: () => void; keycap?: string | undefined; italic?: boolean; folded?: boolean; color?: string | undefined; sortRef?: Ref<HTMLDivElement>; handleRef?: Ref<HTMLButtonElement>; onSelect: () => void; onClose: () => void; onDoubleClick?: () => void; onKeyDown?: (event: ReactKeyboardEvent) => void; menu?: ReactNode }) {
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
        tabIndex={selected ? 0 : -1}
        title={name}
        onMouseDown={noAutoscroll}
        onMouseUp={(event) => {
          if (event.button !== 1) return;
          event.preventDefault();
          onClose();
        }}
        onClick={onSelect}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        className={classes?.button ?? cx(BUTTON, !keycap && BUTTON_CLOSABLE)}
      >
        {icon}
        <span className={classes?.title ?? cx(TITLE, italic && "italic")}>{name}</span>
        {after}
        <Keycap keycap={keycap} />
      </button>
      {!keycap && (
        <button type="button" aria-label={`Close ${name} tab`} onClick={onClose} className={classes?.close ?? CLOSE}>
          <X className="size-icon-sm" />
        </button>
      )}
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
 * A tab it opened: the kind's icon, its name and ×. Its button is the drag handle, as a button inside a sortable won't start one otherwise; Alt+←/→ moves it from the keyboard.
 * In an agent's `group`, its colour's line under it; folded, it shrinks away (tab-bar.tsx's GroupChip).
 */
export function OtherTab({ owner, tab, index, onStep, selected, separator, closing, entering, order, keycap, onClose, group }: { owner: string; tab: Tab; index: number; onStep: (forward: boolean) => void; selected: boolean; separator: boolean; closing: boolean; entering: boolean; order: string[]; keycap: string | undefined; onClose: () => void; group?: TabGroup | undefined }) {
  const folded = Boolean(group?.folded);
  const { ref, handleRef } = useSortable({ id: tab.id, index, disabled: closing || folded, transition: SLIDE });
  // It grows in once: a node moved in the DOM (a drag, a drop) would otherwise replay it [D432].
  const [fresh, setFresh] = useState(() => justOpened(tab.id) || entering);
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  const noteEmoji = useNoteEmoji(tab.kind === "note" ? (tab.target ?? "") : "");
  const pins = usePins();
  const { rows } = useDaemon();
  const tabsProject = useTabsProject();
  // A page is named by its title, else its site, as a browser's tab.
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  // A mockup by its title, its kind's name till it's read.
  const mockup = useMockup(owner, tab.kind === "mockup" ? (tab.target ?? "") : "");
  const device = useDeviceTitle(tab.kind === "device" ? tab.target : undefined).title;
  const name = tab.kind === "device" ? (device ?? TAB_KINDS.device.name) : tab.kind === "note" ? note : tab.kind === "mockup" ? (mockup?.title ? `${TAB_KINDS.mockup.name} · ${mockup.title}` : TAB_KINDS.mockup.name) : tab.kind === "browser" ? page?.title || shownAddress(tab.target ?? "", false) || TAB_KINDS.browser.name : nameOf(tab);
  const browserUrl = tab.kind === "browser" ? (page?.url || tab.target || "") : "";
  const pinnableWeb = /^https?:\/\//i.test(browserUrl);
  const webPin = pinnableWeb ? findWebPin(pins, browserUrl) : undefined;
  const noteProject = owner === HOME ? (tabsProject ?? "") : (rows?.find((row) => row.id === owner)?.project ?? "");
  const pinnableNote = tab.kind === "note" && Boolean(tab.target);
  const notePin = pinnableNote ? findNotePin(pins, noteProject, tab.target!) : undefined;
  return (
    <TabFace
      id={tab.id}
      name={name}
      icon={<TabIcon owner={owner} tab={tab} />}
      after={tab.kind === "browser" && tab.driver && <BrowserYourTurn tabId={tab.id} />}
      selected={selected}
      separator={separator}
      closing={closing}
      fresh={fresh}
      onFresh={() => setFresh(false)}
      keycap={keycap}
      italic={tab.preview}
      folded={folded}
      color={group?.color}
      sortRef={ref}
      handleRef={handleRef}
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
          {pinnableWeb && (
            <>
              <DropdownMenuItem onClick={() => toggleWebPin(browserUrl, page?.title || shownAddress(browserUrl, false), page?.favicon)}>
                {webPin ? <Unpin /> : <Pin />}
                {webPin ? PIN_WORDS.unpinFromSidebar : PIN_WORDS.pinToSidebar}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {pinnableNote && (
            <>
              <DropdownMenuItem onClick={() => toggleNotePin(noteProject, tab.target!, note, noteEmoji)}>
                {notePin ? <Unpin /> : <Pin />}
                {notePin ? PIN_WORDS.unpinFromSidebar : PIN_WORDS.pinToSidebar}
              </DropdownMenuItem>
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
