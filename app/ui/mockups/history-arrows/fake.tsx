// Mockup only: the app's frame on fake pages, the titlebar's real Back and Forward walking them, and a swipe's chip
// in a variant's look, driven by a two-finger swipe over the page or by Play, with its states drawn still beside.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipIconButton } from "../../src/components/icon-button";
import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { SidebarPanel, SidebarProvider } from "../../src/components/sidebar";
import { TitlebarTips } from "../../src/components/tooltip";
import { ArrowLeft, ArrowRight, ComposeEditSquare, PullRequestOpen, Sidebar } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";

type Page = { id: string; title: string; detail: string };
const PAGES: Page[] = [
  { id: "new", title: "New chat", detail: "Ask anything, or pick a project." },
  { id: "prs", title: "Pull Requests", detail: "4 open, 2 waiting on you." },
  { id: "notes", title: "Notes", detail: "9 notes in 3 projects." },
  { id: "relay", title: "Relay timeouts", detail: "A chat: seen on slow Wi-Fi after 30s idle." },
  { id: "sound", title: "Onboarding sound", detail: "A chat: shorter, and softer at the end." },
];
const ICONS: Record<string, typeof ComposeEditSquare> = { new: ComposeEditSquare, prs: PullRequestOpen, notes: StickyNote };

const ARM = 120;
// A page can't hear the fingers lift (the app can, from main): here a swipe holds through a rest this long.
const REST_MS = 1500;

export type Chip = { side: -1 | 1; travel: number; gone?: "went" | "short" };

/** A variant's chip: `look` its class, at its window edge by `side`, `travel` in from 0 to 1 (armed). */
export function SwipeChip({ look, chip, still }: { look: string; chip: Chip; still?: boolean }) {
  return (
    <div
      aria-hidden
      className={look}
      data-still={still || undefined}
      data-side={chip.side < 0 ? "back" : "forward"}
      data-armed={chip.travel >= 1 || undefined}
      data-gone={chip.gone}
      data-travel={chip.travel}
    >
      {chip.side < 0 ? <ArrowLeft /> : <ArrowRight />}
    </div>
  );
}

