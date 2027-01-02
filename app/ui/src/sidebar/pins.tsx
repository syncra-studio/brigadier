import { type MouseEvent, type ReactNode, useLayoutEffect, useState, useSyncExternalStore } from "react";

import { type AppPagePinId, PIN_WORDS, type Pin, type Place, appPageInfo, findPin, placeOf } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { openLink, swapped } from "../browser/links";
import { originOf, useBrowserPages } from "../browser/pages";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { bootOnShow } from "../device/live";
import { toPanel, useDeviceName, useViews } from "../device/views";
import { Chat } from "../icons/thread";
import { Phone } from "../icons/settings";
import { showProject } from "../projects/store";
import { settingsPage } from "../settings/pages";
import { tabName } from "../shell/other-tab";
import { ProjectBadge, SidebarMark } from "./row";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useDaemonProjects, useDaemonSpaces, useRow } from "../daemon";
import { useRowsWord } from "../daemon-hooks";
import { newSession, useHomeDraft } from "../home/start";
import { Folder as FolderIcon, Globe } from "../icons";
import { StarFilled } from "../icons/composer";
import { StickyNote } from "../icons/tab";
import { deletedNotes, notesPageOf, openNote, openNotes } from "../notes/route";
import { useKnownNoteTitle, useNoteEmoji, useNoteProject } from "../shell/note-tab";
import { CHAT, HOME, openFile, openTab, ownerAt, pageAt, runAt, selectTab, type TabKind, tabsRead, useStrip } from "../shell/tab-store";
import { modStyle, pluginsAt, pluginsRoute } from "../settings/plugins-nav";
import { openSettingsRoute, settingsPageOf } from "../settings/shell";
import { openScheduled } from "../scheduled/route";
import { useWaitingRuns } from "../scheduled/store";
import { setSpaceHere } from "./here";
import { LiveIcon } from "./live";
import { LiveFolderTile } from "./live-tile";
import { usePinDrag } from "./pin-drag";
import { PAGE_LOOKS, pageIcon, SETTINGS_INKS, tabIcon } from "./pins-look";
import { heldAs } from "./held";
import { SPRINGS, spring } from "./motion";
import { pinPlace, unpin, usePins, usePinsFromRust } from "./pin-store";
import { openFolder, useSpaces } from "./spaces";
import { type SessionRow, useStatusWords } from "./words";
import { useMark } from "../session/turn";

export * from "./pin-store";
export { PageChip } from "./pins-look";

// The sidebar's pinned places, the same in every project, as tiles; the list is pin-store.ts's, kept by Rust.

type Offer = { key: string; place: Place; label: string };
const offerOf = (place: Place, label: string): Offer => ({ key: `${place.kind}:${placeOf(place)}`, place, label });

/** The places in front, offered as ⌘K's pin commands (pinCommands), as frontBranch feeds its PR commands. */
const offered: { current: Offer[] } = { current: [] };
export const pinCommands = (): { id: string; title: string }[] => offered.current.map((each) => ({ id: `pin:${each.key}`, title: PIN_WORDS.pinCommand(each.label) }));
/** Runs one of pinCommands'; false for any other command. */
export function runPinCommand(id: string): boolean {
  if (!id.startsWith("pin:")) return false;
  const offer = offered.current.find((each) => `pin:${each.key}` === id);
  if (offer) pinPlace(offer.place);
  return true;
}

const onHash = (listener: () => void) => (window.addEventListener("hashchange", listener), () => window.removeEventListener("hashchange", listener));
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

/** Opens an app page, from its tile or ⌘K. Notes and Scheduled each with tabs of its own. */
export function openAppPage(page: AppPagePinId): void {
  if (page === "notes") return openNotes();
  if (page === "scheduled") return openScheduled();
  const { hash } = appPageInfo(page);
  const settings = settingsPageOf(hash);
  if (settings === null) window.location.hash = hash;
  else openSettingsRoute(settings);
}

function WebFavicon({ src, className, fallback }: { src: string | null | undefined; className?: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || src === failed) return fallback ?? <Globe className={className} />;
  return <img src={src} alt="" className={className ?? "sidebar-tile-favicon"} onError={() => setFailed(src)} />;
}

/** A chat tile's mark while it runs or needs you, the row's own, in the tile's top end corner. */
function TileMark({ row, active }: { row: SessionRow; active: boolean }) {
  const mark = useMark(row, active);
  const words = useStatusWords(row);
  if (mark !== "working" && mark !== "needs" && mark !== "amber") return null;
  return (
    <span className="absolute top-0.5 end-0.5 flex">
      <SidebarMark mark={mark} label={words ?? ""} row={row} />
    </span>
  );
}

