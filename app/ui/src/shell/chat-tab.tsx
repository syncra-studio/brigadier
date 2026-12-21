import { type MouseEvent as ReactMouseEvent, useState } from "react";

import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { ConfirmDialog } from "../components/confirm-dialog";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { newChatIn, setHomeDraft } from "../home/start";
import { store } from "../onboarding/api";
import { Archive, Chat, ChatCompose, DotsHorizontal, Pencil, X } from "../icons";
import { useProjects } from "../projects/projects";
import { openProject } from "../projects/store";
import { useMark } from "../session/turn";
import { rename } from "../sidebar/actions";
import { RenameDialog, RowMenuItems } from "../sidebar/menu";
import { PinMenuItem } from "../sidebar/pin-menu";
import { ProjectBadge, SidebarMark } from "../sidebar/row";
import { type SessionRow, useStatusWords } from "../sidebar/words";
import { CHAT, closeOthers, closeRight, HOME, selectTab } from "./tab-store";
import { CHAT_TAB_WORDS } from "../../../shared/words";

/* The tabs that aren't a session's own: its Chat tab and the draft's (tab-bar.tsx) [D848]. */
// A tab [D44]: 32 tall on the row's middle line, its fill (session-tab's ::after) in front and on hover only.
export const TAB = "session-tab app-no-drag group/tab flex items-center select-none";
export const LOOK = (active: boolean) => (active ? "text-chat-title" : "text-toolbar-foreground");
// Its 16 icon and title centred in it, 28 kept clear at its end for × and 11 at its start (session-tab); a title too
// long ends in "…", as Safari's.
export const BUTTON = "flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-capsule focus-visible:focus-ring";
export const TITLE = "tab-title min-w-0 text-start";
// ×: a 16 circle 6 in from the tab's end, its 14 glyph, only while its tab is hovered and wide enough for a title [D44].
const CLOSE_LOOK = "pointer-events-none absolute inset-y-0 my-auto flex cursor-pointer items-center justify-center opacity-0 hover:text-foreground focus-visible:focus-ring focus-visible:opacity-100";
const CLOSE_SHOWS = "group-hover/tab:pointer-events-auto group-hover/tab:opacity-100";
const CLOSE_AT_REST = cx(CLOSE_LOOK, "end-1.5 size-4 rounded-full hover:bg-fill-hover");
export const CLOSE = cx(CLOSE_AT_REST, CLOSE_SHOWS);
// The same × with no place or size, for another bar to set its own (the Devices panel's, D118).
export const CLOSE_UNPLACED = cx(CLOSE_LOOK, "rounded-sm hover:bg-fill", CLOSE_SHOWS);
// Chat's "…" where × would be on the other side: at its end, 6 in.
const DOTS_AT_REST = cx(CLOSE_LOOK, "end-1.5 size-4 rounded-full hover:bg-fill-hover");
// Working or unread, the chat's spinner or dot and its "…" share the ×'s slot: the "…" on hover, keyboard focus or while its menu is open, else the spinner [D287].
const SWAP_IN = "group-hover/tab:pointer-events-auto group-hover/tab:opacity-100 group-has-focus-visible/tab:pointer-events-auto group-has-focus-visible/tab:opacity-100 data-popup-open:pointer-events-auto data-popup-open:opacity-100";
const SWAP_OUT = "group-hover/tab:invisible group-has-data-popup-open/tab:invisible group-has-focus-visible/tab:invisible";
export const noAutoscroll = (event: ReactMouseEvent) => event.button === 1 && event.preventDefault();

/** ⌘N while ⌘ is held, at the tab's end where its × is [D48]. */

/** The tab menu's Close all asks first, for the owner here; never the Chat tab [D50]. */
const closingAll = store<string | null>(null);
export function CloseAllDialog() {
  const owner = closingAll.use();
  return (
    <ConfirmDialog
      open={owner !== null}
      onOpenChange={(open) => !open && closingAll.set(null)}
      title="Close all tabs?"
      description="Every tab but the chat closes."
      confirm="Close"
      destructive
      onConfirm={() => {
        if (owner !== null) closeOthers(owner, CHAT);
        closingAll.set(null);
      }}
    />
  );
}

