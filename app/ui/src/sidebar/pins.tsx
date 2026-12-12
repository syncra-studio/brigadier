import { type ComponentProps, type ComponentType, type DragEvent, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { APP_PAGES, type AppPagePinId, DEFAULT_PINS, PIN_WORDS, type Pin, appPageInfo, findNotePin, findPagePin, findWebPin, newPinId, pagePinId, samePlace } from "../../../shared/pins";
import { UNTITLED_NOTE } from "../../../shared/notes";
import { shownAddress } from "../browser/address";
import { originOf, useBrowserPages } from "../browser/pages";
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

const onHash = (listener: () => void) => (window.addEventListener("hashchange", listener), () => window.removeEventListener("hashchange", listener));
const useHash = (): string => useSyncExternalStore(onHash, () => window.location.hash);

function pageIcon(page: AppPagePinId): ReactNode {
  if (page === "home") return <House />;
  if (page === "pulls") return <PullRequestOpen />;
  if (page === "extensions") return <Plugin />;
  return <BarChart />;
}

// A tile's coloured chip: the Settings badge's tile, a filled white picture on a theme group colour.
function Chip({ icon: Icon, tone }: { icon: ComponentType<IconProps>; tone: string }) {
  return (
    <span aria-hidden className={`flex size-6 shrink-0 items-center justify-center rounded-sm text-chat-title ${tone}`}>
      <Icon className="size-3.5" />
    </span>
  );
}

const PAGE_CHIPS: Record<AppPagePinId, ReactNode> = {
  home: <Chip icon={HouseFilled} tone="bg-group-blue" />,
  pulls: <Chip icon={PullRequestFilled} tone="bg-group-green" />,
  extensions: <Chip icon={PluginFilled} tone="bg-group-purple" />,
  usage: <Chip icon={BarChartFilled} tone="bg-group-orange" />,
};

function WebFavicon({ src, className, fallback }: { src: string | null | undefined; className?: string; fallback?: ReactNode }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || src === failed) return fallback ?? <Globe className={className} />;
  return <img src={src} alt="" className={className ?? "sidebar-tile-favicon"} onError={() => setFailed(src)} />;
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
  dropSide,
  onOpen,
  drag,
}: {
  pin: Pin;
  lit: boolean;
  reviews: number;
  liveIcon: string | null;
  dropSide: "before" | "after" | undefined;
  onOpen: () => void;
  drag: {
    onDragStart: (event: DragEvent) => void;
    onDragOver: (event: DragEvent<HTMLElement>) => void;
    onDragLeave: (event: DragEvent<HTMLElement>) => void;
    onDrop: (event: DragEvent) => void;
    onDragEnd: () => void;
  };
}) {
  const liveNoteTitle = useKnownNoteTitle(pin.kind === "note" ? pin.note : "");
  const liveNoteEmoji = useNoteEmoji(pin.kind === "note" ? pin.note : "");
  let fullLabel: string;
  let icon: ReactNode;
  let count = 0;

  if (pin.kind === "page") {
    const info = appPageInfo(pin.page);
    fullLabel = info.label;
    icon = PAGE_CHIPS[pin.page];
    if (pin.page === "pulls") count = reviews;
  } else if (pin.kind === "web") {
    const host = shownAddress(pin.url, false);
    fullLabel = pin.label && pin.label !== host ? `${pin.label} · ${host}` : host;
    icon = <WebFavicon src={pin.icon ?? liveIcon} fallback={<Chip icon={GlobeFilled} tone="bg-group-grey" />} />;
  } else {
    const title = liveNoteTitle || pin.label || UNTITLED_NOTE;
    const emoji = liveNoteEmoji ?? pin.emoji ?? null;
    fullLabel = title;
    icon = emoji ? <span aria-hidden className="text-xl leading-none">{emoji}</span> : <Chip icon={StickyNoteFilled} tone="bg-group-yellow" />;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger render={<div draggable {...drag} className="min-w-0" />}>
        <Tooltip>
          <TooltipTrigger render={<button type="button" aria-label={fullLabel} aria-current={lit ? "page" : undefined} data-drop={dropSide} className="sidebar-tile w-full" onClick={onOpen} />}>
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

/** The sidebar's pinned places: 4 to a row, wrapping, ending with a dashed Pin tile. */
export function Pins({ active, rows }: { active: string | null; rows: SessionRow[] | undefined }) {
  usePinsFromRust();
  const pins = usePins();
  const hash = useHash();
  const reviews = useSections(REVIEW).read?.found[REVIEW[0]!]?.prs.length ?? 0;
  const browserPages = useBrowserPages();
  const homeProject = useHomeDraft().project ?? "";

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

  const currentAppPage: AppPagePinId | null =
    hash === "" && !frontTab
      ? "home"
      : hash.startsWith("#pull-requests")
        ? "pulls"
        : hash === "#settings/plugins" || hash.startsWith("#settings/plugins/")
          ? "extensions"
          : hash === "#settings/usage" || hash.startsWith("#settings/usage/")
            ? "usage"
            : null;

  const isLit = (pin: Pin): boolean => {
    if (pin.kind === "page") return currentAppPage === pin.page;
    if (pin.kind === "web") return Boolean(frontWebUrl) && frontWebUrl === pin.url;
    return activeNote !== null && activeNote.project === pin.project && activeNote.note === pin.note;
  };

  const openPin = (pin: Pin): void => {
    if (pin.kind === "page") {
      if (pin.page === "home") (newChat(), selectTab(HOME, CHAT));
      else window.location.hash = appPageInfo(pin.page).hash;
    } else if (pin.kind === "web") {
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

  const dragging = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: "before" | "after" } | null>(null);
  const clearDrop = (event: DragEvent<HTMLElement>) => !event.currentTarget.contains(event.relatedTarget as Node) && setDrop(null);

  const onDragOverTile = (targetId: string, onlyBefore = false) => (event: DragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(PIN_DRAG) || dragging.current === targetId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    const side: "before" | "after" = onlyBefore || event.clientX < box.left + box.width / 2 ? "before" : "after";
    if (drop?.id !== targetId || drop.side !== side) (window.brigadier?.haptic("generic"), setDrop({ id: targetId, side }));
  };

  const onDropOnTile = (targetId: string | null) => (event: DragEvent) => {
    const moved = event.dataTransfer.getData(PIN_DRAG) || dragging.current;
    const atSide = drop?.side;
    setDrop(null);
    dragging.current = null;
    if (!moved || moved === targetId) return;
    const ids = pins.map((each) => each.id);
    if (!ids.includes(moved)) return;
    const rest = ids.filter((each) => each !== moved);
    const index = targetId === null ? rest.length : rest.indexOf(targetId) + (atSide === "after" ? 1 : 0);
    if (index < 0) return;
    const next = rest.toSpliced(index, 0, moved);
    if (next.some((each, at) => each !== ids[at])) orderPins(next);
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
    <nav aria-label={PIN_WORDS.listLabel} className="grid shrink-0 grid-cols-4 gap-1">
      {pins.map((pin) => (
        <PinTile
          key={pin.id}
          pin={pin}
          lit={isLit(pin)}
          reviews={reviews}
          liveIcon={pin.kind === "web" && !pin.icon ? liveIconOf(pin.url) : null}
          dropSide={drop?.id === pin.id ? drop.side : undefined}
          onOpen={() => openPin(pin)}
          drag={{
            onDragStart: (event) => {
              dragging.current = pin.id;
              event.dataTransfer.setData(PIN_DRAG, pin.id);
              event.dataTransfer.effectAllowed = "move";
            },
            onDragOver: onDragOverTile(pin.id),
            onDragLeave: clearDrop,
            onDrop: onDropOnTile(pin.id),
            onDragEnd: () => ((dragging.current = null), setDrop(null)),
          }}
        />
      ))}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          render={
            <AddTileButton
              data-drop={drop?.id === "__end__" ? "before" : undefined}
              onDragOver={onDragOverTile("__end__", true)}
              onDragLeave={clearDrop}
              onDrop={onDropOnTile(null)}
            />
          }
        />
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
    </nav>
  );
}
