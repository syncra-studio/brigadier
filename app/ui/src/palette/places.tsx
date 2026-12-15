// The places ⌘K opens by their own name: pages, settings, spaces, folders, notes, tabs. Each comes from the list its own
// part of the app draws, with the icon it has there, so a new page or setting is found with nothing added here.
import type { ReactNode } from "react";

import { browserPage, useBrowserPages } from "../browser/pages";
import { NavBadge } from "../components/nav";
import { ProviderMark } from "../components/composer/model-picker";
import { newSession } from "../home/start";
import { Clock, Folder, FolderOpen, Globe, House, Mcp, Moon, Stack, StickyNote, ToolsSkills, Tray } from "../icons";
import { useNotes } from "../notes/nav";
import { openNote } from "../notes/route";
import { useAgents } from "../onboarding/api";
import { openMorning } from "../overnight/route";
import { GROUPS } from "../projects/settings";
import type { Project } from "../projects/projects";
import { closeProject, openProject } from "../projects/store";
import { openScheduled } from "../scheduled/route";
import { useScheduled } from "../scheduled/store";
import { SETTINGS_PAGES } from "../settings/pages";
import { PLUGINS_ROWS, useExtensionNames } from "../settings/plugins";
import { modStyle, openExtensions, setCapsView, sheet } from "../settings/plugins-nav";
import { closeSettings, openSettings, openSettingsRoute } from "../settings/shell";
import { TabIcon, tabName } from "../shell/other-tab";
import { allTabs, HOME, selectTab, type Tab, tabsRead } from "../shell/tab-store";
import { keysOf, pressShortcut } from "../shortcuts";
import { expanded } from "../sidebar/groups";
import { ALL, setSpaceHere, spaceHere } from "../sidebar/here";
import { leavePlace } from "../sidebar/in-place";
import { PARTS, showPane } from "../sidebar/library";
import { LiveIcon } from "../sidebar/live";
import { openAppPage, PageChip } from "../sidebar/pins";
import { ProjectBadge } from "../sidebar/row";
import { INBOX } from "../sidebar/space";
import { SpaceMark } from "../sidebar/space-mark";
import { editFolder, editSpace, foldProject, useSpaces } from "../sidebar/spaces";
import type { SessionRow } from "../sidebar/words";
import { splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { APP_PAGES } from "../../../shared/pins";
import type { Command } from "./commands";

/** `place`: what it is or is in, at its row's end. */
export type Place = Command & { place: string };

/** The sidebar's state is its provider's, which the palette sits outside: read off the page, changed by its keys. */
const sidebarIs = (state: string) => document.querySelector(`[data-slot=sidebar-wrapper]${state}`) !== null;
// In view: the sidebar hidden with it open keeps it open.
const LIBRARY_OPEN = "[data-library-open][data-state=expanded]";
/** The sidebar's own lists in view: the Library closed, and the sidebar shown. */
export function showSidebar(): void {
  if (sidebarIs(LIBRARY_OPEN)) pressShortcut("library");
  else if (sidebarIs("[data-state=collapsed]")) pressShortcut("sidebar");
}

/** The sheets over the app closed: they leave only as the hash changes, and a pick may be the place under them. */
export function closeSheets(): void {
  closeSettings();
  closeProject();
  sheet.set({ open: false, detail: null });
}

/** Goes to a chat or Home, a page the Library shows left too, as that also waits for the hash. */
const goTo = (hash: string) => (leavePlace(), void (window.location.hash = hash));
export const openChat = (id: string) => goTo(`#thread/${encodeURIComponent(id)}`);
export const openHome = (project: string | null) => (closeSheets(), leavePlace(), newSession(project));
const badge = (project: Project) => <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />;

/** Every place, the pages first; `front` is the project in front. Mounted only while the palette is open, as it reads the notes and extensions. */
export function usePlaces(rows: SessionRow[], projects: Project[], front: Project | undefined): Place[] {
  const spaces = useSpaces();
  const { schedules } = useScheduled();
  const agents = useAgents().list ?? [];
  const { mods, items } = useExtensionNames();
  const notes = useNotes(["", ...projects.map((each) => each.id)], "").rows ?? [];
  useBrowserPages();
  const projectOf = new Map(projects.map((each) => [each.id, each]));
  const rowOf = new Map(rows.map((each) => [each.id, each]));
  const here = spaceHere();

  const openFolder = (folder: (typeof spaces.folders)[number]) => {
    // Its space, with it and the folders and group it's in open, as its tile opens it.
    setSpaceHere(folder.space);
    for (let at: typeof folder | undefined = folder; at; at = spaces.folders.find((each) => each.id === at!.parent)) if (!at.open) void editFolder(at.id, { open: true });
    const project = folder.project && projectOf.get(folder.project);
    if (project && spaces.folded(project)) void foldProject(project, false);
    if (!folder.project && spaces.list.find((each) => each.id === folder.space)?.folded) void editSpace(folder.space, { folded: false });
    const group = folder.project ?? `chats:${folder.space}`;
    if (!expanded.get().includes(group)) expanded.set([...expanded.get(), group]);
    showSidebar();
  };

  // Home's tabs are kept by its project, a chat's by the chat; a pull request's review draft has no place to open.
  const tabs = allTabs().flatMap(({ owner, tab }): Place[] => {
    const home = owner === HOME || owner.startsWith(`${HOME}:`);
    const project = home ? projectOf.get(owner.slice(HOME.length + 1)) : undefined;
    const row = rowOf.get(owner);
    if (tab.kind === "new" || (home ? owner !== HOME && !project : !row)) return [];
    const run = () => {
      if (!home) return selectTab(owner, tab.id), openChat(owner);
      openHome(project?.id ?? null);
      void tabsRead(HOME).then(() => selectTab(HOME, tab.id));
    };
    return [{ id: `tab:${owner}:${tab.id}`, title: titleOf(tab), also: "tab", icon: <TabIcon owner={owner} tab={tab} />, place: row?.title ?? project?.name ?? "Home", typed: true, run }];
  });
  function titleOf(tab: Tab): string {
    if (tab.kind === "browser") return browserPage(tab.id)?.title || tabName(tab);
    if (tab.kind === "note") return notes.find((each) => each.id === tab.target)?.title || UNTITLED_NOTE;
    return tabName(tab);
  }

  const extension = (id: string, title: string, icon: ReactNode, also: string): Place => ({ id: `extension:${id}`, title, also, icon, place: "Extensions", typed: true, run: () => openSettingsRoute(`plugins/${encodeURIComponent(id)}`) });
  const skill = <NavBadge icon={ToolsSkills} tone="bg-group-orange" />;
  const server = <NavBadge icon={Mcp} tone="bg-group-purple" />;

  return [
    { id: "home", title: "Home", also: "start", icon: <House />, place: "Page", run: () => goTo("") },
    ...APP_PAGES.map(({ page, label }) => ({ id: `page:${page}`, title: label, icon: <PageChip page={page} />, keys: keysOf(page)?.[0], place: "Page", run: () => openAppPage(page) })),
    { id: "morning", title: "Morning summary", also: "overnight compare receipt verdict", icon: <Moon />, place: "Page", run: () => openMorning() },
    { id: "library", title: "Library", also: "projects archive", icon: <Stack />, keys: keysOf("library")[0], place: "Page", run: () => pressShortcut("library") },
    ...PARTS.map(({ pane, label, icon }) => ({
      id: `library:${pane}`,
      title: label,
      also: "library",
      icon,
      place: "Library",
      typed: true,
      run: () => {
        showPane(pane);
        if (!sidebarIs(LIBRARY_OPEN)) pressShortcut("library");
      },
    })),
    ...[{ id: ALL, name: INBOX }, ...spaces.list]
      .filter((each) => each.id !== here)
      .map((each) => ({ id: `space:${each.id}`, title: each.name, also: "switch to space go", icon: "colour" in each ? <SpaceMark space={each} /> : <Tray />, place: "Space", run: () => setSpaceHere(each.id) })),
    // The project in front first, as its General is listed with nothing typed.
    ...projects
      .toSorted((a, b) => Number(b === front) - Number(a === front))
      .flatMap((project) => GROUPS.map(({ id, label, line, icon, tone }) => ({
        id: `project:${project.id}:${id}`,
        title: id === "project" ? "Project settings" : `Project settings › ${label}`,
        also: `${project.name} ${line}`,
        icon: id === "project" ? badge(project) : <NavBadge icon={icon} tone={tone} />,
        place: project.name,
        typed: project !== front || id !== "project",
        run: () => openProject(project.id, id),
      }))),
    // Usage is an app page already, above.
    ...SETTINGS_PAGES.filter(({ id }) => !APP_PAGES.some((each) => each.page === id)).map(({ id, label, formerly, icon, tone }) => ({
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
      icon: folder.live ? <LiveIcon live={folder.live} open={folder.open} /> : folder.open ? <FolderOpen /> : <Folder />,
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
        icon: emoji ? <span aria-hidden className="text-center leading-none">{emoji}</span> : <StickyNote />,
        place: projectOf.get(note.project)?.name ?? "Notes",
        typed: true,
        run: () => openNote({ project: note.project, note: note.id }),
      };
    }),
    ...(schedules ?? []).map((each) => ({ id: `schedule:${each.id}`, title: each.name, also: "schedule", icon: <Clock />, place: "Scheduled", typed: true, run: () => openScheduled(each.id) })),
    { id: "extensions:skills", title: PLUGINS_ROWS.skill.label, also: "extensions", icon: skill, place: "Extensions", typed: true, run: () => (setCapsView({ show: "skill" }), openExtensions()) },
    { id: "extensions:servers", title: PLUGINS_ROWS.server.label, also: "extensions", icon: server, place: "Extensions", typed: true, run: () => (setCapsView({ show: "mcp" }), openExtensions()) },
    { id: "extensions:browse", title: "Browse extensions", also: "add install catalog", icon: <NavBadge icon={Globe} tone="bg-group-teal" />, place: "Extensions", typed: true, run: () => openExtensions("catalog") },
    ...mods.map((mod) => extension(`mod:${mod.id}`, mod.name, <NavBadge {...modStyle(mod.id)} />, "extension")),
    ...items.map((item) => extension(item.key, item.name, item.kind === "skill" ? skill : server, item.kind === "skill" ? "skill" : "server mcp")),
    ...tabs,
  ];
}
