import { type ComponentProps, type ComponentType, type DragEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { APP_PAGES, type AppPagePinId, PIN_WORDS, type Pin, type Place, appPageInfo, findPagePin, findPin, placeOf } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { originOf, useBrowserPages } from "../browser/pages";
import { NavBadge } from "../components/nav";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { bootOnShow } from "../device/live";
import { toPanel, useDeviceName, useViews } from "../device/views";
import { FileIcon } from "../icons/file-types";
import { Chat } from "../icons/thread";
import { Phone } from "../icons/settings";
import { showProject } from "../projects/store";
import { prName, prPageHash, prPageOf } from "../pull-requests/route";
import { settingsPage } from "../settings/pages";
import { tabName } from "../shell/other-tab";
import { ProjectBadge } from "./row";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useDaemon } from "../daemon";
import { newChat, newSession, useHomeDraft } from "../home/start";
import { BarChart, Globe, type IconProps, Plugin, Plus, PullRequestOpen, Unpin } from "../icons";
import { BarChartFilled, GlobeFilled, HouseFilled, PluginFilled, PullRequestFilled, StickyNoteFilled } from "../icons/pins";
import { House, StickyNote } from "../icons/tab";
import { deletedNotes, notesPageOf, openNote } from "../notes/route";
import { useSections } from "../pull-requests/sections";
import { useKnownNoteTitle, useNoteEmoji } from "../shell/note-tab";
import { CHAT, HOME, openFile, openTab, selectTab, type TabKind, TAB_KINDS, tabsRead, useTabs } from "../shell/tab-store";
import { modStyle, sheet } from "../settings/plugins-nav";
import { openSettingsRoute, settingsPageOf } from "../settings/shell";
import { SPRINGS, spring } from "./motion";
import { orderPins, pinPage, pinPlace, unpin, usePins, usePinsFromRust } from "./pin-store";
import type { SessionRow } from "./words";

export * from "./pin-store";

// The sidebar's pinned places, the same in every project, as tiles; the list is pin-store.ts's, kept by Rust.

type Offer = { key: string; place: Place; label: string; icon: ReactNode };
const offerOf = (place: Place, label: string, icon: ReactNode): Offer => ({ key: `${place.kind}:${placeOf(place)}`, place, label, icon });

/** The places in front, offered as the + tile's Open now and as ⌘K's pin commands (pinCommands), as frontBranch feeds its PR commands. */
const offered: { current: Offer[] } = { current: [] };
export const pinCommands = (): { id: string; title: string }[] => offered.current.map((each) => ({ id: `pin:${each.key}`, title: PIN_WORDS.pinCommand(each.label) }));
/** Runs one of pinCommands'; false for any other command. */
export function runPinCommand(id: string): boolean {
  if (!id.startsWith("pin:")) return false;
  const offer = offered.current.find((each) => `pin:${each.key}` === id);
  if (offer) pinPlace(offer.place);
  return true;
}

// The Pull requests tile's count: the open PRs waiting on your review, the page's own read.
const REVIEW = ["is:open user-review-requested:@me"];
const PIN_DRAG = "application/x-brigadier-pin";
const ADD_SLOT = "add";

/**
 * Each tile springs from where it shows to its slot when pins move, come or go, or a row takes more or fewer. A
 * width change alone (the sidebar's edge dragged) just follows. The slot holds the layout box; its tile moves.
 */
