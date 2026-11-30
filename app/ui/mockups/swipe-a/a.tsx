// Mockup A, "Round arrow": a round floating arrow that slides in from the window's edge with the fingers, and fills
// blue and grows a little once armed; let go armed and it pops and fades as the page goes, short and it springs back.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { TooltipIconButton } from "../../src/components/icon-button";
import {
  NavHeader,
  NavList,
  NavRow,
  NavSection,
} from "../../src/components/nav";
import { SidebarPanel, SidebarProvider } from "../../src/components/sidebar";
import { TitlebarTips } from "../../src/components/tooltip";
import {
  ArrowLeft,
  ArrowRight,
  ComposeEditSquare,
  PullRequestOpen,
  Sidebar,
} from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";

type Gone = "went" | "short";
// Each moment as its still draws it: the travel (1 is armed), and a release's frame part way through its motion.
const MOMENTS: { label: string; swipe: number; gone?: Gone; at?: string }[] = [
  { label: "Fingers just started", swipe: 0.2 },
  { label: "Half way", swipe: 0.5 },
  { label: "Armed", swipe: 1.15 },
  {
    label: "Released armed: goes",
    swipe: 1.15,
    gone: "went",
    at: "opacity: 0.45; scale: 1.32",
  },
  {
    label: "Released short: springs back",
    swipe: 0.6,
    gone: "short",
    at: "--swipe: 0.25",
  },
];

/** The indicator: `swipe` its travel, `side` -1 Back at the left edge, 1 Forward at the right. */
function SwipeRound({
  side,
  swipe,
  gone,
  style,
}: {
  side: -1 | 1;
  swipe: number;
  gone?: Gone;
  style?: React.CSSProperties;
}) {
  return (
    <div
      aria-hidden
      className="swipe-round"
      data-side={side < 0 ? "back" : "forward"}
      data-armed={(swipe >= 1 && gone !== "short") || undefined}
      data-gone={gone}
      style={{ "--swipe": swipe, ...style } as React.CSSProperties}
    >
      {side < 0 ? <ArrowLeft /> : <ArrowRight />}
    </div>
  );
}

// A still's page: lines where a page's text is, so the arrow reads over something.
function StillPage() {
  return (
    <div className="flex flex-col gap-2 p-4 ps-16">
      <div className="h-2.5 w-24 rounded-full bg-fill-hover" />
      <div className="h-2 w-32 rounded-full bg-fill" />
      <div className="h-2 w-28 rounded-full bg-fill" />
      <div className="h-2 w-20 rounded-full bg-fill" />
    </div>
  );
}

type Shown = { id: string; title: string; detail: string };
const PAGES: Shown[] = [
  { id: "new", title: "New chat", detail: "Ask anything, or pick a project." },
  { id: "prs", title: "Pull Requests", detail: "4 open, 2 waiting on you." },
  { id: "notes", title: "Notes", detail: "9 notes in 3 projects." },
  {
    id: "relay",
    title: "Relay timeouts",
    detail: "A chat: seen on slow Wi-Fi after 30s idle.",
  },
  {
    id: "sound",
    title: "Onboarding sound",
    detail: "A chat: shorter, and softer at the end.",
  },
];
const ICONS: Record<string, typeof ComposeEditSquare> = {
  new: ComposeEditSquare,
  prs: PullRequestOpen,
  notes: StickyNote,
};

// The travel (wheel deltaX) that arms, as the app's SWIPE_ARM; past it the fingers move the arrow less and less.
const ARM = 120;
const rubber = (travel: number) =>
  travel <= 1 ? travel : 1 + (travel - 1) / (1 + (travel - 1) * 2);
// A page can't hear the fingers lift (the app hears it from main): here a swipe ends after a rest this long.
const REST_MS = 900;
const GONE_MS = { went: 240, short: 400 };

/** The live window: the app's frame on fake pages, and A's arrow driven as the build would drive it: the wheel and
 *  drag listeners added once, one --swipe set from a ref in a frame, React state only when a page changes. */
