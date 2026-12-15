// What ⌘K runs besides opening things [D3109]: every action of the app by name. One with a key runs as that press, so
// the two never differ.
import type { ReactNode } from "react";

import { NavBadge } from "../components/nav";
import { openFeedback } from "../feedback/state";
import { newChat } from "../home/start";
import { Pin } from "../icons";
import { Tray } from "../icons/sidebar";
import { startTour } from "../onboarding/tour";
import { openMorning } from "../overnight/route";
import { prCommands, runPrCommand } from "../panel/create-pr";
import type { Project } from "../projects/projects";
import { openAddProject, openProject } from "../projects/store";
import { SETTINGS_PAGES } from "../settings/pages";
import { openSettings } from "../settings/shell";
import { toggleSummary } from "../shell/right-panel";
import { CHAT, closeTab, HOME, tabsOf } from "../shell/tab-store";
import { keysOf, pressShortcut } from "../shortcuts";
import { askFolder } from "../sidebar/actions";
import { ALL, setSpaceHere, spaceHere } from "../sidebar/here";
import { openAppPage, PageChip, pinCommands, runPinCommand } from "../sidebar/pins";
import { INBOX } from "../sidebar/space";
import { SpaceMark } from "../sidebar/space-mark";
import type { SessionRow } from "../sidebar/words";
import { APP_PAGES } from "../../../shared/pins";
import type { Space } from "../../../shared/spaces";

/** `also`: other words that find it; `keys`: its shortcut, written. */
export type Command = { id: string; title: string; also?: string; icon?: ReactNode; keys?: string | undefined; run: () => void };

/** A shortcut's action under a name of its own, as that press. */
const press = (id: string, title: string, also = ""): Command => ({ id, title, also, keys: keysOf(id)[0], run: () => pressShortcut(id) });

/**
 * Every command that can run now, in the order listed: the chat in front, its tabs, the window, the spaces, Settings.
 * `project`: the one in front, the chat's or Home's. SETTINGS_PAGES isn't built yet as this module loads (import cycle).
 */
export function commandsNow(rows: SessionRow[], project: Project | undefined, spaces: Space[]): Command[] {
  const { hash } = window.location;
  const thread = hash.startsWith("#thread/") ? decodeURIComponent(hash.slice("#thread/".length)) : null;
  const chat = rows.find((row) => row.id === thread && !row.archived && !row.worker);
  const owner = thread ?? (hash === "" ? HOME : null);
  const front = owner && tabsOf(owner).active;
  const archived = rows.some((row) => row.id === thread && row.archived);
  const here = spaceHere();
  return [
    { id: "new-chat", title: "New chat", also: "start", keys: keysOf("new-session")[0], run: newChat },
    ...(chat
      ? [
          press("archive", "Archive chat"),
          press("pin", chat.pinned ? "Unpin chat" : "Pin chat", "pin"),
          press("rename", "Rename chat"),
          { id: "summary", title: "Toggle summary", run: toggleSummary },
        ]
      : []),
    press("next-waiting", "Next waiting chat", "needs you answer"),
    ...(owner
      ? [
          press("new-tab", "New tab"),
          ...(archived ? [] : [press("terminal", "New terminal", "tab shell"), press("new-note", "New note", "write")]),
          ...(front && front !== CHAT ? [{ id: "close", title: "Close tab", keys: keysOf("close")[0], run: () => closeTab(owner, front) }] : []),
          press("close-others", "Close other tabs"),
          press("reopen", "Reopen closed tab", "undo"),
          ...(project ? [press("show-files", "Toggle files", "show hide browse")] : []),
          press("right-panel", "Toggle side panel", "show hide right"),
        ]
      : []),
    press("copy-current", "Copy link, path or branch", "url address file pr"),
    press("sidebar", "Toggle sidebar", "show hide left"),
    press("focus-sidebar", "Go to the sidebar", "focus keyboard"),
    press("library", "Library", "projects archive"),
    { id: "new-folder", title: "New folder", also: "group chats", run: () => void askFolder.dispatchEvent(new Event("ask")) },
    ...(here && here !== ALL ? [press("clear", "Clear finished chats", "archive space")] : []),
    press("previous-space", "Previous space", "left"),
    press("next-space", "Next space", "right"),
    ...[{ id: ALL, name: INBOX }, ...spaces]
      .filter((each) => each.id !== here)
      .map((each) => ({ id: `space:${each.id}`, title: `Switch to ${each.name}`, also: "space go", icon: "colour" in each ? <SpaceMark space={each} /> : <Tray />, run: () => setSpaceHere(each.id) })),
    { id: "add-project", title: "Add project…", also: "repo folder clone github", run: () => openAddProject() },
    ...(project ? [{ id: "project-settings", title: "Project settings", also: project.name, run: () => openProject(project.id) }] : []),
    ...APP_PAGES.map(({ page, label }) => ({ id: `page:${page}`, title: label, icon: <PageChip page={page} />, run: () => openAppPage(page) })),
    { id: "morning", title: "Morning summary", also: "overnight compare receipt verdict", run: () => openMorning() },
    // Usage is an app page already, above.
    ...SETTINGS_PAGES.filter(({ id }) => !APP_PAGES.some((each) => each.page === id)).map(({ id, label, formerly, icon, tone }) => ({
      id: `settings:${id}`,
      title: id === "general" ? "Settings" : `Settings › ${label}`,
      also: [id === "general" ? label : "", ...(formerly ?? [])].join(" "),
      icon: <NavBadge icon={icon} tone={tone} />,
      keys: id === "general" ? keysOf("settings")[0] : id === "shortcuts" ? keysOf("shortcuts")[0] : undefined,
      run: () => openSettings(id),
    })),
    { id: "feedback", title: "Send feedback", also: "bug report issue problem idea", run: () => void openFeedback() },
    { id: "tour", title: "Take the tour", run: startTour },
    ...prCommands().map((each) => ({ ...each, run: () => void runPrCommand(each.id) })),
    ...pinCommands().map((each) => ({ ...each, icon: <Pin />, run: () => void runPinCommand(each.id) })),
  ];
}