function useTileMotion(nav: RefObject<HTMLElement | null>): void {
  const last = useRef<{ at: Map<string, DOMRect>; across: number }>({ at: new Map(), across: 0 });
  const moving = useRef(new WeakMap<Element, Animation>());
  const settle = (resized: boolean) => {
    const list = nav.current;
    if (!list) return;
    const box = list.getBoundingClientRect();
    if (!box.width) return;
    const slots = [...list.children] as HTMLElement[];
    const at = new Map<string, DOMRect>();
    for (const slot of slots) {
      const r = slot.getBoundingClientRect();
      at.set(slot.dataset.pinSlot!, new DOMRect(r.x - box.x, r.y - box.y, r.width, r.height));
    }
    const top = [...at.values()][0]?.y ?? 0;
    const across = [...at.values()].filter((each) => Math.abs(each.y - top) < 1).length;
    const was = last.current;
    last.current = { at, across };
    if (was.at.size === 0 || (resized && across === was.across)) return;
    const reflow = [...at].some(([key, now]) => Math.abs((was.at.get(key)?.width ?? now.width) - now.width) > 0.5);
    const motion = spring(reflow ? SPRINGS.tileReflow : SPRINGS.tileMove);
    if (!motion.duration) return;
    for (const slot of slots) {
      const tile = slot.firstElementChild as HTMLElement | null;
      const now = at.get(slot.dataset.pinSlot!)!;
      const then = was.at.get(slot.dataset.pinSlot!);
      if (!tile) continue;
      if (then && Math.abs(then.x - now.x) < 0.5 && Math.abs(then.y - now.y) < 0.5 && Math.abs(then.width - now.width) < 0.5) continue;
      // From where it shows, maybe mid-spring: its old slot plus how far the spring still has it off its slot.
      const shown = tile.getBoundingClientRect();
      const x = then ? then.x + shown.x - box.x - 2 * now.x : 0;
      const y = then ? then.y + shown.y - box.y - 2 * now.y : 0;
      const width = then ? then.width + shown.width - now.width : 0;
      moving.current.get(tile)?.cancel();
      const frames: Keyframe[] = then
        ? [
            { translate: `${x}px ${y}px`, width: `${width}px` },
            { translate: "0px 0px", width: "100%" },
          ]
        : [
            { opacity: 0, scale: 0.8 },
            { opacity: 1, scale: 1 },
          ];
      moving.current.set(tile, tile.animate(frames, motion));
    }
  };
  useLayoutEffect(() => settle(false));
  useEffect(() => {
    const list = nav.current;
    if (!list) return;
    const watch = new ResizeObserver(() => settle(true));
    watch.observe(list);
    return () => watch.disconnect();
  }, []);
}

const onHash = (listener: () => void) => (window.addEventListener("hashchange", listener), () => window.removeEventListener("hashchange", listener));
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

function pageIcon(page: AppPagePinId): ReactNode {
  if (page === "home") return <House />;
  if (page === "pulls") return <PullRequestOpen />;
  if (page === "notes") return <StickyNote />;
  if (page === "extensions") return <Plugin />;
  return <BarChart />;
}

// A tile's colour (a theme group's, over its plain fill) and its filled white picture, 20 across.
const PAGE_TILES: Record<AppPagePinId, { icon: ComponentType<IconProps>; tone: string }> = {
  home: { icon: HouseFilled, tone: "bg-group-blue!" },
  pulls: { icon: PullRequestFilled, tone: "bg-group-green!" },
  notes: { icon: StickyNoteFilled, tone: "bg-group-yellow!" },
  extensions: { icon: PluginFilled, tone: "bg-group-purple!" },
  usage: { icon: BarChartFilled, tone: "bg-group-orange!" },
};

// A Settings page's tone made to win over the tile's own fill, each written out: Tailwind makes only the classes it sees.
const SETTINGS_TONES: Record<string, string> = Object.fromEntries(
  ["bg-group-blue!", "bg-group-brown!", "bg-group-cyan!", "bg-group-green!", "bg-group-grey!", "bg-group-indigo!", "bg-group-orange!", "bg-group-pink!", "bg-group-purple!", "bg-group-red!", "bg-group-teal!"].map((each) => [each.slice(0, -1), each]),
);

/** An app page's chip: its tile's picture on its tile's colour, as ⌘K shows it. */
export const PageChip = ({ page }: { page: AppPagePinId }) => <NavBadge icon={PAGE_TILES[page].icon} tone={PAGE_TILES[page].tone} />;

/** Opens an app page, from its tile or ⌘K. Usage is a Settings page, in Settings' own window; Extensions its sheet here (openSettingsRoute). */
export function openAppPage(page: AppPagePinId): void {
  if (page === "home") return void (newChat(), selectTab(HOME, CHAT));
  const { hash } = appPageInfo(page);
  const settings = settingsPageOf(hash);
  if (settings === null) window.location.hash = hash;
  else openSettingsRoute(settings);
}

function WebFavicon({ src, className, fallback, onFail }: { src: string | null | undefined; className?: string; fallback?: ReactNode; onFail?: (src: string) => void }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || src === failed) return fallback ?? <Globe className={className} />;
  return <img src={src} alt="" className={className ?? "sidebar-tile-favicon"} onError={() => (setFailed(src), onFail?.(src))} />;
}

