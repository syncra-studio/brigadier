// Play: a frame's own live page fills the tab under the Browser tab's own slim toolbar: Back and the steps, the
// direction where the address goes and the sizes; the minichat floats over it as on the canvas. Back, Escape or the dark stage round a Tablet or Phone
// page puts it back on the canvas at once. A frame whose page's server is gone has it started again, its picture meanwhile.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Banner } from "../browser/toolbar-parts";
import { OVERLAYS } from "../components/composer/decision-parts";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { ArrowLeft, ChevronDown, ChevronLeft, ChevronRight, Desktop, Grid, Phone, Reload, Tablet } from "../icons";
import { wakePage } from "./acts";
import { setView, useBoard, useSession, useView, type Device } from "./board";
import { put } from "./engine";
import { onPageEscape } from "./page";
import { canPlay, closePlay } from "./frame";
import { toBar } from "./minichat";

const DEVICES = [
  ["desktop", "Desktop", Desktop],
  ["tablet", "Tablet", Tablet],
  ["phone", "Phone", Phone],
] as const;
const CAPSULE = "flex h-control-md shrink-0 items-center rounded-capsule bg-control p-0.5 ring-1 ring-glass-stroke ring-inset";
const Divider = () => <span aria-hidden className="mx-1 h-4 w-px shrink-0 bg-border" />;
type Wake = { kind: "waking" | "done" } | { kind: "failed"; why: string };

export function PlayLayer() {
  const session = useSession();
  const play = useView((view) => view.play)!;
  const gone = useView((view) => !!view.gone[play.frame]);
  const layer = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const change = (next: Partial<NonNullable<typeof play>>) => setView(session, (view) => ({ play: view.play && { ...view.play, ...next } }));
  // The frames to play, in the board's order: the arrows step through them, each on its own live page.
  const broken = useView((view) => view.broken);
  const board = useBoard((each) => each);
  const frames = board?.frames.filter((each) => canPlay(board, broken, each)) ?? [];
  const at = frames.findIndex((each) => each.id === play.frame);
  const step = (by: number) => at >= 0 && frames.length > 1 && change({ frame: frames[(at + by + frames.length) % frames.length]!.id });
  const f = board?.frames.find((each) => each.id === play.frame);
  // A picture, not a live page: its server is started again at most once by itself, else on Reload. By frame:
  // "waking" while it starts, "done" once started, else why it failed.
  const picture = !!f && (!f.url || gone);
  const [wakes, setWakes] = useState<Record<string, Wake | undefined>>({});
  const woken = wakes[play.frame];
  const failed = !picture ? "" : woken?.kind === "failed" ? woken.why : woken?.kind === "done" ? "This page's dev server stopped again." : "";
  const note = (frame: string, next?: Wake) => setWakes((all) => ({ ...all, [frame]: next }));
  const wake = async (frame: string) => {
    note(frame, { kind: "waking" });
    const why = await wakePage(session, frame);
    note(frame, why ? { kind: "failed", why } : { kind: "done" });
  };
  useEffect(() => {
    if (picture && woken === undefined) void wake(play.frame);
  }, [picture, woken, play.frame]);
  const reload = () => {
    if (picture) return void (woken?.kind !== "waking" && wake(play.frame));
    note(play.frame);
    setView(session, (view) => ({ reloads: { ...view.reloads, [play.frame]: (view.reloads[play.frame] ?? 0) + 1 } }));
  };
  const device: Device = failed ? "desktop" : play.device;
  // The played frame's box is set under the toolbar and its banner (theme's .play-spot), whose height is told here.
  useLayoutEffect(() => {
    const room = layer.current?.parentElement;
    const bar = head.current;
    if (!room || !bar) return;
    put(room, { top: bar.offsetHeight, device });
    const watch = new ResizeObserver(([entry]) => put(room, { top: entry!.borderBoxSize[0]!.blockSize }));
    watch.observe(bar);
    return () => watch.disconnect();
  }, [device]);
  // Its frame gone from the board (another build, a drop): back to the canvas.
  useLayoutEffect(() => {
    if (!f) closePlay(session);
  }, [f, session]);
  // Hidden tabs must not react to keys, and open popovers/menus/dialogs take them first.
  const heeds = () => !!layer.current?.checkVisibility() && !layer.current.closest("[inert]") && !document.querySelector(OVERLAYS);
  // A clicked page holds the keyboard and passes no keys up: main tells of its Escape, which folds an open thread first.
  useEffect(() => onPageEscape(() => heeds() && (toBar(session, layer.current!.parentElement!) || closePlay(session))), [session]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !heeds()) return;
      // The minichat takes keys first: Escape folds its open thread, then leaves its field, then Play.
      const inChat = (e.target instanceof Element && e.target.closest("[data-minichat]")) || document.activeElement?.closest("[data-minichat]");
      if (inChat && (e.key !== "Escape" || inChat.querySelector("[data-open]"))) return;
      const field = inChat && e.target instanceof Element && e.target.closest<HTMLElement>("input, textarea, [contenteditable]");
      if (field) return field.blur();
      if (e.key === "Escape") {
        e.stopPropagation();
        closePlay(session);
      } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key === "r") {
        e.preventDefault();
        reload();
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && !(e.target as Element).closest?.("input, textarea, [contenteditable]")) {
        if (e.key === "ArrowLeft") step(-1);
        if (e.key === "ArrowRight") step(1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!f) return null;
  const many = frames.length > 1 && at >= 0;
  // The page itself is the canvas's own frame, set in this place; only the toolbar is here.
  return (
    <div ref={layer} className="pointer-events-none absolute inset-0 z-20">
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
        </div>
        {picture && <Banner text={failed ? `${failed}${f.shot ? " This is its saved picture." : ""}` : "Starting this page…"} />}
      </div>
    </div>
  );
}