function LiveWindow({ light }: { light: boolean }) {
  const [trail, setTrail] = useState({ pages: ["new", "prs", "relay"], at: 2 });
  const here = PAGES.find((each) => each.id === trail.pages[trail.at])!;
  const can = (side: -1 | 1) =>
    side < 0 ? trail.at > 0 : trail.at < trail.pages.length - 1;
  const step = (side: -1 | 1) =>
    can(side) && setTrail({ ...trail, at: trail.at + side });
  const open = (id: string) =>
    id !== here.id &&
    setTrail({
      pages: [...trail.pages.slice(0, trail.at + 1), id],
      at: trail.at + 1,
    });
  const latest = useRef({ can, step });
  latest.current = { can, step };
  const box = useRef<HTMLElement>(null);
  const arrow = useRef<HTMLDivElement>(null);
  const play = useRef<(side: -1 | 1) => void>(() => {});
  useEffect(() => {
    const el = arrow.current!;
    // The swipe now: its travel, its wheel events (a mouse's notch is one, never a swipe), and whether it's a scroll.
    let swipe: { dx: number; events: number; scroll: boolean } | null = null;
    let frame = 0;
    let rest: ReturnType<typeof setTimeout> | undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      frame = 0;
      if (!swipe || swipe.scroll || swipe.events < 2) return;
      const side = swipe.dx < 0 ? -1 : 1;
      const travel = latest.current.can(side)
        ? rubber(Math.abs(swipe.dx) / ARM)
        : 0;
      delete el.dataset.gone;
      el.dataset.side = side < 0 ? "back" : "forward";
      el.toggleAttribute("data-armed", travel >= 1);
      el.style.setProperty("--swipe", String(travel));
    };
    const move = (dx: number) => {
      clearTimeout(gone);
      swipe ??= { dx: 0, events: 0, scroll: false };
      swipe.dx += dx;
      swipe.events++;
      frame ||= requestAnimationFrame(draw);
    };
    const lift = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      const ended = swipe;
      swipe = null;
      if (!ended || ended.scroll || ended.events < 2) return;
      const side = ended.dx < 0 ? -1 : 1;
      const went = Math.abs(ended.dx) >= ARM && latest.current.can(side);
      el.removeAttribute("data-armed");
      if (went) el.setAttribute("data-armed", "");
      el.dataset.gone = went ? "went" : "short";
      // Short: the travel back to 0 under the spring (an inline --swipe outranks the class's).
      if (!went) el.style.setProperty("--swipe", "0");
      if (went) latest.current.step(side);
      gone = setTimeout(
        () => {
          delete el.dataset.gone;
          el.removeAttribute("data-armed");
          el.style.setProperty("--swipe", "0");
        },
        GONE_MS[went ? "went" : "short"],
      );
    };
    // Back with the fingers moving right, as the app. Vertical first, it's a scroll till it ends.
    const onWheel = (event: WheelEvent) => {
      if (!swipe && Math.abs(event.deltaY) >= Math.abs(event.deltaX))
        swipe = { dx: 0, events: 0, scroll: true };
      if (swipe?.scroll) {
        clearTimeout(rest);
        rest = setTimeout(() => (swipe = null), REST_MS);
        return;
      }
      event.preventDefault();
      move(event.deltaX);
      clearTimeout(rest);
      rest = setTimeout(lift, REST_MS);
    };
    // Press and drag the page sideways as fingers: held still, the arrow stays; let go, it goes or springs back.
    let drag: { x: number; at: number } | null = null;
    const onDown = (event: PointerEvent) => {
      if (event.button !== 0 || (event.target as Element).closest("button, a"))
        return;
      box.current!.setPointerCapture(event.pointerId);
      drag = { x: event.clientX, at: event.clientX };
      move(0);
    };
    const onMove = (event: PointerEvent) => {
      if (!drag) return;
      move(drag.at - event.clientX);
      drag.at = event.clientX;
    };
    const onUp = () => {
      if (drag) lift();
      drag = null;
    };
    // Play: fingers half way, a rest, on to armed and past, a rest, lift.
    play.current = (side) => {
      const to = (until: number, then: () => void) => {
        const tick = () => {
          const left = side * until * ARM - (swipe?.dx ?? 0);
          if (Math.abs(left) < 1) return then();
          move(Math.sign(left) * Math.min(Math.abs(left), 4));
          requestAnimationFrame(tick);
        };
        tick();
      };
      move(0);
      to(0.5, () =>
        setTimeout(() => to(1.4, () => setTimeout(lift, 600)), 1200),
      );
    };
    const node = box.current!;
    node.addEventListener("wheel", onWheel, { passive: false });
    node.addEventListener("pointerdown", onDown);
    node.addEventListener("pointermove", onMove);
    node.addEventListener("pointerup", onUp);
    node.addEventListener("pointercancel", onUp);
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("pointerdown", onDown);
      node.removeEventListener("pointermove", onMove);
      node.removeEventListener("pointerup", onUp);
      node.removeEventListener("pointercancel", onUp);
      cancelAnimationFrame(frame);
      clearTimeout(rest);
      clearTimeout(gone);
    };
  }, []);
  const Icon = ICONS[here.id];
  return (
    <section
      ref={box}
      className={
        light ? "mockup-window mockup-light" : "mockup-window bg-background"
      }
    >
      <SidebarProvider open onOpenChange={() => {}}>
        <SidebarPanel>
          <NavHeader title="Brigadier" />
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
            <NavList>
              {PAGES.slice(0, 3).map((each) => {
                const Glyph = ICONS[each.id]!;
                return (
                  <li key={each.id}>
                    <NavRow
                      aria-current={each.id === here.id ? "page" : undefined}
                      onClick={() => open(each.id)}
                    >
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
                    <NavRow
                      aria-current={each.id === here.id ? "page" : undefined}
                      onClick={() => open(each.id)}
                    >
                      {each.title}
                    </NavRow>
                  </li>
                ))}
              </NavList>
            </NavSection>
          </div>
        </SidebarPanel>
        <div className="main-surface relative flex min-w-0 flex-1 flex-col overflow-clip pt-tab-bar">
          <div
            key={here.id}
            className="m-auto flex animate-copied-in flex-col items-center gap-2 text-center"
          >
            {Icon && <Icon className="size-icon-lg text-quiet-foreground" />}
            <div className="text-lg font-medium">{here.title}</div>
            <div className="text-sm text-muted-foreground">{here.detail}</div>
            <div className="mt-4 max-w-80 text-xs text-faint-foreground">
              Swipe two fingers sideways here, or press and drag the page and
              hold. Or play one, which rests half way:
            </div>
            <div className="flex gap-2">
              {([-1, 1] as const).map((side) => (
                <button
                  key={side}
                  type="button"
                  className="cursor-pointer rounded-capsule border border-border px-3 py-1 text-xs not-disabled:hover:bg-fill disabled:cursor-default disabled:opacity-40"
                  disabled={!can(side)}
                  onClick={() => play.current(side)}
                >
                  {side < 0 ? "Play Back" : "Play Forward"}
                </button>
              ))}
            </div>
          </div>
          <div ref={arrow} aria-hidden className="swipe-round" data-side="back">
            <ArrowLeft className="swipe-back" />
            <ArrowRight className="swipe-forward" />
          </div>
        </div>
      </SidebarProvider>
      <div className="titlebar-nav app-no-drag absolute z-20 flex items-center gap-0.5">
        <TitlebarTips>
          <TooltipIconButton
            look="strip"
            tooltip="Back"
            disabled={!can(-1)}
            onClick={() => step(-1)}
          >
            <ArrowLeft />
          </TooltipIconButton>
          <TooltipIconButton
            look="strip"
            tooltip="Forward"
            disabled={!can(1)}
            onClick={() => step(1)}
          >
            <ArrowRight />
          </TooltipIconButton>
          <TooltipIconButton look="strip" tip={false} tooltip="Hide sidebar">
            <Sidebar />
          </TooltipIconButton>
        </TitlebarTips>
      </div>
    </section>
  );
}