function AddTileButton(props: ComponentProps<"button">) {
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" data-pin-add aria-label={PIN_WORDS.addTooltip} className="sidebar-tile w-full" {...props} />}>
        <Plus />
      </TooltipTrigger>
      <TooltipContent side="bottom">{PIN_WORDS.addTooltip}</TooltipContent>
    </Tooltip>
  );
}

function PinTile({
  pin,
  lit,
  reviews,
  liveIcon,
  lifted,
  onOpen,
  drag,
}: {
  pin: Pin;
  lit: boolean;
  reviews: number;
  liveIcon: string | null;
  lifted: boolean;
  onOpen: () => void;
  drag: { onDragStart: (event: DragEvent) => void; onDragEnd: () => void };
}) {
  const liveNoteTitle = useKnownNoteTitle(pin.kind === "note" ? pin.note : "");
  const liveNoteEmoji = useNoteEmoji(pin.kind === "note" ? pin.note : "");
  const liveDevice = useDeviceName(pin.kind === "device" ? pin.device : undefined);
  const { rows, projects } = useDaemon();
  const [broken, setBroken] = useState<string | null>(null);
  let fullLabel: string;
  let icon: ReactNode;
  let tone: string | undefined;
  let count = 0;

  if (pin.kind === "page") {
    const info = appPageInfo(pin.page);
    fullLabel = info.label;
    const { icon: Icon, tone: pageTone } = PAGE_TILES[pin.page];
    icon = <Icon aria-hidden />;
    tone = pageTone;
    if (pin.page === "pulls") count = reviews;
  } else if (pin.kind === "web") {
    const host = shownAddress(pin.url, false);
    fullLabel = pin.label && pin.label !== host ? `${pin.label} · ${host}` : host;
    const src = pin.icon ?? liveIcon;
    // No favicon, or one that fails to load: the grey globe, on grey.
    icon = <WebFavicon src={src} fallback={<GlobeFilled aria-hidden />} onFail={setBroken} />;
    if (!src || src === broken) tone = "bg-group-grey!";
  } else if (pin.kind === "session") {
    const row = rows?.find((each) => each.id === pin.session);
    const project = projects?.find((each) => each.id === row?.project);
    fullLabel = row?.title || pin.label;
    icon = project ? <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} /> : <Chat aria-hidden />;
  } else if (pin.kind === "tab") {
    fullLabel = pin.label;
    const Icon = TAB_KINDS[pin.tabKind as TabKind]?.icon ?? Globe;
    icon = pin.tabKind === "file" ? <FileIcon name={pin.label} /> : <Icon aria-hidden />;
  } else if (pin.kind === "project") {
    const project = projects?.find((each) => each.id === pin.project);
    fullLabel = project?.name || pin.label;
    icon = <ProjectBadge id={pin.project} name={fullLabel} icon={project?.icon} colour={project?.colour} size="size-icon-lg text-badge" />;
  } else if (pin.kind === "settings") {
    fullLabel = pin.label;
    // An extension's page wears the extension's own picture and colour, as its row in the sheet does.
    const { icon: Icon, tone: pageTone } = pin.route.startsWith("plugins/") ? modStyle(decodeURIComponent(pin.route.slice("plugins/".length)).replace(/^mod:/, "")) : settingsPage(pin.route);
    icon = <Icon aria-hidden />;
    tone = SETTINGS_TONES[pageTone];
  } else if (pin.kind === "device") {
    fullLabel = liveDevice || pin.label;
    icon = <Phone aria-hidden />;
    tone = "bg-group-indigo!";
  } else if (pin.kind === "pr") {
    fullLabel = pin.label;
    icon = <PullRequestFilled aria-hidden />;
    tone = "bg-group-green!";
  } else {
    const title = liveNoteTitle || pin.label || UNTITLED_NOTE;
    const emoji = liveNoteEmoji ?? pin.emoji ?? null;
    fullLabel = title;
    icon = emoji ? <span aria-hidden className="text-xl leading-none">{emoji}</span> : <StickyNoteFilled aria-hidden />;
    if (!emoji) tone = "bg-group-yellow!";
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div draggable data-pin-slot={pin.id} data-lifted={lifted || undefined} {...drag} />}>
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label={fullLabel} aria-current={lit ? "page" : undefined} data-coloured={tone ? "" : undefined} className={`sidebar-tile w-full ${tone ?? ""}`} onClick={onOpen} />}>
            {icon}
            {count > 0 && <span className="sidebar-tile-count">{count > 99 ? "99+" : count}</span>}
          </TooltipTrigger>
          <TooltipContent side="bottom">{fullLabel}</TooltipContent>
        </Tooltip>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onClick={() => unpin(pin.id)}>
          <Unpin />
          {PIN_WORDS.unpin}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The sidebar's pinned places: rows of at most 4 that fill the width, ending with a dashed Pin tile. */
