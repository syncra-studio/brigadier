import { type ComponentProps, type ComponentType, type DragEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { APP_PAGES, type AppPagePinId, DEFAULT_PINS, PIN_WORDS, type Pin, appPageInfo, findNotePin, findPagePin, findWebPin, newPinId, pagePinId, samePlace } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { originOf, useBrowserPages } from "../browser/pages";
import { NavBadge } from "../components/nav";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ask, useDaemon } from "../daemon";
import { newChat, useHomeDraft } from "../home/start";
import { BarChart, Globe, type IconProps, Plugin, Plus, PullRequestOpen, Unpin } from "../icons";
import { BarChartFilled, GlobeFilled, HouseFilled, PluginFilled, PullRequestFilled, StickyNoteFilled } from "../icons/pins";
import { House, StickyNote } from "../icons/tab";
import { deletedNotes, notesPageOf, openNote } from "../notes/route";
import { useSections } from "../pull-requests/sections";
import { useKnownNoteTitle, useNoteEmoji } from "../shell/note-tab";
import { CHAT, HOME, openTab, selectTab, useTabs } from "../shell/tab-store";
import { sheet } from "../settings/plugins-nav";
import { openSettingsRoute, settingsPageOf } from "../settings/shell";
import { SPRINGS, spring } from "./motion";
import type { SessionRow } from "./words";

/*
 * The sidebar's pinned places: app pages, web pages and single notes, the same in every project. Rust owns the list
 * (crates/cli/src/pins.rs); this shows each add, remove and reorder at once and reconciles by id as Rust answers.
 */

type Action = { args: string[]; change: (now: Pin[]) => Pin[]; out?: boolean };
type Offer = { key: string; label: string; icon: ReactNode; onPick: () => void };

let rev: number | null = null;
let rust: Pin[] = [...DEFAULT_PINS];
const pending: Action[] = [];
let shown: Pin[] = rust;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function draw(): void {
  shown = pending.reduce((now, action) => action.change(now), rust);
  for (const listener of listeners) listener();
}

function land(reply: Record<string, any>): void {
  if (rev === null || (typeof reply.rev === "number" && reply.rev >= rev)) {
    rev = typeof reply.rev === "number" ? reply.rev : (rev ?? 0);
    if (Array.isArray(reply.pins)) rust = reply.pins as Pin[];
  }
  draw();
}

const read = () => ask({ op: "run", args: ["pins"] }, (reply) => reply.ok && land(reply));

function pump(): void {
  const action = pending[0];
  if (!action || action.out) return;
  action.out = true;
  ask({ op: "run", args: ["pins", ...action.args] }, (reply) => {
    if (pending[0] !== action) return;
    if (reply.error === "disconnected") return void (action.out = false);
    pending.shift();
    if (reply.ok) land(reply);
    else (draw(), showToast(PIN_WORDS.failed(String(reply.error ?? "it failed")), { tone: "error" }), read());
    pump();
  });
}

function act(action: Action): void {
  pending.push(action);
  draw();
  pump();
}

export const usePins = (): Pin[] => useSyncExternalStore(subscribe, () => shown);
export { findNotePin, findPagePin, findWebPin };

