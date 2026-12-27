import { useRef } from "react";

import { copyWithToast } from "../components/copy-button";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../components/menu";
import { ArrowUpRight, Copy, DotsHorizontal, Download, Key, Minus, Pin, Plus, Reload, Search, Settings, Tablet, Terminal, Trash, Unpin } from "../icons";
import { History } from "../icons/note";
import { openBrowserSettings, openVaultSettings } from "../settings/browser-parts";
import { keysOf } from "../shortcuts";
import { findWebPin, toggleWebPin, usePins } from "../sidebar/pins";
import { PIN_WORDS } from "../../../shared/pins";
import { shownAddress } from "./address";
import { changeDev, useBrowserDev } from "./dev";
import { toggleDevice } from "./device-sizes";
import { stepZoom, ZOOM_LEAST, ZOOM_MOST, zoomLabel } from "./keys";

/** The zoom stepper's buttons: faint while they can't act. */
const STEP = "flex size-6 cursor-pointer items-center justify-center hover:bg-fill focus-visible:focus-ring disabled:cursor-default disabled:opacity-disabled disabled:hover:bg-transparent";

/**
 * The ⋯ menu: the page's own actions (Find, Print, DevTools and Zoom, once there is a page), then where
 * the browser's data lives in Settings.
 */
export function BrowserOptions({
  id,
  ready,
  url,
  title,
  favicon,
  zoom,
  onFind,
  onPrint,
  onZoom,
  onBeforeSettings,
  onShelf,
}: {
  id: string;
  /** A page is open to act on. */
  ready: boolean;
  url?: string;
  title?: string;
  favicon?: string | null;
  zoom: number;
  onFind: () => void;
  onPrint: () => void;
  onZoom: (zoom: number) => void;
  /** Before the menu opens Settings. */
  onBeforeSettings?: () => void;
  /** Opens the profile's Library or downloads; absent for a page that keeps none. */
  onShelf?: (shelf: "library" | "downloads") => void;
}) {
  const pins = usePins();
  const dev = useBrowserDev(id);
  const pinnable = Boolean(url && /^https?:\/\//i.test(url));
  const pinned = pinnable ? findWebPin(pins, url!) : undefined;
  // Find in page and the Library put the keyboard in their fields: the menu doesn't take it back to its button.
  const keepFocus = useRef(false);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Browser options" size="icon-md" className="shrink-0 rounded-capsule" />}>
        <DotsHorizontal />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        data-slot="browser-options"
        className="w-browser-menu"
        finalFocus={() => {
          if (!keepFocus.current) return true;
          keepFocus.current = false;
          return false;
        }}
      >
        <DropdownMenuItem
          disabled={!ready}
          className="h-browser-menu-item"
          onClick={() => {
            keepFocus.current = true;
            onFind();
          }}
        >
          <Search aria-hidden />
          Find in page
          <DropdownMenuShortcut>{keysOf("find")[0]}</DropdownMenuShortcut>
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!ready} inset className="h-browser-menu-item" onClick={onPrint}>
          Print
          <DropdownMenuShortcut>{keysOf("print")[0]}</DropdownMenuShortcut>
        </DropdownMenuItem>
        {pinnable && (
          <>
            <DropdownMenuItem
              className="h-browser-menu-item"
              onClick={() => toggleWebPin(url!, title || shownAddress(url!, false), favicon)}
            >
              {pinned ? <Unpin aria-hidden /> : <Pin aria-hidden />}
              {pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites}
            </DropdownMenuItem>
            <DropdownMenuItem className="h-browser-menu-item" onClick={() => copyWithToast(url!, "URL")}>
              <Copy aria-hidden />
              Copy URL
            </DropdownMenuItem>
            <DropdownMenuItem className="h-browser-menu-item" onClick={() => window.brigadier?.openLink(url!)}>
              <ArrowUpRight aria-hidden />
              Open in default browser
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem disabled={!ready} checked={dev.devtools} onCheckedChange={() => changeDev(id, { devtools: !dev.devtools })}>
          <Terminal aria-hidden />
          DevTools
          <DropdownMenuShortcut>{keysOf("devtools")[0]}</DropdownMenuShortcut>
        </DropdownMenuCheckboxItem>
        {dev.devtools && (
          <DropdownMenuItem inset className="h-browser-menu-item" onClick={() => changeDev(id, { dock: dev.dock === "right" ? "bottom" : "right" })}>
            {dev.dock === "right" ? "Dock DevTools below" : "Dock DevTools beside"}
          </DropdownMenuItem>
        )}
        <DropdownMenuCheckboxItem disabled={!ready} checked={dev.device !== null} onCheckedChange={() => toggleDevice(id)}>
          <Tablet aria-hidden />
          Device sizes
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <div role="group" aria-label="Zoom" className="flex h-browser-menu-item items-center gap-1 ps-8 pe-1 text-sm">
          <span className="flex-1">Zoom</span>
          <div className="flex h-browser-zoom items-center rounded-control border border-border bg-fill-subtle text-xs">
            <button type="button" disabled={!ready || zoom <= ZOOM_LEAST} aria-label="Zoom out" onClick={() => onZoom(stepZoom(zoom, -1))} className={`${STEP} rounded-s-control`}>
              <Minus className="size-icon-sm" />
            </button>
            <span data-slot="browser-zoom" aria-live="polite" className="w-browser-zoom-value border-x border-border text-center tabular-nums">
              {zoomLabel(zoom)}
            </span>
            <button type="button" disabled={!ready || zoom >= ZOOM_MOST} aria-label="Zoom in" onClick={() => onZoom(stepZoom(zoom, 1))} className={`${STEP} rounded-e-control`}>
              <Plus className="size-icon-sm" />
            </button>
          </div>
          <button type="button" disabled={!ready || zoom === 1} aria-label="Reset zoom" onClick={() => onZoom(1)} className={`${STEP} rounded-capsule`}>
            <Reload className="size-icon-sm" />
          </button>
        </div>
        <DropdownMenuSeparator />
        {onShelf && (
          <>
            <DropdownMenuItem className="h-browser-menu-item" onClick={() => ((keepFocus.current = true), onShelf("library"))}>
              <History aria-hidden />
              Bookmarks and history
              <DropdownMenuShortcut>{keysOf("library")[0]}</DropdownMenuShortcut>
            </DropdownMenuItem>
            <DropdownMenuItem className="h-browser-menu-item" onClick={() => ((keepFocus.current = true), onShelf("downloads"))}>
              <Download aria-hidden />
              Downloads
            </DropdownMenuItem>
          </>
        )}
        <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.(), openVaultSettings("explorer"))}>
          <Key aria-hidden />
          Brigadier Vault
        </DropdownMenuItem>
        <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.(), openBrowserSettings("import"))}>
          <Download aria-hidden />
          Import from another browser…
        </DropdownMenuItem>
        <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.(), openBrowserSettings("clear"))}>
          <Trash aria-hidden />
          Clear browsing data
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="h-browser-menu-item" onClick={() => (onBeforeSettings?.(), openBrowserSettings())}>
          <Settings aria-hidden />
          Settings
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