export function Pins({ active, rows }: { active: string | null; rows: SessionRow[] | undefined }) {
  usePinsFromRust();
  const every = useDaemon();
  // A pin to a session or project that's gone shows no more: Rust drops it with the thing (pins.rs), this at once.
  const pins = usePins().filter((pin) =>
    pin.kind === "session" || (pin.kind === "tab" && pin.owner)
      ? !every.rows || every.rows.some((row) => row.id === (pin.kind === "session" ? pin.session : pin.owner))
      : pin.kind === "project" || ((pin.kind === "note" || pin.kind === "tab") && pin.project)
        ? !every.projects || every.projects.some((project) => project.id === pin.project)
        : true,
  );
  const hash = useHash();
  const devices = useViews();
  const deviceName = useDeviceName(devices.views.active ?? undefined);
  const reviews = useSections(REVIEW).read?.found[REVIEW[0]!]?.prs.length ?? 0;
  const browserPages = useBrowserPages();
  const homeProject = useHomeDraft().project ?? "";
  const extensions = sheet.use();
  const extensionsOpen = extensions.open;
  const extensionRoute = extensionsOpen && extensions.detail ? `plugins/${encodeURIComponent(extensions.detail)}` : null;
  const frontPr = prPageOf(hash) || null;

  const inTabsView = hash === "" || hash.startsWith("#thread/");
  const tabs = useTabs(inTabsView ? (active ?? HOME) : "");
  const frontTab = inTabsView && tabs.active !== CHAT ? tabs.tabs.find((tab) => tab.id === tabs.active) : undefined;
  const frontBrowser = frontTab?.kind === "browser" ? browserPages.get(frontTab.id) : undefined;
  const frontWebUrl = frontTab?.kind === "browser" ? (frontBrowser?.url || frontTab.target || "") : "";
  const frontProject = active ? (rows?.find((row) => row.id === active)?.project ?? "") : homeProject;
  const openNoteOnPage = notesPageOf(hash);
  const activeNote =
    openNoteOnPage && typeof openNoteOnPage !== "string" && !deletedNotes.has(openNoteOnPage.note)
      ? openNoteOnPage
      : frontTab?.kind === "note" && frontTab.target && !deletedNotes.has(frontTab.target)
        ? { project: frontProject, note: frontTab.target }
        : null;
  const activeNoteTitle = useKnownNoteTitle(activeNote?.note ?? "");
  const activeNoteEmoji = useNoteEmoji(activeNote?.note ?? "");

  const currentAppPage: AppPagePinId | null = extensionsOpen
    ? "extensions"
    : hash === "" && !frontTab
      ? "home"
      : hash.startsWith("#pull-requests")
        ? "pulls"
        : openNoteOnPage !== null
          ? "notes"
          : null;

  const owner = active ?? "";
  const isLit = (pin: Pin): boolean => {
    if (pin.kind === "page") return currentAppPage === pin.page;
    if (pin.kind === "web") return Boolean(frontWebUrl) && frontWebUrl === pin.url;
    if (pin.kind === "note") return activeNote !== null && activeNote.project === pin.project && activeNote.note === pin.note;
    if (pin.kind === "session") return inTabsView && active === pin.session && !frontTab;
    if (pin.kind === "tab") return frontTab !== undefined && pin.owner === owner && pin.project === (active ? "" : homeProject) && (frontTab.id === pin.tab || (frontTab.kind === pin.tabKind && frontTab.target !== undefined && frontTab.target === pin.target));
    if (pin.kind === "settings") return extensionRoute === pin.route;
    if (pin.kind === "pr") return frontPr?.toLowerCase() === pin.ref.toLowerCase();
    return false;
  };

  const openPin = (pin: Pin): void => {
    if (pin.kind === "page") openAppPage(pin.page);
    else if (pin.kind === "web") {
      if (inTabsView) openTab(active ?? HOME, "browser", pin.url);
      else (openTab(HOME, "browser", pin.url), (window.location.hash = ""));
    } else if (pin.kind === "note") openNote({ project: pin.project, note: pin.note });
    else if (pin.kind === "session") (selectTab(pin.session, CHAT), (window.location.hash = `#thread/${encodeURIComponent(pin.session)}`));
    else if (pin.kind === "tab") {
      if (pin.owner) window.location.hash = `#thread/${encodeURIComponent(pin.owner)}`;
      else newSession(pin.project || null);
      const at = pin.owner || HOME;
      // Read first, as a session not yet shown has none here; else one of its kind and target, as a reopened terminal.
      void tabsRead(at).then(({ tabs }) => {
        const open = tabs.find((tab) => tab.id === pin.tab) ?? tabs.find((tab) => tab.kind === pin.tabKind && tab.target === pin.target);
        if (open) selectTab(at, open.id);
        else if (pin.tabKind === "file" && pin.target) openFile(at, pin.target, { preview: false });
        else openTab(at, pin.tabKind as TabKind, pin.target);
      });
    } else if (pin.kind === "project") (newSession(pin.project), showProject(pin.project, false));
    else if (pin.kind === "settings") openSettingsRoute(pin.route);
    else if (pin.kind === "device") (bootOnShow.add(pin.device), toPanel(pin.device));
    else window.location.hash = prPageHash(pin.ref);
  };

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

  // A dragged tile lifts out; the rest make room where it would land as the pointer moves, and a drop puts it there.
  const nav = useRef<HTMLElement>(null);
  const dragging = useRef<string | null>(null);
  const [lift, setLift] = useState<{ id: string; at: number } | null>(null);
  const from = lift ? pins.findIndex((each) => each.id === lift.id) : -1;
  const laid = from < 0 ? pins : pins.toSpliced(from, 1).toSpliced(lift!.at, 0, pins[from]!);
  useTileMotion(nav);

  const liftTo = (at: number) => {
    if (!lift || at < 0 || at === lift.at) return;
    window.brigadier?.haptic("generic");
    setLift({ id: lift.id, at });
  };

  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(PIN_DRAG) || !lift) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const over = [...event.currentTarget.children].find((slot) => {
      const box = slot.getBoundingClientRect();
      return event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom;
    }) as HTMLElement | undefined;
    const key = over?.dataset.pinSlot;
    if (key) liftTo(key === ADD_SLOT ? laid.length - 1 : laid.findIndex((each) => each.id === key));
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    const next = laid.map((each) => each.id);
    if (lift && next.some((each, at) => each !== pins[at]?.id)) orderPins(next);
    dragging.current = null;
    setLift(null);
  };

  // What's in front, each offered once till it's pinned: the front tab's page, note or tab, the PR, extension or
  // device shown, the session and its project, then the app page.
  const offers: Offer[] = [];
  if (frontWebUrl && /^https?:\/\//i.test(frontWebUrl)) {
    const label = frontBrowser?.title?.trim() || shownAddress(frontWebUrl, false);
    const favicon = frontBrowser?.favicon ?? liveIconOf(frontWebUrl);
    offers.push(offerOf({ kind: "web", url: frontWebUrl, label, ...(favicon ? { icon: favicon } : {}) }, label, <WebFavicon src={favicon} className="size-icon-md shrink-0 rounded-xs object-contain" />));
  } else if (activeNote) {
    const label = activeNoteTitle || UNTITLED_NOTE;
    const icon = activeNoteEmoji ? <span aria-hidden className="w-icon-md shrink-0 text-center leading-none">{activeNoteEmoji}</span> : <StickyNote />;
    offers.push(offerOf({ kind: "note", project: activeNote.project, note: activeNote.note, label, ...(activeNoteEmoji ? { emoji: activeNoteEmoji } : {}) }, label, icon));
  } else if (frontTab && frontTab.kind !== "new" && frontTab.kind !== "browser" && frontTab.kind !== "note") {
    const label = tabName(frontTab);
    const Icon = TAB_KINDS[frontTab.kind].icon;
    const icon = frontTab.kind === "file" ? <FileIcon name={label} /> : <Icon />;
    offers.push(offerOf({ kind: "tab", owner, project: active ? "" : homeProject, tab: frontTab.id, tabKind: frontTab.kind, ...(frontTab.target === undefined ? {} : { target: frontTab.target }), label }, label, icon));
  }
  if (frontPr) offers.push(offerOf({ kind: "pr", ref: frontPr, label: prName(frontPr) }, prName(frontPr), <PullRequestOpen />));
  if (extensionRoute) {
    const label = extensions.detail!.replace(/^[^:]*:/, "").replaceAll("-", " ").replace(/^./, (first) => first.toUpperCase());
    offers.push(offerOf({ kind: "settings", route: extensionRoute, label }, label, <Plugin />));
  }
  if (inTabsView && devices.views.active && deviceName) offers.push(offerOf({ kind: "device", device: devices.views.active, label: deviceName }, deviceName, <Phone />));
  const frontRow = active ? rows?.find((row) => row.id === active) : undefined;
  if (inTabsView && frontRow) offers.push(offerOf({ kind: "session", session: frontRow.id, label: frontRow.title }, frontRow.title, <Chat />));
  const project = inTabsView ? every.projects?.find((each) => each.id === frontProject) : undefined;
  if (project) offers.push(offerOf({ kind: "project", project: project.id, label: project.name }, project.name, <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />));
  if (currentAppPage) offers.push(offerOf({ kind: "page", page: currentAppPage }, appPageInfo(currentAppPage).label, pageIcon(currentAppPage)));
  const openNow = offers.filter((each) => !findPin(pins, each.place));
  offered.current = openNow;

  const unpinnedPages = APP_PAGES.filter((each) => !findPagePin(pins, each.page) && !openNow.some((offer) => offer.key === `page:${each.page}`));

  return (
    <nav
      ref={nav}
      aria-label={PIN_WORDS.listLabel}
      data-count={pins.length + 1}
      className="sidebar-tiles shrink-0"
      onDragOver={onDragOver}
      onDragLeave={(event) => !event.currentTarget.contains(event.relatedTarget as Node) && liftTo(from)}
      onDrop={onDrop}
    >
      {laid.map((pin, index) => (
        <PinTile
          key={pin.id}
          pin={pin}
          lit={isLit(pin)}
          reviews={reviews}
          liveIcon={pin.kind === "web" && !pin.icon ? liveIconOf(pin.url) : null}
          lifted={lift?.id === pin.id}
          onOpen={() => openPin(pin)}
          drag={{
            onDragStart: (event) => {
              dragging.current = pin.id;
              event.dataTransfer.setData(PIN_DRAG, pin.id);
              event.dataTransfer.effectAllowed = "move";
              // Emptied once the drag has its picture of the tile.
              requestAnimationFrame(() => dragging.current === pin.id && setLift({ id: pin.id, at: index }));
            },
            onDragEnd: () => ((dragging.current = null), setLift(null)),
          }}
        />
      ))}
      <div data-pin-slot={ADD_SLOT}>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<AddTileButton />} />
          <DropdownMenuContent align="start">
            {openNow.length > 0 && (
              <>
                <DropdownMenuLabel>{PIN_WORDS.openNow}</DropdownMenuLabel>
                {openNow.map((offer) => (
                  <DropdownMenuItem key={offer.key} onClick={() => pinPlace(offer.place)}>
                    {offer.icon}
                    <span className="min-w-0 flex-1 truncate">{offer.label}</span>
                  </DropdownMenuItem>
                ))}
              </>
            )}
            {openNow.length > 0 && unpinnedPages.length > 0 && <DropdownMenuSeparator />}
            {unpinnedPages.length > 0 && (
              <>
                <DropdownMenuLabel>{PIN_WORDS.pages}</DropdownMenuLabel>
                {unpinnedPages.map((each) => (
                  <DropdownMenuItem key={each.page} onClick={() => pinPage(each.page)}>
                    {pageIcon(each.page)}
                    {each.label}
                  </DropdownMenuItem>
                ))}
              </>
            )}
            {openNow.length === 0 && unpinnedPages.length === 0 && <DropdownMenuItem disabled>{PIN_WORDS.nothingToPin}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}