/** A count springs in as it comes. */
const popIn = (el: HTMLElement | null) => void el?.animate([{ opacity: 0, scale: 0.1 }, { opacity: 1, scale: 1 }], spring(SPRINGS.count));

function PinTile({
  pin,
  lit,
  active,
  liveIcon,
  lifted,
  hidden,
  onOpen,
  drag,
}: {
  pin: Pin;
  lit: boolean;
  active: string | null;
  liveIcon: string | null;
  lifted: boolean;
  hidden: boolean;
  onOpen: (event: MouseEvent<HTMLButtonElement>) => void;
  drag: object;
}) {
  const liveNoteTitle = useKnownNoteTitle(pin.kind === "note" ? pin.note : "");
  const liveNoteEmoji = useNoteEmoji(pin.kind === "note" ? pin.note : "");
  const liveDevice = useDeviceName(pin.kind === "device" ? pin.device : undefined);
  const row = useRow(pin.kind === "session" ? pin.session : undefined);
  const projects = useDaemonProjects();
  const { folders } = useSpaces();
  const waiting = useWaitingRuns();
  let fullLabel: string;
  let icon: ReactNode;
  let count = 0;

  if (pin.kind === "page") {
    const info = appPageInfo(pin.page);
    fullLabel = info.label;
    icon = pageIcon(pin.page, PAGE_LOOKS[pin.page].ink);
    if (pin.page === "scheduled") count = waiting.length;
  } else if (pin.kind === "web") {
    const host = shownAddress(pin.url, false);
    fullLabel = pin.label && pin.label !== host ? `${pin.label} · ${host}` : host;
    // No favicon, or one that fails to load: the grey globe.
    icon = <WebFavicon src={pin.icon ?? liveIcon} fallback={<Globe className="text-group-grey" />} />;
  } else if (pin.kind === "session") {
    const project = projects?.find((each) => each.id === row?.project);
    fullLabel = row?.title || pin.label;
    icon = project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat className="text-group-blue" />;
  } else if (pin.kind === "tab") {
    fullLabel = pin.label;
    icon = pin.tabKind === "schedule" ? pageIcon("scheduled", PAGE_LOOKS.scheduled.ink) : tabIcon(pin.tabKind, pin.label);
  } else if (pin.kind === "folder") {
    const folder = folders.find((each) => each.id === pin.folder);
    fullLabel = folder?.name || pin.label;
    icon = folder?.live ? <LiveIcon live={folder.live} /> : <FolderIcon aria-hidden />;
  } else if (pin.kind === "settings") {
    fullLabel = pin.label;
    // An extension's page wears the extension's own picture and colour, as its row in the list does.
    const extension = pluginsAt(pin.route);
    const { icon: Icon, tone } = extension === null ? settingsPage(pin.route) : modStyle((extension.detail ?? "").replace(/^mod:/, ""));
    icon = <Icon className={SETTINGS_INKS[tone]} />;
  } else if (pin.kind === "device") {
    fullLabel = liveDevice || pin.label;
    icon = <Phone className="text-group-indigo" />;
  } else {
    const title = liveNoteTitle || pin.label || UNTITLED_NOTE;
    const emoji = liveNoteEmoji ?? pin.emoji ?? null;
    fullLabel = title;
    icon = emoji ? <span aria-hidden className="text-xl leading-none">{emoji}</span> : <StickyNote className="text-group-yellow" />;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div data-tile-slot={pin.id} data-lifted={lifted || undefined} hidden={hidden} {...drag} />}>
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label={fullLabel} aria-current={lit ? "page" : undefined} className="sidebar-tile w-full" onClick={onOpen} />}>
            {icon}
            {count > 0 && <span ref={popIn} className="sidebar-tile-count">{count > 99 ? "99+" : count}</span>}
            {row && <TileMark row={row} active={active === row.id} />}
          </TooltipTrigger>
          <TooltipContent side="bottom">{fullLabel}</TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => unpin(pin.id)}>
          <StarFilled />
          {PIN_WORDS.unpin}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/**
 * The sidebar's favorites: as many to a row as fit, filling the width. Places come in by drag (pin-drag.ts), ⌘K or a
 * context menu.
 */