/** Leaves the session for Home; it goes on working and stays in the sidebar. */
export function leave(row: SessionRow | undefined): void {
  if (row) setHomeDraft({ project: row.project ?? null });
  window.location.hash = "";
  if (row?.mark === "working" || row?.mark === "needs") showToast("Still running. Reopen it from the sidebar.");
}

export function TabMenuItems({ owner, id, order, onClose }: { owner: string; id: string; order: string[]; onClose: () => void }) {
  return (
    <>
      {/* The tab's menu: each Close an × [D73]. */}
      <DropdownMenuItem onClick={onClose}>
        <X />
        Close
      </DropdownMenuItem>
      <DropdownMenuItem disabled={order.length <= (id === CHAT ? 1 : 2)} onClick={() => closeOthers(owner, id)}>
        <X />
        Close others
      </DropdownMenuItem>
      <DropdownMenuItem disabled={order.indexOf(id) === order.length - 1} onClick={() => closeRight(owner, id)}>
        <X />
        Close to the right
      </DropdownMenuItem>
      <DropdownMenuItem disabled={order.length <= 1} onClick={() => closingAll.set(owner)}>
        <X />
        Close all
      </DropdownMenuItem>
    </>
  );
}

/** The chat's project icon, its sidebar row's badge [D36]; a Chat bubble with no project [D214]. */
function ProjectIcon({ project }: { project: string | null | undefined }) {
  const projects = useProjects() ?? [];
  const named = projects.find((each) => each.id === project);
  return named ? <ProjectBadge id={named.id} name={named.name} icon={named.icon} colour={named.colour} /> : <Chat aria-hidden className="size-icon-md shrink-0" />;
}

/** A project's icon opens its settings: a 24 square over the icon's spot in the tab's button (theme.css anchors it there),
 *  hovered as the tab's "…" is. None for a chat with no project. */
function ProjectSettingsButton({ named }: { named: { id: string; name: string; icon?: string | null; colour?: number | null } }) {
  return (
    <TooltipIconButton look="bar" tooltip="Project settings" onMouseDown={noAutoscroll} onClick={() => openProject(named.id)} className="tab-project-settings size-6 cursor-pointer">
      <ProjectBadge id={named.id} name={named.name} icon={named.icon} colour={named.colour} />
    </TooltipIconButton>
  );
}

/** The chat's title, as its tab shows it: a start Rust hasn't titled yet shows no name, not "Chat", for the moment until
 *  its title lands [D102]. */
export const chatTitle = (row: Pick<SessionRow, "title" | "state">) => row.title || (row.state === "starting" ? "" : CHAT_TAB_WORDS.untitled);

/** A chat or session's first tab, never moved: its title and its state, and its "…" with the row's actions. It has no
 *  × [D45 D427 D197]; ⌘W, middle-click and Close leave it. `plain` while it's the only tab: no chip, its title plain in
 *  the titlebar, until a tab opens and it grows into tab 1 [D196]. */
