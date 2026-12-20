// Play: a frame's own live page fills the tab under the Browser tab's own slim toolbar: Back and the steps, the
// direction where the address goes, the sizes, Pick and Chat. Back, Escape or the dark stage round a Tablet or Phone
// page puts it back on the canvas at once. A frame whose page's server is gone has it started again, its picture meanwhile.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { Banner } from "../browser/toolbar-parts";
import { Button } from "../components/button";
import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { ArrowLeft, Chat, ChevronDown, ChevronLeft, ChevronRight, Cursor, Desktop, Grid, Phone, Reload, Tablet } from "../icons";
import { answeringSource } from "../session/decisions";
import { wakePage } from "./acts";
import { pickOnly, setMinichat, setView, useBoard, useSession, useView, viewOf, type Device } from "./board";
import { put } from "./engine";
import { canPlay, closePlay } from "./frame";
import { chainAt, type Spot } from "./page";

const DEVICES = [
  ["desktop", "Desktop", Desktop],
  ["tablet", "Tablet", Tablet],
  ["phone", "Phone", Phone],
] as const;
const CAPSULE = "flex h-control-md shrink-0 items-center rounded-capsule bg-control p-0.5 ring-1 ring-glass-stroke ring-inset";
const Divider = () => <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;

export function PlayLayer() {
  const session = useSession();
  const play = useView((view) => view.play)!;
  const gone = useView((view) => !!view.gone[play.frame]);
  const chat = useView((view) => view.playChat !== "circle");
  const seen = useView((view) => view.seenReply);
  const layer = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<Spot | null>(null);
  const [picks, setPicks] = useState(0);
  const change = (next: Partial<NonNullable<typeof play>>) => setView(session, (view) => ({ play: view.play && { ...view.play, ...next } }));
  // The frames to play, in the board's order: the arrows step through them, each on its own live page.
  const broken = useView((view) => view.broken);
  const board = useBoard((each) => each);
  const frames = board?.frames.filter((each) => canPlay(board, broken, each)) ?? [];
  const at = frames.findIndex((each) => each.id === play.frame);
  const step = (by: number) => at >= 0 && frames.length > 1 && change({ frame: frames[(at + by + frames.length) % frames.length]!.id });
  const f = board?.frames.find((each) => each.id === play.frame);
  // A picture, not a live page: its server is started again by itself once, then on each Reload. By frame: "" while it
  // starts, then why it's still a picture.
  const picture = !!f && (!f.url || gone);
  const [wakes, setWakes] = useState<Record<string, string | undefined>>({});
  const woken = wakes[play.frame];
  const failed = (picture && woken) || "";
  const note = (frame: string, why?: string) => setWakes((all) => ({ ...all, [frame]: why }));
  const wake = async (frame: string) => {
    note(frame, "");
    note(frame, (await wakePage(session, frame)) || "This page's dev server stopped again.");
  };
  useEffect(() => {
    if (picture && woken === undefined) void wake(play.frame);
  }, [picture, woken, play.frame]);
  const reload = () => {
    if (picture) return void (woken && wake(play.frame));
    note(play.frame);
    setView(session, (view) => ({ reloads: { ...view.reloads, [play.frame]: (view.reloads[play.frame] ?? 0) + 1 } }));
  };
  const device: Device = failed ? "desktop" : play.device;
  const pick = play.pick && !failed;
  // A reply came since the chat was last open: the minichat's own count, as a mark.
  const unread = useSyncExternalStore(answeringSource.subscribe, () => {
    const thread = answeringSource.get();
    const last = thread?.id === session ? thread.items.findLast((item) => item.kind === "message" && item.role === "assistant")?.id : undefined;
    return seen !== null && !!last && last !== seen;
  });
  useEffect(() => {
    if (!play.pick) setPicks(0);
    // A page that was clicked keeps the keyboard, and its Esc never comes here: picking takes it back.
    else if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
  }, [play.pick]);
  // The played frame's box is set where this layer's page goes (theme's .play-spot): under the toolbar and the picking
  // banner, whose height is told here.
  useLayoutEffect(() => {
    const room = layer.current?.parentElement;
    const bar = head.current;
    if (!room || !bar) return;
    put(room, { top: bar.offsetHeight, device });
    const watch = new ResizeObserver(([entry]) => put(room, { top: entry!.borderBoxSize[0]!.blockSize }));
    watch.observe(bar);
    return () => watch.disconnect();
  }, [device]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Hidden tabs must not react to keys, and open popovers/menus/dialogs or the minichat take them first.
      if (!layer.current?.checkVisibility() || layer.current.closest("[inert]")) return;
      if (document.querySelector(OVERLAYS)) return;
      if ((e.target instanceof Element && e.target.closest("[data-minichat]")) || document.activeElement?.closest("[data-minichat]")) return;
      if (e.key === "Escape") {
        e.stopPropagation();
        if (viewOf(session).play?.pick && !failed) change({ pick: false });
        else closePlay(session);
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === "r") {
        e.preventDefault();
        reload();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element).closest?.("input, textarea, [contenteditable]")) {
        if (e.key === "h") change({ pick: false });
        if (e.key === "v" && !failed) change({ pick: true });
        if (e.key === "ArrowLeft") step(-1);
        if (e.key === "ArrowRight") step(1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  // The deepest named thing under the pointer, from the page itself.
  const pickAt = async (e: { clientX: number; clientY: number }) => {
    const box = page.current?.getBoundingClientRect();
    if (!box) return null;
    const chain = await chainAt(session, play.frame, [e.clientX - box.left, e.clientY - box.top], true);
    return chain.at(-1) ?? null;
  };
  if (!f) return null;
  const many = frames.length > 1 && at >= 0;
  // The page itself is the canvas's own frame, set in this place; only the toolbar and the pick layer are here.
  return (
    <div ref={layer} className="play-layer pointer-events-none absolute inset-0 z-20">
      <div ref={head} className="pointer-events-auto ground-fill">
        <div className="flex h-panel-header shrink-0 items-center gap-1.5 border-b border-border px-2">
          <div className={CAPSULE}>
            <TooltipIconButton tooltip="Back to canvas" shortcut="Esc" size="icon-md" className="rounded-capsule" onClick={() => closePlay(session)}>
              <ArrowLeft />
            </TooltipIconButton>
            <Divider />
            <TooltipIconButton tooltip="Previous direction" shortcut="←" size="icon-md" className="rounded-capsule" disabled={!many} onClick={() => step(-1)}>
              <ChevronLeft />
            </TooltipIconButton>
            <TooltipIconButton tooltip="Next direction" shortcut="→" size="icon-md" className="rounded-capsule" disabled={!many} onClick={() => step(1)}>
              <ChevronRight />
            </TooltipIconButton>
            <TooltipIconButton tooltip="Reload" shortcut="⌘R" size="icon-md" className="rounded-capsule" onClick={reload}>
              <Reload />
            </TooltipIconButton>
          </div>

          {/* Where the address goes: the direction's name, a menu of the others. */}
          <div className="flex min-w-0 flex-1 justify-center">
            <DropdownMenu>
              <DropdownMenuTrigger className="group/address flex h-control-md w-full max-w-browser-address min-w-0 cursor-pointer items-center rounded-capsule bg-control p-0.5 ring-1 ring-glass-stroke ring-inset hover:bg-fill aria-expanded:bg-fill">
                <span className="flex size-7 shrink-0 items-center justify-center text-toolbar-foreground">
                  <Grid className="size-icon-md" />
                </span>
                <span className="min-w-0 flex-1 truncate text-center text-label">
                  {f.name}
                  {at >= 0 && (
                    <span className="text-faint-foreground">
                      {" "}
                      · Direction {at + 1} of {frames.length}
                    </span>
                  )}
                </span>
                <span className="flex size-7 shrink-0 items-center justify-center text-toolbar-foreground">
                  <ChevronDown className="size-icon-sm" />
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="center" className="w-64">
                <DropdownMenuRadioGroup value={play.frame} onValueChange={(frame) => change({ frame: String(frame) })}>
                  {frames.map((each) => (
                    <DropdownMenuRadioItem key={each.id} value={each.id}>
                      {each.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className={CAPSULE} role="radiogroup" aria-label="Device" title={failed || undefined}>
            {DEVICES.map(([id, label, Icon]) => (
              <TooltipIconButton
                key={id}
                tooltip={label}
                tip={!failed}
                size="icon-md"
                className={cx("rounded-capsule", device === id && "bg-fill text-primary")}
                pressed={device === id}
                disabled={!!failed}
                onClick={() => change({ device: id })}
              >
                <Icon />
              </TooltipIconButton>
            ))}
          </div>
          <span className="flex shrink-0" title={failed || undefined}>
            <TooltipIconButton
              tooltip={pick ? "Stop picking" : "Pick elements for the chat"}
              shortcut="V"
              tip={!failed}
              size="icon-md"
              className={cx("rounded-capsule", pick && "bg-fill text-primary")}
              pressed={pick}
              disabled={!!failed}
              onClick={() => change({ pick: !pick })}
            >
              <Cursor />
            </TooltipIconButton>
          </span>
          <TooltipIconButton
            tooltip={chat ? "Hide the chat" : "Show the chat"}
            size="icon-md"
            className={cx("shrink-0 rounded-capsule", chat && "bg-fill text-primary")}
            pressed={chat}
            dot={!chat && unread ? "bg-ring" : undefined}
            onClick={() => setMinichat(session, { size: chat ? "circle" : "card" })}
          >
            <Chat />
          </TooltipIconButton>
        </div>
        {picture && <Banner text={failed ? `${failed}${f.shot ? " This is its saved picture." : ""}` : "Starting this page…"} />}
        {pick && !picture && (
          <Banner
            text={
              <>
                Click an element in {f.name}. Each pick goes into the chat. <span className="text-muted-foreground">Esc stops.</span>
              </>
            }
          >
            <span className="text-sm text-muted-foreground tabular-nums">{picks === 1 ? "1 pick" : `${picks} picks`}</span>
            <Button size="sm" onClick={() => change({ pick: false })}>
              Done
            </Button>
          </Banner>
        )}
      </div>
      <div ref={page} className="play-page">
        {pick && (
          <div
            className="pointer-events-auto absolute inset-0 cursor-crosshair"
            onPointerMove={(e) => void pickAt(e).then(setHover)}
            onPointerLeave={() => setHover(null)}
            onClick={(e) => {
              // A picture has no elements: its page is still starting.
              if (picture) return;
              // A plain click swaps the pending chip; Shift adds one.
              const how = e.shiftKey ? "add" : "replace";
              setPicks((n) => (how === "add" ? n + 1 : Math.max(n, 1)));
              void pickAt(e).then((hit) => {
                pickOnly(session, hit ? { frame: f.id, name: hit.name, selector: hit.selector } : { frame: f.id, name: f.name, selector: "" }, how);
                setMinichat(session, { size: "card" });
              });
            }}
          />
        )}
        {pick && !picture && hover && (
          <div className="board-place outline-hover" data-x={hover.rect[0]} data-y={hover.rect[1]} data-w={hover.rect[2]} data-h={hover.rect[3]}>
            <span className="outline-size">{hover.name}</span>
          </div>
        )}
      </div>
    </div>
  );
}
