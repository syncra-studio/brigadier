import { useSortable } from "@dnd-kit/react/sortable";
import { useState } from "react";

import { shownAddress } from "../browser/address";
import { giveTabToChat, takeBackTab } from "../browser/give";
import { useBrowserPage } from "../browser/pages";
import { TabProfileDot } from "../browser/profile-mark";
import { BrowserTabIcon, BrowserYourTurn } from "../browser/tab-icon";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { DropdownMenuItem, DropdownMenuSeparator } from "../components/menu";
import { baseName } from "../files/tree";
import { HOME_DRAFT } from "../session/draft";
import { ArrowRight, Pin, Undo, X } from "../icons";
import { FileIcon } from "../icons/file-types";
import { LiveMockupTabIcon, useMockup } from "../mockup/live";
import { BUTTON, CLOSE, Keycap, LOOK, noAutoscroll, TAB, TabMenuItems, TITLE, TITLE_CLOSABLE } from "./chat-tab";
import { useNoteTitle } from "./note-tab";
import { justOpened, keepTab, selectTab, type Tab, TAB_KINDS } from "./tab-store";

/** A file tab is named by its file, a PR tab by its number; a Review, Workers or Subagents tab keeps its kind's name, whatever it shows. */
const pathName = (tab: Tab) => (tab.target === undefined || ["review", "workers", "subagents"].includes(tab.kind) ? TAB_KINDS[tab.kind].name : tab.kind === "pr" ? (tab.target === "list" ? "Pull requests" : tab.target.includes("#") ? tab.target.slice(tab.target.indexOf("/") + 1).replace("#", " #") : `#${tab.target}`) : baseName(tab.target));
const nameOf = (tab: Tab) => (tab.kind === "attachment" ? (tab.target?.split("/")[1] ?? TAB_KINDS.attachment.name) : pathName(tab));

function TabIcon({ owner, tab }: { owner: string; tab: Tab }) {
  if (tab.kind === "browser") return <span className="relative flex shrink-0"><BrowserTabIcon tabId={tab.id} /><TabProfileDot owner={owner} tab={tab} /></span>;
  if (tab.kind === "mockup") return <LiveMockupTabIcon worker={tab.target ?? ""} />;
  if ((tab.kind === "file" || tab.kind === "attachment") && tab.target !== undefined) return <FileIcon name={nameOf(tab)} />;
  const Icon = TAB_KINDS[tab.kind].icon;
  return <Icon className="size-icon-md shrink-0" />;
}

/** A tab it opened: the kind's icon, its name and ×. Its button is the drag handle, as a button inside a sortable won't start one otherwise; Alt+←/→ moves it from the keyboard. */
export function OtherTab({ owner, tab, index, onStep, selected, separator, closing, entering, order, keycap, onClose }: { owner: string; tab: Tab; index: number; onStep: (forward: boolean) => void; selected: boolean; separator: boolean; closing: boolean; entering: boolean; order: string[]; keycap: string | undefined; onClose: () => void }) {
  const { ref, handleRef } = useSortable({ id: tab.id, index, disabled: closing });
  // It grows in once: a node moved in the DOM (a drag, a drop) would otherwise replay it [D432].
  const [fresh, setFresh] = useState(() => justOpened(tab.id) || entering);
  const note = useNoteTitle(tab.kind === "note" ? (tab.target ?? "") : "");
  // A page is named by its title, else its site, as a browser's tab.
  const page = useBrowserPage(tab.kind === "browser" ? tab.id : "");
  // A mockup by its title, its kind's name till it's read.
  const mockup = useMockup(tab.kind === "mockup" ? (tab.target ?? "") : "");
  const name = tab.kind === "note" ? note : tab.kind === "mockup" ? (mockup?.title ? `${TAB_KINDS.mockup.name} · ${mockup.title}` : TAB_KINDS.mockup.name) : tab.kind === "browser" ? page?.title || shownAddress(tab.target ?? "", false) || TAB_KINDS.browser.name : nameOf(tab);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div
            ref={ref}
            data-session-tab
            data-tab-id={tab.id}
            data-fresh={fresh || undefined}
            onTransitionEnd={(event) => event.target === event.currentTarget && setFresh(false)}
            data-separator={separator || undefined}
            data-closing={closing || undefined}
            aria-hidden={closing || undefined}
            inert={closing}
            data-active={selected || undefined}
            className={cx(TAB, LOOK(selected))}
          />
        }
      >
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
          onClick={() => selectTab(owner, tab.id)}
          onDoubleClick={() => tab.preview && keepTab(owner, tab.id)}
          onKeyDown={(event) => {
            if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
            event.preventDefault();
            onStep(event.key === "ArrowRight");
          }}
          className={BUTTON}
        >
          <TabIcon owner={owner} tab={tab} />
          <span className={cx(TITLE, !keycap && TITLE_CLOSABLE, tab.preview && "italic")}>{name}</span>
          {tab.kind === "browser" && tab.driver && <BrowserYourTurn tabId={tab.id} />}
          <Keycap keycap={keycap} />
        </button>
        {!keycap && (
          <button type="button" aria-label={`Close ${name} tab`} onClick={onClose} className={CLOSE}>
            <X className="size-icon-sm" />
          </button>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        {tab.preview && (
          <>
            <DropdownMenuItem onClick={() => keepTab(owner, tab.id)}>
              <Pin />
              Keep open
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {tab.kind === "browser" && !owner.startsWith(HOME_DRAFT) && (
          <>
            {/* The session's own agent is Brigadier to the user, whichever CLI it runs [D778]. */}
            {tab.driver ? (
              <DropdownMenuItem onClick={() => takeBackTab(owner, tab.id)}>
                <Undo />
                Take back
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem onClick={() => giveTabToChat(owner, tab.id)}>
                <ArrowRight />
                Give to Brigadier
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        <TabMenuItems owner={owner} id={tab.id} order={order} onClose={onClose} />
      </ContextMenuContent>
    </ContextMenu>
  );
}