const styleOf = (css?: string) =>
  Object.fromEntries(
    (css ?? "")
      .split(";")
      .filter(Boolean)
      .map((rule) => rule.split(":").map((part) => part.trim())),
  );

function Page() {
  const [light, setLight] = useState(false);
  return (
    <div className="mx-auto flex max-w-[1100px] flex-col gap-6 px-8 py-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg font-medium">
          Swipe indicator · A — Round arrow
        </h1>
        <p className="text-sm text-muted-foreground">
          A round floating arrow slides in from the edge with the fingers;
          armed, it fills blue and grows.
        </p>
      </header>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        Live window
        <button
          type="button"
          className="cursor-pointer rounded-capsule border border-border px-3 py-1 hover:bg-fill"
          onClick={() => setLight(!light)}
        >
          {light ? "Light" : "Dark"}
        </button>
      </div>
      <LiveWindow light={light} />
      {(["Dark", "Light"] as const).map((theme) => (
        <section
          key={theme}
          className={
            theme === "Light"
              ? "mockup-light flex flex-col gap-3 rounded-lg p-4"
              : "flex flex-col gap-3 rounded-lg p-4"
          }
        >
          <h2 className="text-sm font-medium">{theme}</h2>
          <div className="grid grid-cols-5 gap-3">
            {MOMENTS.map((moment) => (
              <figure key={moment.label} className="flex flex-col gap-2">
                <div className="mockup-still">
                  <StillPage />
                  <SwipeRound
                    side={-1}
                    swipe={moment.swipe}
                    gone={moment.gone}
                    style={styleOf(moment.at)}
                  />
                </div>
                <figcaption className="text-xs text-faint-foreground">
                  {moment.label}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      ))}
      <section className="flex flex-col gap-2 text-sm text-muted-foreground">
        <h2 className="text-sm font-medium text-foreground">How it moves</h2>
        <ul className="flex list-disc flex-col gap-1 ps-5">
          <li>
            One <code>--swipe</code> on the arrow, set from a ref in a frame: no
            React state per wheel event, no transition while the fingers lead.
          </li>
          <li>
            Translate, scale and opacity only; eased in so the first fingertip
            of travel already shows it.
          </li>
          <li>
            Past the arm point a rubber band: the arrow follows less and less,
            to half its size again at most.
          </li>
          <li>
            Armed: blue fill, white arrow, a small pop and the arrow leaning the
            way it goes. Let go: it swells and fades as the page goes, or
            springs back past the edge.
          </li>
          <li>
            Reduced motion: it sits still at its place and only fades in, fills
            and fades out.
          </li>
          <li>
            The listeners are added once. Here a pause of {REST_MS} ms stands in
            for the fingers lifting, which the app hears from main.
          </li>
        </ul>
      </section>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
