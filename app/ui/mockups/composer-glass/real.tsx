// The composer's glass, drawn on the real shell, sidebar, thread and composer on a fake daemon (../space-shape/real.tsx's
// way), at 1440x900. Not the app.
//   v=today   as it is: the popover at 62% over a blur, the hairline edge, the thread fading out above it
//   v=clear   far more see-through: a white-alpha fill the ground's tint comes through, a sheen lighter at the top,
//             a fine light edge brightest on top; no dark ring, no shadow, no lift
//   v=under   clear, and the thread scrolls on under the composer and blurs through it, with no fade band above it
//   v=rim     under, its edge lit as glass catches light (Apple's and Linear's specular edge): bright along the top-left,
//             gone at the sides, a faint return on the bottom-right
// Where:  at=home | chat | new (⌘K's New session)   tint=strong | pale | none   theme=light   strip=1 (a strip above)
// The light theme is the mockups' own (theme.css's theme-light), which has no thread yet: look at it on Home and ⌘K.
import "../spaces/shim";
import "../../src/panel/git";
import { createRef, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { loadProfile } from "../../src/onboarding/api";
import { GlobalSearch, openSearch } from "../../src/palette/palette";
import { TabBar } from "../../src/shell/tab-bar";
import { HOME } from "../../src/shell/tab-store";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { Pins } from "../../src/sidebar/pins";
import { type Space, TopPill } from "../../src/sidebar/space";
import { Lights } from "../pages/project";
import { WorkingLine } from "../../src/components/thread/work";
import { SessionComposer } from "../../src/session/composer";
import type { Item, Turn } from "../../src/thread/item";
import { type Source, Thread, type ThreadHandle } from "../../src/thread/thread";
import { Caption, Foot, Header } from "../spaces/parts";
import { ALL_ROWS, row, rowsInSpace, WORK } from "../space-shape/data";
import { Column, SpaceList } from "../space-shape/parts";
import { fakeDaemon } from "./fake";

const query = new URLSearchParams(location.search);
const v = query.get("v") ?? "today";
const at = query.get("at") ?? "home";
const tint = query.get("tint") ?? "strong";
const light = query.get("theme") === "light";
const strip = query.get("strip") === "1";
document.documentElement.dataset["glass"] = v;
if (light) document.documentElement.classList.add("theme-light");
// ⌘K opens in New session, as Tab last left it.
localStorage.setItem("commander.mode", JSON.stringify("new"));

const chat = at === "chat";
const active = chat ? "s1" : null;
/** The space's colour: coral, strong; periwinkle, pale; none, the graphite of no project. */
const TINTS: Record<string, string | undefined> = { strong: "0", pale: "8", none: undefined };
const space: Space = { id: WORK.id, project: WORK, rows: rowsInSpace(WORK.id) };
const PROJECTS_IN = [
  { id: "brigadier", open: true },
  { id: "website", open: true },
  { id: "relay", open: false },
];

const files = import.meta.glob<{ items: Item[] }>(["../../../shared/samples/markdown.json", "../../../shared/samples/shell.json", "../../../shared/samples/group.json"], { eager: true, import: "default" });
/** A long thread: the samples twice over as done turns (../pages/thread.tsx's way), then the user's next ask, running. */
const SOURCE: Source = (() => {
  const items: Item[] = [];
  for (const round of ["a", "b"])
    for (const file of Object.values(files)) {
      const base = items.length;
      for (const [at, item] of file.items.entries()) {
        const moved = { ...item, id: `${round}${item.id}`, turnId: "t1", n: base + at + 1 } as Item;
        if (moved.kind === "group") Object.assign(moved, { span: moved.span.map((n) => n + base), steps: moved.steps.map((step) => ({ ...step, n: step.n + base })) });
        items.push(moved);
      }
    }
  items.push({ id: "ask", turnId: "t2", n: items.length + 1, kind: "message", role: "user", text: "Now split the invoice export into one file per month.", streaming: false, origin: "user", sentAt: 1793000600000 } as Item);
  const turns: Turn[] = [
    { id: "t1", status: "done", startedAt: 0, endedAt: 1 },
    { id: "t2", status: "running", startedAt: 2, endedAt: null },
  ];
  const session = { id: "s1", title: "Split invoice export", turns, items };
  return { subscribe: () => () => {}, get: () => session };
})();

const thread = createRef<ThreadHandle>();

function ChatBody() {
  useEffect(() => {
    // Mid-scroll: the last Rust block's top just under the composer's card's, the rest under it. Kept there as rows are
    // drawn and measured (a tab opened behind another draws them only as it shows) till the viewer's first wheel, key,
    // press or touch. By the thread's own scrollBy, as a user's scroll up: it stops following the end.
    const hold = setInterval(() => {
      const top = document.querySelector<HTMLElement>(".content-card [data-slot=composer-card]")?.getBoundingClientRect().top ?? 0;
      const code = [...document.querySelectorAll<HTMLElement>(".content-card .thread-edge-mask pre")].findLast((each) => each.textContent?.includes("fn retry"));
      const by = code ? code.getBoundingClientRect().top - top - 36 : 0;
      if (Math.abs(by) >= 1) thread.current?.scrollBy(by);
    }, 300);
    const stop = () => clearInterval(hold);
    const by = ["wheel", "keydown", "pointerdown", "touchstart"];
    for (const type of by) addEventListener(type, stop, { capture: true, once: true });
    return () => {
      stop();
      for (const type of by) removeEventListener(type, stop, { capture: true });
    };
  }, []);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
        <Thread ref={thread} id="s1" source={SOURCE} footer={<WorkingLine state="live">Reading the export code</WorkingLine>} />
      </div>
      <SessionComposer id="s1" row={row("s1") as unknown as Parameters<typeof SessionComposer>[0]["row"]} offline={false} source={SOURCE} />
    </div>
  );
}

const LOOKS: Record<string, string> = {
  today: "Today: the popover at 62% over a flat ground is one grey field",
  clear: "Clear: a white-alpha fill the ground comes through, a sheen, a fine light edge brightest on top",
  under: "Under: clear, and the thread runs on under the card, blurred through it, no fade band",
  rim: "Rim: under, with its edge lit as glass catches light, top-left bright, a faint return bottom-right",
};
const WHERE: Record<string, string> = { home: "Home", chat: "a chat", new: "⌘K's New session" };

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!chat) setHomeDraft({ project: null });
    loadProfile();
    setTimeout(() => setReady(true), 150);
    if (at === "new") setTimeout(openSearch, 400);
  }, []);
  const owner = active ?? HOME;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={TINTS[tint]} data-library="projects">
        <Column top={<TopPill active={null} onRename={() => {}} />} pins={<Pins active={active} rows={ALL_ROWS} />} header={<Header space={space} />} foot={<Foot icons={[]} />}>
          <SpaceList space={WORK.id} projects={PROJECTS_IN} active={active} layout="first" />
        </Column>
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={owner} archived={false}>
            {ready && (active ? <ChatBody /> : <HomeDraft />)}
          </TabbedMain>
        </div>
        <TabBar owner={owner} row={active ? row(active) : undefined} offline={false} />
        <TitlebarNav hash={active ? `#thread/${active}` : ""} rows={ALL_ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      {ready && <GlobalSearch />}
      <Caption>{`${LOOKS[v] ?? `No view ${v}`} · ${WHERE[at] ?? at}, ${tint} tint${light ? ", light" : ""}${strip ? ", a strip above" : ""}`}</Caption>
    </div>
  );
}

fakeDaemon(strip);
createRoot(document.getElementById("root")!).render(<Page />);
