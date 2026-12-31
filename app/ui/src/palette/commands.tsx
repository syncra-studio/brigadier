// What ⌘K runs besides opening things [D3109]: every action of the app by name, with the icon its button or menu row has.
// One with a key runs as that press, so the two never differ. The places it opens are places.tsx's.
import type { ReactNode } from "react";

import { featureId, features } from "../../../shared/board";
import { openFeedback } from "../feedback/state";
import { spaceProject } from "../home/start";
import { Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Bug, ChatCompose, Copy, ExternalLink, Folder, FolderOpen, FolderPlus, Lightbulb, MagnifyingGlassSearch, Pencil, Pin, Plus, PullRequestOpen, RobotHead, Sidebar, Undo, Unpin, X } from "../icons";
import { Mic } from "../icons/browser";
import { SquarePlus } from "../icons/note";
import { useWholeBoard } from "../mockup/board";
import { openBoard } from "../mockup/board-card";
import { useMoveNote } from "../note/top-bar";
import { startTour } from "../onboarding/tour";
import { prCommands, runPrCommand } from "../panel/create-pr";
import { openReview } from "../panel/open";
import type { Project } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { viewAt } from "../settings-panel/store";
import { isModOn, useExtensionNames } from "../settings/plugins";
import { pageInFront } from "../shell/page-place";
import { toggleSide, useSide } from "../shell/right-panel";
import { toggleSummary } from "../shell/summary-pane";
import { CHAT, chatInFront, closeTab, currentOwner, HOME, openTab, PAGES, TAB_KINDS, tabsOf } from "../shell/tab-store";
import { VIEW_ICONS, VIEW_NAMES } from "../shell/toolbar";
import { keysOf, pressShortcut } from "../shortcuts";
import { askFolder } from "../sidebar/actions";
import { activeSpace } from "../sidebar/active";
import { pinCommands, runPinCommand } from "../sidebar/pins";
import { newSpace, spaceStep, useSpaces } from "../sidebar/spaces";
import type { SessionRow } from "../sidebar/words";
import { openHome, showSidebar } from "./places";

/** `also`: other words that find it; `keys`: its shortcut, written; `place`: what a place is or is in, at its row's end; `typed`: listed only once something is typed. */
export type Command = { id: string; title: string; also?: string; icon: ReactNode; keys?: string | undefined; place?: string; typed?: boolean; run: () => void };

/** A shortcut's action under a name of its own, as that press. */
const press = (id: string, title: string, icon: ReactNode, also = ""): Command => ({ id, title, also, icon, keys: keysOf(id)[0], run: () => pressShortcut(id) });

/**
 * Every command that can run now, in the order listed: the chat in front, its tabs, the window, the spaces. `project`:
 * the one in front, the chat's or Home's. TAB_KINDS and VIEW_NAMES are read here as they aren't built yet as this
 * module loads (import cycle).
 */