export function ChatTab({ owner, row, active, plain, separator, order }: { owner: string; row: SessionRow; active: boolean; plain: boolean; separator: boolean; order: string[] }) {
  const [renaming, setRenaming] = useState(false);
  const words = useStatusWords(row);
  const archived = Boolean(row.archived);
  const title = chatTitle(row);
  // Exact same mark as the sidebar session row: spinner, blue dot, grey dot, or nothing.
  const mark = useMark(row, true);
  const shown = archived ? null : mark;
  const startRename = archived ? undefined : () => setRenaming(true);
  const label = archived ? `${title} (Archived)` : words ? [title, words].filter(Boolean).join(" · ") : title;
  const icon = archived ? <Archive className="size-icon-md shrink-0" /> : <ProjectIcon project={row.project} />;
  const named = (useProjects() ?? []).find((each) => each.id === row.project);
  const settingsButton = named && !archived ? <ProjectSettingsButton named={named} /> : null;
  const middleLeaves = (event: ReactMouseEvent) => {
    if (event.button !== 1) return;
    event.preventDefault();
    leave(row);
  };
  // The chat's actions [D37]: New chat in this worktree, a one-off [D152], then the row's menu [D185].
  const actions = (
    <DropdownMenuContent align={plain ? "start" : "end"}>
      {row.project && row.folder && (
        <>
          <DropdownMenuItem onClick={() => newChatIn(row.project!, row.folder!, row.title)}>
            <ChatCompose />
            New chat in this worktree
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <RowMenuItems row={row} chatTab onRename={() => setRenaming(true)} />
    </DropdownMenuContent>
  );
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div data-tab-id={CHAT} data-plain={plain || undefined} data-separator={separator || undefined} data-active={active || undefined} data-marked={shown ? true : undefined} className={cx(TAB, LOOK(active))} />}>
        <button
          type="button"
          role="tab"
          aria-selected={active}
          tabIndex={active ? 0 : -1}
          title={label}
          onMouseDown={noAutoscroll}
          onMouseUp={middleLeaves}
          onClick={() => selectTab(owner, CHAT)}
          onDoubleClick={startRename}
          // Plain, it's a title, not a button [D230].
          className={cx(BUTTON, plain && "cursor-default!")}
        >
          {settingsButton ? <span className="tab-icon-spot size-icon-md shrink-0" /> : icon}
          <span className={TITLE}>{title}</span>
        </button>
        {/* After the button it sits on, so its spot is laid out first. */}
        {settingsButton}
        {/* Never at the row's end [D200]: its own toggle right after the plain title [D222], or in the tab where another's × is. */}
        {!archived && (
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={plain ? <TooltipIconButton look="bar" tooltip={CHAT_TAB_WORDS.actions} className={cx("ms-1.5 shrink-0", shown && cx("opacity-0", SWAP_IN))} /> : <button type="button" data-slot="tab-close" aria-label={CHAT_TAB_WORDS.actions} className={cx(DOTS_AT_REST, shown ? SWAP_IN : CLOSE_SHOWS)} />}>
              <DotsHorizontal className={plain ? undefined : "size-icon-sm"} />
            </DropdownMenuTrigger>
            {actions}
          </DropdownMenu>
        )}
        {/* Over the "…"'s own square, so the title's width holds as they swap. */}
        {shown && (
          <span data-slot="tab-mark" className={cx("pointer-events-none absolute inset-y-0 flex items-center justify-center", plain ? "end-0 w-7" : "end-1.5 w-4", SWAP_OUT)}>
            <SidebarMark mark={shown} label={words ?? ""} row={row} />
          </span>
        )}
      </ContextMenuTrigger>
      <ContextMenuContent>
        <DropdownMenuItem disabled={!startRename} onClick={startRename}>
          <Pencil />
          Rename
        </DropdownMenuItem>
        {owner !== HOME && <PinMenuItem place={{ kind: "session", session: row.id, label: title }} />}
        <DropdownMenuSeparator />
        <TabMenuItems owner={owner} id={CHAT} order={order} onClose={() => leave(row)} />
      </ContextMenuContent>
      <RenameDialog row={renaming ? row : null} onClose={() => setRenaming(false)} onRename={(name, branch) => rename(row, name, branch)} />
    </ContextMenu>
  );
}

/** The Chat tab before there's a session to act on: Home's draft, New chat in its project, or a session whose row isn't
 *  read yet, blank until its title lands [D102]; a PR's review draft is named for it [D197]. No ×, as no chat tab has [D45 D197]. With no other tab there's none:
 *  it shrinks out as the others do and grows back with them [D831 D836 D196]. */
export function BlankChatTab({ owner, project, title = owner === HOME ? "New chat" : "", active, closing, separator }: { owner: string; project: string | null; title?: string | undefined; active: boolean; closing: boolean; separator: boolean }) {
  // Shrinking out as the space changes, it keeps the project it had, not the next space's.
  const [shown, setShown] = useState(project);
  if (!closing && shown !== project) setShown(project);
  return (
    <div data-tab-id={CHAT} data-separator={separator || undefined} data-active={active || undefined} data-closing={closing || undefined} aria-hidden={closing || undefined} inert={closing} className={cx(TAB, LOOK(active))}>
      <button type="button" role="tab" aria-selected={active} tabIndex={active ? 0 : -1} title={title} onMouseDown={noAutoscroll} onClick={() => selectTab(owner, CHAT)} className={BUTTON}>
        <ProjectIcon project={closing ? shown : project} />
        <span className={TITLE}>{title}</span>
      </button>
    </div>
  );
}