export function Pins({ active, rows, row }: { active: string | null; rows: SessionRow[] | undefined; row?: (each: SessionRow, badged: boolean, indent?: number) => ReactNode }) {
  usePinsFromRust();
  const rawPins = usePins();
  const pinnedIds = rawPins.flatMap((pin) => (pin.kind === "session" ? [pin.session] : pin.kind === "tab" && pin.owner ? [pin.owner] : []));
  const pinnedLive = useRowsWord((all) => (all ? pinnedIds.filter((id) => all.some((row) => row.id === id)).join("\0") : "\u0001"));
  const liveSet = pinnedLive === "\u0001" ? null : new Set(pinnedLive ? pinnedLive.split("\0") : []);
  const every = { projects: useDaemonProjects(), folders: useDaemonSpaces().folders };
  const spaces = useSpaces();
  // A pin to a session, project or live folder that's gone shows no more: Rust drops it with the thing (pins.rs), this at once.
  const pins = rawPins.filter((pin) =>
    pin.kind === "session" || (pin.kind === "tab" && pin.owner)
      ? !liveSet || liveSet.has(pin.kind === "session" ? pin.session : pin.owner!)
      : (pin.kind === "note" || pin.kind === "tab") && pin.project
        ? !every.projects || every.projects.some((project) => project.id === pin.project)
        : pin.kind === "folder"
          ? !every.folders || spaces.folders.some((folder) => folder.id === pin.folder && folder.live)
          : true,
  );
  const hash = useHash();
  const devices = useViews();
  const deviceName = useDeviceName(devices.views.active ?? undefined);
  const browserPages = useBrowserPages();
  const homeProject = useHomeDraft().project ?? "";
  const settings = settingsPageOf(hash);
  const plugins = pluginsAt(settings);
  const extension = plugins?.detail ?? null;

  const page = pageAt(hash);
  const run = runAt(hash);
  const inTabsView = run !== null || hash === "" || hash.startsWith("#thread/");
  const tabs = useStrip(inTabsView ? ownerAt(hash) : "");
  const frontTab = inTabsView && tabs.active !== CHAT ? tabs.tabs.find((tab) => tab.id === tabs.active) : undefined;
  const frontBrowser = frontTab?.kind === "browser" ? browserPages.get(frontTab.id) : undefined;
  const frontWebUrl = frontTab?.kind === "browser" ? (frontBrowser?.url || frontTab.target || "") : "";
  const frontProject = active ? (rows?.find((row) => row.id === active)?.project ?? "") : page ? "" : homeProject;
  const openedNote = notesPageOf(hash);
  const frontNoteId = openedNote ? openedNote.note : frontTab?.kind === "note" && frontTab.target && !deletedNotes.has(frontTab.target) ? frontTab.target : "";
  const frontNoteProject = useNoteProject(frontNoteId);
  const activeNote = frontNoteId ? { project: frontNoteProject ?? (openedNote ? openedNote.project : frontProject), note: frontNoteId } : null;
  const activeNoteTitle = useKnownNoteTitle(activeNote?.note ?? "");
  const activeNoteEmoji = useNoteEmoji(activeNote?.note ?? "");

  const currentAppPage: AppPagePinId | null = plugins
    ? "extensions"
    : frontTab || openedNote || run
      ? null
      : page;

  const owner = active ?? "";
  const isLit = (pin: Pin): boolean => {
    if (pin.kind === "page") return currentAppPage === pin.page;
    if (pin.kind === "web") return Boolean(frontWebUrl) && frontWebUrl === pin.url;
    if (pin.kind === "note") return activeNote !== null && activeNote.project === pin.project && activeNote.note === pin.note;
    if (pin.kind === "session") return inTabsView && active === pin.session && !frontTab;
    if (pin.kind === "tab") return frontTab !== undefined && !page && pin.owner === owner && pin.project === (active ? "" : homeProject) && (frontTab.id === pin.tab || (frontTab.kind === pin.tabKind && frontTab.target !== undefined && frontTab.target === pin.target));
    if (pin.kind === "settings") return extension !== null && pluginsAt(pin.route)?.detail === extension;
    return false;
  };

  const openPin = (pin: Pin, event: MouseEvent<HTMLButtonElement>): void => {
    if (pin.kind === "page") openAppPage(pin.page);
    else if (pin.kind === "web") openLink(pin.url, { swap: swapped(event), among: [pin.url], inApp: true });
    else if (pin.kind === "note") openNote({ project: pin.project, note: pin.note });
    else if (pin.kind === "session") (selectTab(pin.session, CHAT), (window.location.hash = `#thread/${encodeURIComponent(pin.session)}`));
    // Pinned while a schedule was a tab of its own.
    else if (pin.kind === "tab" && pin.tabKind === "schedule") openScheduled(pin.target);
    else if (pin.kind === "tab") {
      if (pin.owner) window.location.hash = `#thread/${encodeURIComponent(pin.owner)}`;
      else (newSession(pin.project || null), pin.project && showProject(pin.project, false));
      const at = pin.owner || HOME;
      // Read first, as a session not yet shown has none here; else one of its kind and target, as a reopened terminal.
      void tabsRead(at).then(({ tabs }) => {
        const open = tabs.find((tab) => tab.id === pin.tab) ?? tabs.find((tab) => tab.kind === pin.tabKind && tab.target === pin.target);
        if (open) selectTab(at, open.id);
        else if (pin.tabKind === "file" && pin.target) openFile(at, pin.target, { preview: false });
        else openTab(at, pin.tabKind as TabKind, pin.target);
      });
    }
    else if (pin.kind === "settings") openSettingsRoute(pin.route);
    else if (pin.kind === "device") (bootOnShow.add(pin.device), toPanel(pin.device));
    else {
      // Its space, with it and the folders it's in open.
      const folder = spaces.folders.find((each) => each.id === pin.folder);
      if (!folder) return;
      setSpaceHere(folder.space);
      for (let at: typeof folder | undefined = folder; at; at = spaces.folders.find((each) => each.id === at!.parent)) if (!at.open) openFolder(at, true);
    }
  };

  const { nav, lift, laid, out, zone, tileDrag } = usePinDrag(pins);
  // What's held wears a tile's shape over the grid and a row's off it (held.tsx).
  useLayoutEffect(() => heldAs.set(lift ? (lift.at < 0 ? "row" : "tile") : null), [lift]);

  const liveIconOf = (url: string): string | null => {
    const origin = originOf(url);
    let fallback: string | null = null;
    for (const page of browserPages.values()) {
      if (!page.favicon) continue;
      if (page.url === url) return page.favicon;
      if (!fallback && origin && originOf(page.url) === origin) fallback = page.favicon;
    }
    return fallback;
  };

  // What's in front, each offered once till it's pinned: the front tab's page, note or tab, the extension or
  // device shown, the session, then the app page.
  const offers: Offer[] = [];
  if (frontWebUrl && /^https?:\/\//i.test(frontWebUrl)) {
    const label = frontBrowser?.title?.trim() || shownAddress(frontWebUrl, false);
    const favicon = frontBrowser?.favicon ?? liveIconOf(frontWebUrl);
    offers.push(offerOf({ kind: "web", url: frontWebUrl, label, ...(favicon ? { icon: favicon } : {}) }, label));
  } else if (activeNote) {
    const label = activeNoteTitle || UNTITLED_NOTE;
    offers.push(offerOf({ kind: "note", project: activeNote.project, note: activeNote.note, label, ...(activeNoteEmoji ? { emoji: activeNoteEmoji } : {}) }, label));
  } else if (frontTab && frontTab.kind !== "new" && frontTab.kind !== "browser" && frontTab.kind !== "note" && !page) {
    const label = tabName(frontTab);
    offers.push(offerOf({ kind: "tab", owner, project: active ? "" : homeProject, tab: frontTab.id, tabKind: frontTab.kind, ...(frontTab.target === undefined ? {} : { target: frontTab.target }), label }, label));
  }
  if (extension !== null) {
    const label = extension.replace(/^[^:]*:/, "").replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());
    offers.push(offerOf({ kind: "settings", route: pluginsRoute({ detail: extension }), label }, label));
  }
  if (inTabsView && devices.views.active && deviceName) offers.push(offerOf({ kind: "device", device: devices.views.active, label: deviceName }, deviceName));
  const frontRow = active ? rows?.find((row) => row.id === active) : undefined;
  if (inTabsView && frontRow) offers.push(offerOf({ kind: "session", session: frontRow.id, label: frontRow.title }, frontRow.title));
  if (currentAppPage) offers.push(offerOf({ kind: "page", page: currentAppPage }, appPageInfo(currentAppPage).label));
  const openNow = offers.filter((each) => !findPin(pins, each.place));
  offered.current = openNow;

  return (
    <nav
      ref={nav}
      aria-label={PIN_WORDS.listLabel}
      data-count={Math.max(1, laid.length)}
      className="sidebar-tiles shrink-0"
      {...zone}
    >
      {/* One taken off the grid stays, hidden, so its drag's end still comes. */}
      {(out ? [...laid, out] : laid).map((pin) => {
        const liveFolder = pin.kind === "folder" ? spaces.folders.find((each) => each.id === pin.folder && each.live) : undefined;
        if (pin.kind === "folder" && liveFolder) {
          return (
            <LiveFolderTile
              key={pin.id}
              pin={pin}
              folder={liveFolder}
              lifted={lift?.id === pin.id}
              hidden={pin === out}
              drag={tileDrag(pin)}
              rows={rows}
              row={row}
            />
          );
        }
        return (
          <PinTile
            key={pin.id}
            pin={pin}
            lit={isLit(pin)}
            active={active}
            liveIcon={pin.kind === "web" && !pin.icon ? liveIconOf(pin.url) : null}
            lifted={lift?.id === pin.id}
            hidden={pin === out}
            onOpen={(event) => openPin(pin, event)}
            drag={tileDrag(pin)}
          />
        );
      })}
    </nav>
  );
}