export function useCommands(rows: SessionRow[], project: Project | undefined): Command[] {
  const { hash } = window.location;
  const page = pageInFront();
  const thread = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  // A run's in Scheduled too: its tabs and side are in front, though the sidebar's keys (archive, pin) aren't its.
  const front = chatInFront();
  const side = useSide(front ?? HOME);
  const { list: spaces } = useSpaces();
  const chat = rows.find((row) => row.id === thread && !row.archived && !row.worker);
  const owner = hash === "#states" || viewAt(hash) ? null : currentOwner();
  const active = owner && tabsOf(owner).active;
  const archived = rows.some((row) => row.id === front && row.archived);
  const here = activeSpace();
  const left = spaceStep(spaces, here, -1);
  const right = spaceStep(spaces, here, 1);
  // A message box in view, the chat's, an agent's or a note's, as their keys look for it: under another tab it's inert.
  const composing = [...document.querySelectorAll("[data-slot=composer]")].some((each) => each.checkVisibility() && !each.closest("[inert], [data-rest]"));
  const moveNote = useMoveNote();
  const boardAreas = features(useWholeBoard(front ?? ""));
  const mockupsOn = isModOn(useExtensionNames().mods, "mockups");
  const tab = (kind: "background" | "mockups" | "review" | "workers", title: string, also: string, run: () => void, id = `open:${kind}`): Command => {
    const Icon = TAB_KINDS[kind].icon;
    return { id, title, also, icon: <Icon />, run };
  };
  return [
    { id: "new-chat", title: "New chat", also: "start", icon: <ChatCompose />, keys: keysOf("new-session")[0], run: () => openHome(spaceProject()) },
    ...(page === "notes" ? [press("new-note", "New note", <PAGES.notes.icon className={PAGES.notes.ink} />, "write")] : []),
    ...(page === "scheduled" ? [press("new-schedule", "New schedule", <PAGES.scheduled.icon className={PAGES.scheduled.ink} />, "scheduled repeat every")] : []),
    ...(moveNote ? [{ id: "move-note", title: "Move note to project…", also: "change", icon: <Folder />, run: moveNote }] : []),
    ...(chat
      ? [
          press("archive", "Archive chat", <Archive />),
          press("pin", chat.pinned ? "Unpin chat" : "Pin chat", chat.pinned ? <Unpin /> : <Pin />, "pin"),
          press("rename", "Rename chat", <Pencil />),
        ]
      : []),
    press("next-waiting", "Next waiting chat", <ArrowRight />, "needs you answer"),
    press("next-session", "Next chat", <ArrowDown />, "down"),
    press("previous-session", "Previous chat", <ArrowUp />, "up"),
    ...(owner
      ? [
          press("new-tab", "New tab", <Plus />),
          ...(archived ? [] : [press("terminal", "Go to terminal", <TAB_KINDS.terminal.icon />, "tab shell show"), press("new-terminal", "New terminal", <TAB_KINDS.terminal.icon />, "tab shell")]),
          ...(project ? [tab("review", "Review changes", "diff files tab", () => openReview(owner))] : []),
          ...(front
            ? [
                tab("workers", "Agents", "workers subagents tab", () => openTab(front, "workers")),
                tab("background", "Background history", "tab ran", () => openTab(front, "background")),
                ...(mockupsOn
                  ? boardAreas.length
                    ? boardAreas.map((area) => tab("mockups", area.title || "Mockups", "mockups designs options tab", () => openBoard(front, featureId(area)), `open:mockups:${featureId(area)}`))
                    : [tab("mockups", "Mockups", "designs options tab", () => openBoard(front))]
                  : []),
              ]
            : []),
          ...(active && active !== CHAT ? [{ id: "close", title: "Close tab", icon: <X />, keys: keysOf("close")[0], run: () => closeTab(owner, active) }] : []),
          press("close-others", "Close other tabs", <X />),
          press("reopen", "Reopen closed tab", <Undo />, "undo"),
          press("next-tab", "Next tab", <ArrowRight />),
          press("previous-tab", "Previous tab", <ArrowLeft />),
          ...(front && active === CHAT && !archived ? [{ id: "summary", title: "Toggle summary", also: "show hide plan", icon: <VIEW_ICONS.summary />, run: toggleSummary }] : []),
          ...side.views.map((view): Command => {
            const Icon = VIEW_ICONS[view];
            const title = `Toggle ${VIEW_NAMES[view].toLowerCase()}`;
            if (view === "files") return press("show-files", title, <Icon />, "show hide browse");
            return { id: `side:${view}`, title, also: view === "device" ? "show hide simulator phone" : "show hide", icon: <Icon />, run: () => toggleSide(owner, view, side) };
          }),
          press("right-panel", "Toggle side panel", <Sidebar className="-scale-x-100" />, "show hide right"),
          ...(front && active === CHAT ? [press("find", "Find in chat", <MagnifyingGlassSearch />, "search")] : []),
          ...(archived || !composing ? [] : [press("model", "Choose model", <RobotHead />, "agent provider effort"), press("dictate", "Dictate", <Mic />, "voice speak microphone")]),
        ]
      : []),
    press("copy-current", "Copy link, path or branch", <Copy />, "url address file pr"),
    press("back", "Back", <ArrowLeft />),
    press("forward", "Forward", <ArrowRight />),
    press("sidebar", "Toggle sidebar", <Sidebar />, "show hide left"),
    press("focus-sidebar", "Go to the sidebar", <Sidebar />, "focus keyboard"),
    { id: "new-folder", title: "New folder", also: "group chats", icon: <FolderPlus />, run: () => void askFolder.dispatchEvent(new Event("ask")) },
    press("clear", "Clear finished chats", <ArrowDown />, "archive space"),
    { id: "new-space", title: "New space", also: "create", icon: <SquarePlus />, run: () => (showSidebar(), void newSpace(spaces)) },
    press("previous-space", "Previous space", <ArrowLeft />, "left"),
    press("next-space", "Next space", <ArrowRight />, "right"),
    ...(left ? [{ id: "space-left", title: "Move space left", also: "reorder order", icon: <ArrowLeft />, run: left }] : []),
    ...(right ? [{ id: "space-right", title: "Move space right", also: "reorder order", icon: <ArrowRight />, run: right }] : []),
    { id: "add-project", title: "Add project…", also: "repo open folder clone github", icon: <FolderOpen />, keys: keysOf("open-folder")[0], run: () => openAddProject() },
    ...(window.brigadier ? [{ id: "new-window", title: "New window", icon: <ExternalLink />, keys: keysOf("new-window")[0], run: () => window.brigadier!.openWindow({ space: here }) }] : []),
    { id: "feedback", title: "Send feedback", also: "bug report issue problem idea", icon: <Bug />, run: () => void openFeedback() },
    { id: "tour", title: "Take the tour", icon: <Lightbulb />, run: startTour },
    ...prCommands().map((each) => ({ ...each, icon: each.id === "pr-open" ? <ExternalLink /> : <PullRequestOpen />, run: () => void runPrCommand(each.id) })),
    ...pinCommands().map((each) => ({ ...each, icon: <Pin />, run: () => void runPinCommand(each.id) })),
  ];
}