/** Draws a variant: `look` is its chip's class in mockup.css. */
export function show(look: string) {
  function Frame() {
    const [trail, setTrail] = useState({ pages: ["new", "prs", "relay"], at: 2 });
    const here = PAGES.find((each) => each.id === trail.pages[trail.at])!;
    const can = (side: -1 | 1) => (side < 0 ? trail.at > 0 : trail.at < trail.pages.length - 1);
    const step = (side: -1 | 1) => can(side) && setTrail({ ...trail, at: trail.at + side });
    const open = (id: string) => id !== here.id && setTrail({ pages: [...trail.pages.slice(0, trail.at + 1), id], at: trail.at + 1 });
    const [chip, setChip] = useState<Chip | null>(null);
    const swipe = useRef<{ dx: number; timer?: ReturnType<typeof setTimeout> } | null>(null);
    const latest = useRef({ can, step });
    latest.current = { can, step };
    useEffect(() => {
      if (!chip?.gone) return;
      const timer = setTimeout(() => setChip(null), 260);
      return () => clearTimeout(timer);
    }, [chip?.gone]);
    // Back with the fingers moving right, as the app: travel follows deltaX, a pause ends the swipe.
    const end = (dx: number) => {
      const side = dx < 0 ? -1 : 1;
      const went = Math.abs(dx) >= ARM && latest.current.can(side);
      if (went) latest.current.step(side);
      setChip((now) => now && { ...now, gone: went ? "went" : "short" });
    };
    const onWheel = (event: React.WheelEvent) => {
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      swipe.current ??= { dx: 0 };
      clearTimeout(swipe.current.timer);
      swipe.current.dx += event.deltaX;
      const dx = swipe.current.dx;
      const side = dx < 0 ? -1 : 1;
      setChip(latest.current.can(side) ? { side, travel: Math.min(Math.abs(dx) / ARM, 1) } : null);
      swipe.current.timer = setTimeout(() => {
        swipe.current = null;
        end(dx);
      }, REST_MS);
    };
    // Press and drag the page sideways as fingers: held still, the chip stays; let go, it goes or slides back.
    const drag = useRef<{ x: number; dx: number } | null>(null);
    const onPointerDown = (event: React.PointerEvent) => {
      if (event.button !== 0 || (event.target as Element).closest("button, a")) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      drag.current = { x: event.clientX, dx: 0 };
    };
    const onPointerMove = (event: React.PointerEvent) => {
      if (!drag.current) return;
      const dx = drag.current.x - event.clientX;
      drag.current.dx = dx;
      const side = dx < 0 ? -1 : 1;
      setChip(dx !== 0 && latest.current.can(side) ? { side, travel: Math.min(Math.abs(dx) / ARM, 1) } : null);
    };
    const onPointerUp = () => {
      if (!drag.current) return;
      const { dx } = drag.current;
      drag.current = null;
      if (dx !== 0) end(dx);
    };
    const play = (side: -1 | 1) => {
      if (!can(side)) return;
      const to = (from: number, until: number, then: () => void) => {
        let travel = from;
        const tick = setInterval(() => {
          travel = Math.min(travel + 0.06, until);
          setChip({ side, travel });
          if (travel === until) {
            clearInterval(tick);
            then();
          }
        }, 30);
      };
      to(0, 0.5, () => setTimeout(() => to(0.5, 1, () => setTimeout(() => end(side * ARM), 450)), 1500));
    };
    const Icon = ICONS[here.id];
    return (
      <div className="fixed inset-0 select-none" onWheel={onWheel} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
        <SidebarProvider open onOpenChange={() => {}}>
          <SidebarPanel>
            <NavHeader title="Brigadier" />
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
              <NavList>
                {PAGES.slice(0, 3).map((each) => {
                  const Glyph = ICONS[each.id]!;
                  return (
                    <li key={each.id}>
                      <NavRow aria-current={each.id === here.id ? "page" : undefined} onClick={() => open(each.id)}>
                        <Glyph />
                        {each.title}
                      </NavRow>
                    </li>
                  );
                })}
              </NavList>
              <NavSection title="brigadier">
                <NavList>
                  {PAGES.slice(3).map((each) => (
                    <li key={each.id}>
                      <NavRow aria-current={each.id === here.id ? "page" : undefined} onClick={() => open(each.id)}>
                        {each.title}
                      </NavRow>
                    </li>
                  ))}
                </NavList>
              </NavSection>
            </div>
          </SidebarPanel>
          <div className="main-surface relative flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">
            <div className="m-auto flex flex-col items-center gap-2 text-center">
              {Icon && <Icon className="size-icon-lg text-quiet-foreground" />}
              <div className="text-lg font-medium">{here.title}</div>
              <div className="text-sm text-muted-foreground">{here.detail}</div>
              <div className="mt-4 max-w-80 text-xs text-faint-foreground">Swipe two fingers and rest them halfway, or press and drag the page sideways and hold. Or play one, which rests halfway:</div>
              <div className="flex gap-2">
                <button type="button" className="cursor-pointer rounded-capsule border border-border px-3 py-1 text-xs not-disabled:hover:bg-fill disabled:cursor-default disabled:opacity-40" disabled={!can(-1)} onClick={() => play(-1)}>
                  Play Back
                </button>
                <button type="button" className="cursor-pointer rounded-capsule border border-border px-3 py-1 text-xs not-disabled:hover:bg-fill disabled:cursor-default disabled:opacity-40" disabled={!can(1)} onClick={() => play(1)}>
                  Play Forward
                </button>
              </div>
            </div>
            <div className="mockup-stills">
              {[
                { label: "Starting", chip: { side: -1, travel: 0.35 } },
                { label: "Held halfway", chip: { side: -1, travel: 0.5 } },
                { label: "Armed", chip: { side: -1, travel: 1 } },
                { label: "Armed, Forward", chip: { side: 1, travel: 1 } },
              ].map((each) => (
                <figure key={each.label}>
                  <SwipeChip look={look} chip={each.chip as Chip} still />
                  <figcaption>{each.label}</figcaption>
                </figure>
              ))}
            </div>
            {chip && <SwipeChip look={look} chip={chip} />}
          </div>
        </SidebarProvider>
        <div className="titlebar-nav app-no-drag fixed z-20 flex items-center gap-0.5">
          <TitlebarTips>
            <TooltipIconButton look="strip" tooltip="Back" disabled={!can(-1)} onClick={() => step(-1)}>
              <ArrowLeft />
            </TooltipIconButton>
            <TooltipIconButton look="strip" tooltip="Forward" disabled={!can(1)} onClick={() => step(1)}>
              <ArrowRight />
            </TooltipIconButton>
            <TooltipIconButton look="strip" tip={false} tooltip="Hide sidebar">
              <Sidebar />
            </TooltipIconButton>
          </TitlebarTips>
        </div>
      </div>
    );
  }
  createRoot(document.getElementById("root")!).render(<Frame />);
}