function usePinsFromRust(): void {
  const { daemon } = useDaemon();
  useEffect(() => {
    if (!daemon) return;
    read();
    pump();
    const onFocus = () => pending.length === 0 && read();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [daemon]);
}

function addPin(pin: Pin): void {
  act({
    args: ["add", JSON.stringify(pin)],
    change: (now) => {
      const at = now.findIndex((each) => each.id === pin.id || samePlace(each, pin));
      return at >= 0 ? now.with(at, { ...now[at]!, ...pin, id: now[at]!.id } as Pin) : [...now, pin];
    },
  });
}

export const pinPage = (page: AppPagePinId) => addPin({ id: pagePinId(page), kind: "page", page });

export function pinWeb(url: string, label?: string, icon?: string | null): void {
  if (!/^https?:\/\//i.test(url)) return;
  addPin({ id: newPinId(), kind: "web", url, label: label?.trim() || shownAddress(url, false), ...(icon ? { icon } : {}) });
}

export function pinNote(project: string, note: string, label: string, emoji?: string | null): void {
  if (!note) return;
  addPin({ id: newPinId(), kind: "note", project, note, label: label.trim() || UNTITLED_NOTE, ...(emoji ? { emoji } : {}) });
}

export const unpin = (id: string) => act({ args: ["remove", id], change: (now) => now.filter((each) => each.id !== id) });

export function orderPins(ids: string[]): void {
  const rank = (id: string) => {
    const at = ids.indexOf(id);
    return at < 0 ? ids.length : at;
  };
  act({ args: ["order", ...ids], change: (now) => now.toSorted((a, b) => rank(a.id) - rank(b.id)) });
}

export function toggleWebPin(url: string, label?: string, icon?: string | null): void {
  const existing = findWebPin(shown, url);
  if (existing) unpin(existing.id);
  else pinWeb(url, label, icon);
}

export function toggleNotePin(project: string, note: string, label: string, emoji?: string | null): void {
  const existing = findNotePin(shown, project, note);
  if (existing) unpin(existing.id);
  else pinNote(project, note, label, emoji);
}

export function dropNotePin(note: string): void {
  for (const pin of shown) if (pin.kind === "note" && pin.note === note) unpin(pin.id);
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
  const pins = usePins();
  const hash = useHash();
  const reviews = useSections(REVIEW).read?.found[REVIEW[0]!]?.prs.length ?? 0;
  const browserPages = useBrowserPages();
  const homeProject = useHomeDraft().project ?? "";
  const extensionsOpen = sheet.use().open;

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

  const isLit = (pin: Pin): boolean => {
    if (pin.kind === "page") return currentAppPage === pin.page;
    if (pin.kind === "web") return Boolean(frontWebUrl) && frontWebUrl === pin.url;
    return activeNote !== null && activeNote.project === pin.project && activeNote.note === pin.note;
  };

  const openPin = (pin: Pin): void => {
    if (pin.kind === "page") openAppPage(pin.page);
    else if (pin.kind === "web") {
      if (inTabsView) openTab(active ?? HOME, "browser", pin.url);
      else (openTab(HOME, "browser", pin.url), (window.location.hash = ""));
    } else {
      openNote({ project: pin.project, note: pin.note });
    }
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

  let openNowOffer: Offer | null = null;
  if (frontWebUrl && /^https?:\/\//i.test(frontWebUrl) && !findWebPin(pins, frontWebUrl)) {
    const label = frontBrowser?.title?.trim() || shownAddress(frontWebUrl, false);
    const favicon = frontBrowser?.favicon ?? liveIconOf(frontWebUrl);
    openNowOffer = { key: `web:${frontWebUrl}`, label, icon: <WebFavicon src={favicon} className="size-icon-md shrink-0 rounded-xs object-contain" />, onPick: () => pinWeb(frontWebUrl, label, favicon) };
  } else if (activeNote && !findNotePin(pins, activeNote.project, activeNote.note)) {
    const label = activeNoteTitle || UNTITLED_NOTE;
    openNowOffer = {
      key: `note:${activeNote.project}/${activeNote.note}`,
      label,
      icon: activeNoteEmoji ? <span aria-hidden className="w-icon-md shrink-0 text-center leading-none">{activeNoteEmoji}</span> : <StickyNote />,
      onPick: () => pinNote(activeNote.project, activeNote.note, label, activeNoteEmoji),
    };
  } else if (currentAppPage && !findPagePin(pins, currentAppPage)) {
    const info = appPageInfo(currentAppPage);
    openNowOffer = { key: `page:${currentAppPage}`, label: info.label, icon: pageIcon(currentAppPage), onPick: () => pinPage(currentAppPage) };
  }

  const unpinnedPages = APP_PAGES.filter((each) => !findPagePin(pins, each.page) && openNowOffer?.key !== `page:${each.page}`);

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
            {openNowOffer && (
              <>
                <DropdownMenuLabel>{PIN_WORDS.openNow}</DropdownMenuLabel>
                <DropdownMenuItem onClick={openNowOffer.onPick}>
                  {openNowOffer.icon}
                  <span className="min-w-0 flex-1 truncate">{openNowOffer.label}</span>
                </DropdownMenuItem>
              </>
            )}
            {openNowOffer && unpinnedPages.length > 0 && <DropdownMenuSeparator />}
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
            {!openNowOffer && unpinnedPages.length === 0 && <DropdownMenuItem disabled>{PIN_WORDS.nothingToPin}</DropdownMenuItem>}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </nav>
  );
}
