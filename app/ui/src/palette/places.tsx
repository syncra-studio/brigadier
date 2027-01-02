// The places ⌘K opens by their own name: pages, settings, spaces, folders, notes, tabs. Each comes from the list its own
// part of the app draws, with the icon it has there, so a new page or setting is found with nothing added here.
import type { ReactNode } from "react";

import { browserPage, useBrowserPages } from "../browser/pages";
import { NavBadge } from "../components/nav";
import { ProviderMark } from "../components/composer/model-picker";
import { newSession } from "../home/start";
import { Folder, FolderOpen, Globe, Mcp, PullRequestOpen, ToolsSkills } from "../icons";
import { useNotes } from "../notes/nav";
import { openNote } from "../notes/route";
import { useAgents } from "../onboarding/api";
import type { Project } from "../projects/projects";
import { openScheduled } from "../scheduled/route";
import { useScheduled } from "../scheduled/store";
import { runTabTitle } from "../scheduled/tab";
import { closePanel, listedAt, openProject, openSpace } from "../settings-panel/store";
import { SETTINGS_PAGES } from "../settings/pages";
import { isModOn, PLUGINS_ROWS, useExtensionNames } from "../settings/plugins";
import { modStyle, openExtensions } from "../settings/plugins-nav";
import { openSettings } from "../settings/shell";
import { closeSheets } from "../shell/close-sheets";
import { TabIcon, tabName } from "../shell/other-tab";
export { closeSheets };
import { openPage } from "../shell/page-place";
import { allTabs, HOME, isHome, pageOf, PAGES, selectTab, type Tab, tabsRead } from "../shell/tab-store";
import { keysOf, pressShortcut } from "../shortcuts";
import { goSpace, setSpaceHere } from "../sidebar/here";
import { activeSpace } from "../sidebar/active";
import { LiveIcon } from "../sidebar/live";
import { openPrInPeek } from "../sidebar/live-pulls-filter";
import { openAppPage, PageChip } from "../sidebar/pins";
import { ProjectBadge } from "../sidebar/row";
import { SpaceMark } from "../sidebar/space-mark";
import { openFolder as unfold, useSpaces } from "../sidebar/spaces";
import type { SessionRow } from "../sidebar/words";
import { splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { APP_PAGES } from "../../../shared/pins";
import { pastedRef } from "../../../shared/prs";
import type { KeptPrs } from "../../../shared/rows";
import type { Command } from "./commands";

/** `place`: what it is or is in, at its row's end. */
export type Place = Command & { place: string };

/** The sidebar's own lists in view. Its state is its provider's, which the palette sits outside: read off the page, changed by its keys. */
export function showSidebar(): void {
  if (document.querySelector("[data-slot=sidebar-wrapper][data-state=collapsed]")) pressShortcut("sidebar");
}

export const openChat = (id: string) => void (window.location.hash = `#thread/${encodeURIComponent(id)}`);
export const openHome = (project: string | null) => (closeSheets(), newSession(project));
const badge = (project: Project) => <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />;

/** A project's settings found by their own name: each one's field in its panel, its name and more words for it. */
const PROJECT_SETTINGS = [
  ["prefix", "Branch prefix", "git"],
  ["setup", "Setup script", "install worktree"],
  ["model", "Model", "default agent new chats"],
  ["github", "GitHub account", ""],
  ["secrets", "Secret files", "env worktree"],
  ["trust", "Trust this folder", "permission"],
  ["allowed", "Allowed without asking", "permission approvals commands"],
] as const;

/** Every place, the pages first; `front` is the project in front, `pulls` the pull requests visited. Mounted only while the palette is open, as it reads the notes and extensions. */
export function usePlaces(rows: SessionRow[], projects: Project[], front: Project | undefined, pulls: string[]): Place[] {
  const spaces = useSpaces();
  const { schedules } = useScheduled();
  const agents = useAgents().list ?? [];
  const { mods, items } = useExtensionNames();
  const mockupsOn = isModOn(mods, "mockups");
  const notes = useNotes(["", ...projects.map((each) => each.id)], "").rows ?? [];
  useBrowserPages();
  const projectOf = new Map(projects.map((each) => [each.id, each]));
  const rowOf = new Map(rows.map((each) => [each.id, each]));
  const here = activeSpace();

  const openFolder = (folder: (typeof spaces.folders)[number]) => {
    // Its space, with it and the folders it's in open, as its tile opens it.
    // Settings have their list in the sessions' place: left for that space's last chat.
    const covered = listedAt(window.location.hash) !== null;
    (covered ? goSpace : setSpaceHere)(folder.space);
    for (let at: typeof folder | undefined = folder; at; at = spaces.folders.find((each) => each.id === at!.parent)) if (!at.open) unfold(at, true);
    if (!covered) return showSidebar();
    addEventListener("hashchange", () => requestAnimationFrame(showSidebar), { once: true });
    closePanel();
  };

  // Home's tabs are kept by its project, a chat's by the chat; a pull request's review draft has no place to open.
  const tabs = allTabs().flatMap(({ owner, tab }): Place[] => {
    const page = pageOf(owner);
    const home = isHome(owner);
    const project = home ? projectOf.get(owner.slice(HOME.length + 1)) : undefined;
    const row = rowOf.get(owner);
    if (tab.kind === "new" || ((tab.kind === "mockups" || tab.kind === "mockup") && !mockupsOn) || (home ? !page && owner !== HOME && !project : !row)) return [];
    const run = () => {
      if (!home) return selectTab(owner, tab.id), openChat(owner);
      if (page) return selectTab(owner, tab.id), openPage(page);
      openHome(project?.id ?? null);
      void tabsRead(HOME).then(() => selectTab(HOME, tab.id));
    };
    return [{ id: `tab:${owner}:${tab.id}`, title: titleOf(tab), also: "tab", icon: <TabIcon owner={owner} tab={tab} />, place: page ? PAGES[page].name : (row?.title ?? project?.name ?? "New chat"), typed: true, run }];
  });
  function titleOf(tab: Tab): string {
    if (tab.kind === "browser") return browserPage(tab.id)?.title || tabName(tab);
    if (tab.kind === "note") return notes.find((each) => each.id === tab.target)?.title || UNTITLED_NOTE;
    if (tab.kind === "run") return runTabTitle(schedules, tab.target ?? "") || tabName(tab);
    return tabName(tab);
  }

  // A visited pull request goes by its title where a chat has it.
  const titles = new Map(rows.flatMap((row) => (row as { prs?: KeptPrs | null }).prs?.prs ?? []).map((pr) => [pr.url, pr.title]));
  const pull = (url: string): Place => {
    const ref = pastedRef(url);
    const number = `#${url.split("/").at(-1)}`;
    const name = ref ? ref.slice(ref.lastIndexOf("/") + 1) : `Pull request ${number}`;
    const title = titles.get(url);
    return { id: `pr:${url}`, title: title ? `${title} ${number}` : name, also: `${name} pull request pr`, icon: <PullRequestOpen />, place: "Pull request", typed: true, run: () => openPrInPeek(url) };
  };

  const extension = (id: string, title: string, icon: ReactNode, also: string): Place => ({ id: `extension:${id}`, title, also, icon, place: "Plugins", typed: true, run: () => openExtensions({ detail: id }) });
  const skill = <NavBadge icon={ToolsSkills} tone="bg-group-orange" />;
  const server = <NavBadge icon={Mcp} tone="bg-group-purple" />;

  return [
    ...APP_PAGES.map(({ page, label }) => ({ id: `page:${page}`, title: label, icon: <PageChip page={page} />, keys: keysOf(page)?.[0], place: "Page", run: () => openAppPage(page) })),
    ...spaces.list
      .filter((each) => each.id !== here)
      .map((each) => ({ id: `space:${each.id}`, title: each.name, also: "switch to space go", icon: <SpaceMark space={each} />, place: "Space", run: () => goSpace(each.id) })),
    ...spaces.list.map((each) => ({ id: `space-settings:${each.id}`, title: `${each.name} settings`, also: "space theme icon view projects", icon: <SpaceMark space={each} />, place: "Space", typed: true, run: () => openSpace(each.id) })),
    // The project in front first, as its settings are listed with nothing typed.
    ...projects
      .toSorted((a, b) => Number(b === front) - Number(a === front))
      .flatMap((project) => [
        { id: `project:${project.id}`, title: `${project.name} settings`, also: "project settings space folder remove", icon: badge(project), place: "Project", typed: project !== front, run: () => openProject(project.id) },
        ...PROJECT_SETTINGS.map(([field, title, also]) => ({ id: `project:${project.id}:${field}`, title, also: `project settings ${also}`, icon: badge(project), place: project.name, typed: true, run: () => openProject(project.id, field) })),
      ]),
    ...SETTINGS_PAGES.map(({ id, label, formerly, icon, tone }) => ({
      id: `settings:${id}`,
      title: id === "general" ? "Settings" : label,
      also: ["settings", id === "general" ? label : "", ...(formerly ?? [])].join(" "),
      icon: <NavBadge icon={icon} tone={tone} />,
      keys: id === "general" ? keysOf("settings")[0] : id === "shortcuts" ? keysOf("shortcuts")[0] : undefined,
      place: "Settings",
      run: () => openSettings(id),
    })),
    // A shortcut's row has its command's own name, which is listed to run.
    ...SETTINGS_PAGES.filter(({ id }) => id !== "shortcuts").flatMap(({ id, label, icon, tone, rows: settings }) =>
      settings.map((row, at) => ({
        id: `setting:${id}:${at}`,
        title: row.label,
        also: [label, row.section ?? "", ...(row.formerly ?? [])].join(" "),
        icon: <NavBadge icon={icon} tone={tone} />,
        place: label,
        typed: true,
        run: () => openSettings(id, row.label, row.detail),
      })),
    ),
    ...agents.map((agent) => ({ id: `agent:${agent.name}`, title: agent.label, also: "provider agent account", icon: <ProviderMark mark={agent.mark} className="size-icon-md" />, place: "Providers", typed: true, run: () => openSettings("providers", undefined, agent.name) })),
    ...spaces.folders.map((folder) => ({
      id: `folder:${folder.id}`,
      title: folder.name,
      also: "folder",
      icon: folder.live ? <LiveIcon live={folder.live} /> : folder.open ? <FolderOpen /> : <Folder />,
      place: (folder.project && projectOf.get(folder.project)?.name) || (spaces.list.find((each) => each.id === folder.space)?.name ?? "Folder"),
      typed: true,
      run: () => openFolder(folder),
    })),
    ...notes.map((note) => {
      const { emoji } = splitHead(note.head);
      return {
        id: `note:${note.project}:${note.id}`,
        title: note.title || UNTITLED_NOTE,
        also: "note",
        icon: emoji ? <span aria-hidden className="text-center leading-none">{emoji}</span> : <PAGES.notes.icon className={PAGES.notes.ink} />,
        place: projectOf.get(note.project)?.name ?? "Notes",
        typed: true,
        run: () => openNote({ project: note.project, note: note.id }),
      };
    }),
    ...(schedules ?? []).filter((each) => !each.archived).map((each) => ({ id: `schedule:${each.id}`, title: each.name, also: "schedule", icon: <PAGES.scheduled.icon className={PAGES.scheduled.ink} />, place: "Scheduled", typed: true, run: () => openScheduled(each.id) })),
    { id: "extensions:skills", title: PLUGINS_ROWS.skill.label, also: "plugins extensions", icon: skill, place: "Plugins", typed: true, run: () => openExtensions({ show: "skill" }) },
    { id: "extensions:servers", title: PLUGINS_ROWS.server.label, also: "plugins extensions", icon: server, place: "Plugins", typed: true, run: () => openExtensions({ show: "server" }) },
    { id: "extensions:browse", title: "Browse plugins", also: "add install catalog extensions", icon: <NavBadge icon={Globe} tone="bg-group-teal" />, place: "Plugins", typed: true, run: () => openExtensions("browse") },
    ...mods.map((mod) => extension(`mod:${mod.id}`, mod.name, <NavBadge {...modStyle(mod.id)} />, "extension")),
    ...items.map((item) => extension(item.key, item.name, item.kind === "skill" ? skill : server, item.kind === "skill" ? "skill" : "server mcp")),
    ...tabs,
    ...pulls.map(pull),
  ];
}
