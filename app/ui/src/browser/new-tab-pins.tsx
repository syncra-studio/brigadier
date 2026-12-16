import { type FormEvent, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "../components/context-menu";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Plus, Unpin, X } from "../icons";
import { browserAddress } from "./address";
import { hostOf, Mono, type PinnedSite, type TopData } from "./new-tab";

/** Pins and their fill-ins share one row of this many. */
const ROW = 6;

/** One pinned site: its monogram and title, with an unpin on hover and in its menu. */
function PinTile({ site, onOpen, onUnpin }: { site: PinnedSite; onOpen: (url: string) => void; onUnpin: (url: string) => void }) {
  const label = site.title.trim() || hostOf(site.url);
  return (
    <ContextMenu>
      <ContextMenuTrigger
        render={
          <div data-slot="new-tab-pin" data-pinned className="group/pin relative">
            <button
              type="button"
              onClick={() => onOpen(site.url)}
              title={`${label}\n${site.url}`}
              className="flex h-12 w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-session-tab bg-fill-faint px-2.5 text-start transition-colors hover:bg-fill focus-visible:focus-ring"
            >
              <Mono url={site.url} label={label} />
              <span className="min-w-0 flex-1 truncate font-medium">{label}</span>
            </button>
            <button
              type="button"
              aria-label={`Unpin ${label}`}
              title="Unpin"
              onClick={(event) => {
                event.stopPropagation();
                onUnpin(site.url);
              }}
              className="absolute -end-1.5 -top-1.5 flex size-5 cursor-pointer items-center justify-center rounded-capsule bg-popover text-muted-foreground opacity-0 ring-1 ring-border transition-opacity group-hover/pin:opacity-100 hover:bg-fill-hover hover:text-foreground focus-visible:opacity-100 focus-visible:focus-ring"
            >
              <X className="size-icon-xs" />
            </button>
          </div>
        }
      />
      <ContextMenuContent>
        <ContextMenuItem onClick={() => onOpen(site.url)}>Open</ContextMenuItem>
        <ContextMenuItem onClick={() => onUnpin(site.url)}>
          <Unpin aria-hidden />
          Unpin site
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

/** The dashed `+ Pin a site` tile: opens a popover to pin any URL or pick from recent sites and bookmarks. */
function AddPinTile({
  suggestions,
  pinnedUrls,
  onPin,
}: {
  suggestions: readonly PinnedSite[];
  pinnedUrls: ReadonlySet<string>;
  onPin: (url: string, title: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [urlInput, setUrlInput] = useState("");
  const [titleInput, setTitleInput] = useState("");

  const available = suggestions.filter((s) => !pinnedUrls.has(s.url)).slice(0, 5);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const resolved = browserAddress(urlInput.trim());
    if (!resolved || !/^https?:\/\//i.test(resolved)) return;
    onPin(resolved, titleInput.trim() || hostOf(resolved));
    setUrlInput("");
    setTitleInput("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-slot="new-tab-pin-add"
                  className="flex h-12 min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-session-tab border border-dashed border-border text-muted-foreground transition-colors hover:border-input hover:bg-fill-faint hover:text-foreground focus-visible:focus-ring"
                />
              }
            >
              <Plus aria-hidden className="size-icon-sm shrink-0" />
              <span className="truncate text-xs">Pin a site</span>
            </PopoverTrigger>
          }
        />
        <TooltipContent side="bottom">Pin any site to your new tab</TooltipContent>
      </Tooltip>
      <PopoverContent align="start" className="w-72 rounded-menu p-3">
        <form onSubmit={submit} className="flex flex-col gap-2">
          <span className="text-xs font-medium text-foreground">Pin a site</span>
          <Input
            autoFocus
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="URL (e.g. linear.app)"
            aria-label="Site URL"
            className="h-control-sm text-xs"
          />
          <Input
            value={titleInput}
            onChange={(e) => setTitleInput(e.target.value)}
            placeholder="Label (optional)"
            aria-label="Site label"
            className="h-control-sm text-xs"
          />
          <div className="flex justify-end gap-1.5 pt-0.5">
            <Button type="button" size="xs" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="xs" disabled={!urlInput.trim()}>
              Pin site
            </Button>
          </div>
        </form>
        {available.length > 0 && (
          <div className="mt-2.5 flex flex-col gap-1 border-t border-divider pt-2.5">
            <span className="text-2xs font-medium text-quiet-foreground">From recent &amp; bookmarks</span>
            {available.map((item) => (
              <button
                key={item.url}
                type="button"
                onClick={() => {
                  onPin(item.url, item.title);
                  setOpen(false);
                }}
                className="flex h-browser-menu-item cursor-pointer items-center gap-2 rounded-menu-item px-2 text-start text-xs text-foreground hover:bg-fill focus-visible:focus-ring"
              >
                <Mono url={item.url} label={item.title} size="sm" />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
                <Plus aria-hidden className="size-icon-xs shrink-0 text-muted-foreground" />
              </button>
            ))}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** The New tab's pinned strip: the profile's pins, `+ Pin a site`, then sites from recent and bookmarks filling the row. */
export function BrowserPins({
  data,
  onOpen,
  onPin,
  onUnpin,
}: {
  data: TopData;
  onOpen: (url: string) => void;
  onPin: (url: string, title: string) => void;
  onUnpin: (url: string) => void;
}) {
  const seen = new Set<string>();
  const suggestions: PinnedSite[] = [];
  for (const item of [...data.recent, ...data.bookmarks]) {
    const host = hostOf(item.url);
    if (seen.has(host)) continue;
    seen.add(host);
    suggestions.push({ url: item.url, title: item.title.trim() || host });
  }
  const pinnedUrls = new Set(data.pins.map((p) => p.url));
  const pinnedHosts = new Set(data.pins.map((p) => hostOf(p.url)));
  const room = (ROW - ((data.pins.length + 1) % ROW)) % ROW;
  const ideas = suggestions
    .filter((s) => {
      const host = hostOf(s.url).split(":")[0];
      return !pinnedHosts.has(hostOf(s.url)) && host !== "localhost" && host !== "127.0.0.1";
    })
    .slice(0, room);

  return (
    <section aria-label="Pinned sites" data-slot="new-tab-pins" className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-xs font-medium text-muted-foreground">Pinned</h2>
        {ideas.length > 0 ? (
          <span className="truncate text-xs text-quiet-foreground">Suggested from your visits</span>
        ) : data.pins.length === 0 ? (
          <span className="truncate text-xs text-quiet-foreground">Pin sites here, or from Recent below</span>
        ) : null}
      </div>
      <div className="grid grid-cols-3 gap-2.5 @reading:grid-cols-6">
        {data.pins.map((site) => (
          <PinTile key={site.url} site={site} onOpen={onOpen} onUnpin={onUnpin} />
        ))}
        <AddPinTile suggestions={suggestions.slice(0, 8)} pinnedUrls={pinnedUrls} onPin={onPin} />
        {ideas.map((site) => (
          <button
            key={site.url}
            type="button"
            title={`Pin ${site.title}`}
            onClick={() => onPin(site.url, site.title)}
            className="group/idea flex h-12 min-w-0 cursor-pointer items-center gap-2.5 rounded-session-tab ps-2.5 pe-3 text-start text-muted-foreground ring-1 ring-border ring-inset transition-colors hover:bg-fill-faint hover:text-foreground focus-visible:focus-ring"
          >
            <Mono url={site.url} label={site.title} size="sm" />
            <span className="min-w-0 flex-1 truncate">{site.title}</span>
            <Plus aria-hidden className="size-icon-xs shrink-0 text-quiet-foreground group-hover/idea:text-foreground" />
          </button>
        ))}
      </div>
    </section>
  );
}
