// A space's chats by what needs you, and what becomes of the Clear line, drawn on the real shell and the real sidebar's
// parts on a fake daemon (../space-shape/real.tsx's way), at 1440x900. Not the app.
// Set 1, Inbox:
//   v=a            today: Projects, the Clear line under the pinned
//   v=inbox-slide  today's Inbox slide, every space's chats by state, to compare
//   v=b            B: the space's own Inbox view, the switch on the line under the pinned set to Inbox
//   v=b-projects   B on Projects: the same switch, a dot on Inbox while something there needs you
//   v=b-key        B: the switch's tooltip and key
//   v=b-hold       B: a running chat just asked, the pointer in the list: it holds its place, its mark changed
//   v=b-move       B: the pointer left: it has moved up to Needs you, lit once
//   v=b-keys       B: one-key triage in the row's menu, U and E
//   v=b-empty      B: all caught up
//   v=b-snooze     B, optional: Snooze in the row's menu, and Snoozed folded at the end
//   v=c            C: a Needs you shelf over the groups, only while something needs you
//   v=d            D: Needs you and Working over the line, the groups under it keep the rest
// Set 2, Clear:
//   v=b-clear, b-clear-ask             B: Clear on Quiet's header, pointed at, then asking in place
//   v=clear-group, clear-group-ask     Projects: a group's Clear, pointed at, then asking in place
//   v=clear-menu                       Projects: Clear finished in the space's "…"
//   v=clear-pair                       today's line, a group's Clear and the menu's, side by side
// Any view: `theme=light`, `space=main`. `shot=1`: the view in a 1440x900 frame, for screenshots.
import "../spaces/shim";
import "../../src/panel/git";
import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { SidebarProvider } from "../../src/components/sidebar";
import { HomeDraft } from "../../src/home/home";
import { setHomeDraft } from "../../src/home/start";
import { TabBar } from "../../src/shell/tab-bar";
import { HOME } from "../../src/shell/tab-store";
import { TabbedMain } from "../../src/shell/tab-views";
import { TitlebarNav } from "../../src/shell/titlebar";
import { Pins } from "../../src/sidebar/pins";
import { tintOf } from "../../src/sidebar/row";
import { finished, type Space, TopPill } from "../../src/sidebar/space";
import type { SessionRow } from "../../src/sidebar/words";
import { attentionOf, type Project } from "../../../shared/rows";
import { Lights } from "../pages/project";
import { ThreadBody } from "../pages/thread";
import { BranchPill, Column } from "../space-shape/parts";
import { Caption, Foot, type FootIcon, Header } from "../spaces/parts";
import { ALL_ROWS, fakeDaemon, INBOX_ALL, MAIN, MAIN_SPACE, rowOf, WORK, WORK_ROWS, WORK_SPACE } from "./data";
import { ClearLine, InboxSlide, LiveOnTop, ProjectsList, settled, Shelf, SpaceMenuWithClear, StateList, ViewSwitch } from "./parts";

const params = new URLSearchParams(location.search);
const v = params.get("v") ?? "b";
const light = params.get("theme") === "light";
if (light) document.documentElement.classList.add("theme-light");
const onMain = params.get("space") === "main";
const here = onMain ? MAIN : WORK;
const onInbox = v === "inbox-slide";
/** The chat showing: none in light, which has no thread yet; else a running one in the space. */
const active = light ? null : onMain ? "m3" : "s1";
const BRANCH = "sam/split-invoice-export-by-month";

/** The header and foot take a space drawn as a project: its name, icon and tint. */
const shaped = (each: Space): Space => (each.space ? { ...each, project: { id: each.id, name: each.space.name, icon: each.space.icon, colour: each.space.colour } as Project } : each);
const foot: FootIcon[] = [INBOX_ALL, WORK, MAIN].map((each) => {
  const pressed = onInbox ? !each.space : each.id === here.id;
  if (!each.space) return { space: each, pressed, count: ALL_ROWS.filter((row) => row.id !== active && attentionOf([row], active)).length };
  return { space: shaped(each), pressed, dot: !pressed && attentionOf(each.rows, active) };
});
const spaceBadge = (row: SessionRow) => (WORK_ROWS.includes(row) ? WORK_SPACE : MAIN_SPACE);

// B's chat that changes: Space switcher keys, running, asks a question.
const ASKED = { ...rowOf("b3"), state: "waiting_answer", mark: "needs", running: false, reason: "Ctrl or Alt for the space keys?" } as SessionRow;
const needsHere = here.rows.some((each) => !each.pinned && attentionOf([each], active));
const finishedHere = here.rows.filter(finished).length;

const CAPTIONS: Record<string, string> = {
  a: "A · Today: New chat, the pinned, the Clear line, then Chats and each project as a group",
  "inbox-slide": "Today's Inbox slide (the tray in the foot): every space's chats by state, each row with its space's badge",
  b: "B · The space's own Inbox: the Inbox slide's sections on this space's chats only, each row with its project's badge. Pinned stay on top; a folder's chats show alone",
  "b-projects": "B on Projects: today's groups and folders. The switch takes the Clear line's place; the dot says something in Inbox needs you",
  "b-key": `B: the switch's key, ${"⌘⇧I"}, free today; it flips the space showing between Projects and Inbox`,
  "b-hold": "B: Space switcher keys just asked a question while the pointer is in the list. It keeps its place in Working with its new mark, so nothing moves under a click",
  "b-move": "B: the pointer left the list. The row has slid up to Needs you (200 ms) and is lit once; Working is one shorter",
  "b-keys": "B: one-key triage on the row the keyboard is on, shown in its menu: U marks it unread, E archives it and goes to the next. Neither key is taken",
  "b-empty": "B: all caught up. Nothing needs you, nothing runs; Quiet and its Clear stay below",
  "b-snooze": "B, optional and not asked for: Snooze in a row's menu; a snoozed chat waits folded in Snoozed and comes back on its own",
  c: "C · No modes: a Needs you shelf over the groups, only while something needs you. Its chats stay in their groups as they are, so the groups never shift",
  d: "D · Live on top: Needs you and Working over the line, the groups and folders under it keep the rest. The line now splits live from settled, and Clear sweeps below it",
  "b-clear": "B: Clear on Quiet's header, pointed at: how many it would clear",
  "b-clear-ask": "B: Clear pressed: Quiet's header asks in its place first, as the Clear line does today",
  "clear-group": "Projects, a quieter Clear: on a group's header when pointed at, with the count in its tip; the line under the pinned is a plain hairline",
  "clear-group-ask": "Projects: a group's Clear pressed, asking in its header's place",
  "clear-menu": `Projects, a quieter Clear: Clear ${finishedHere} finished in the space's "…" with its key; the line under the pinned is a plain hairline`,
};

function List() {
  if (onInbox) return <InboxSlide space={INBOX_ALL} active={active} badge={spaceBadge} />;
  switch (v) {
    case "a":
      return <ProjectsList space={here} active={active} line={<ClearLine rows={here.rows} />} />;
    case "b-projects":
      return <ProjectsList space={here} active={active} line={<ViewSwitch view="projects" dot={needsHere} />} />;
    case "c":
      return <ProjectsList space={here} active={active} line={<ClearLine rows={here.rows} />} shelf={<Shelf space={here} active={active} />} />;
    case "clear-group":
    case "clear-group-ask":
      return <ProjectsList space={here} active={active} line={<ViewSwitch view="projects" dot={needsHere} />} clearing={here.projects![0]!.id} asking={v === "clear-group-ask"} />;
    case "clear-menu":
      return <ProjectsList space={here} active={active} line={<ViewSwitch view="projects" dot={needsHere} />} />;
    default:
      return (
        <StateList
          space={here}
          active={active}
          clear={v === "b-clear" ? "hover" : v === "b-clear-ask" ? "ask" : "rest"}
          changed={v === "b-hold" || v === "b-move" ? { as: ASKED, held: v === "b-hold" } : undefined}
          menu={v === "b-keys" ? "b5" : v === "b-snooze" ? "w2" : undefined}
          snooze={v === "b-snooze"}
          caughtUp={v === "b-empty"}
          tip={v === "b-key"}
        />
      );
  }
}

/** D's list: its live sections go between the pinned and the line, so the line sits under them. */
function DList() {
  return <ProjectsList space={here} active={active} line={<><LiveOnTop space={here} active={active} /><ClearLine rows={here.rows.filter(settled)} /></>} rest={settled} />;
}

function Sidebar() {
  const top = active && rowOf(active).project ? <BranchPill branch={BRANCH} /> : <TopPill active={null} onRename={() => {}} />;
  const header = <Header space={onInbox ? INBOX_ALL : shaped(here)} menu={v === "clear-menu" ? <SpaceMenuWithClear count={finishedHere} /> : undefined} menuOpen={v === "clear-menu"} />;
  return (
    <Column top={top} pins={<Pins active={active} rows={ALL_ROWS} />} header={header} foot={<Foot icons={foot} />}>
      {v === "d" ? <DList /> : <List />}
    </Column>
  );
}

function Page() {
  // A step taken once the fake daemon is up, so the composer's first asks aren't refused as disconnected.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!active) setHomeDraft({ project: null });
    setTimeout(() => setReady(true), 150);
  }, []);
  const owner = active ?? HOME;
  const body: ReactNode = active ? <ThreadBody row={rowOf(active)} /> : <HomeDraft />;
  return (
    <div className="fixed inset-0">
      <SidebarProvider open onOpenChange={() => {}} className="frame-ground" data-tint={tintOf(onInbox ? WORK_SPACE : (here.space ?? WORK_SPACE))} data-library="projects">
        <Sidebar />
        <div className="content-card flex min-w-0 flex-1 flex-col overflow-x-clip">
          <TabbedMain owner={owner} archived={false}>
            {ready && body}
          </TabbedMain>
        </div>
        <TabBar owner={owner} row={active ? rowOf(active) : undefined} offline={false} />
        <TitlebarNav hash={active ? `#thread/${active}` : ""} rows={ALL_ROWS} />
      </SidebarProvider>
      <Lights className="fixed top-4 left-4" />
      <Caption>{CAPTIONS[v] ?? `No view ${v}`}</Caption>
    </div>
  );
}

/** The view in a 1440x900 frame; clear-pair: three views' sidebars side by side, each cut at the sidebar's edge. */
function Shot() {
  const at = (view: string) => {
    const next = new URLSearchParams(params);
    next.set("v", view);
    next.delete("shot");
    return `real.html?${next}`;
  };
  if (v !== "clear-pair")
    return (
      <div className="fixed inset-0 bg-ground">
        <iframe title={v} src={at(v)} className="shot-frame" data-shot />
      </div>
    );
  const pairs = [
    ["a", "Today's line"],
    ["clear-group", "On a group, pointed at"],
    ["clear-menu", "In the space's menu"],
  ];
  return (
    <div className="fixed inset-0 bg-ground">
      <div data-shot className="flex w-360 gap-6 p-6">
        {pairs.map(([view, name]) => (
          <figure key={view} className="flex flex-col gap-2">
            <figcaption className="text-xs text-muted-foreground">{name}</figcaption>
            <div className="shot-strip rounded-surface border border-border">
              <iframe title={name} src={at(view!)} className="shot-frame" />
            </div>
          </figure>
        ))}
      </div>
    </div>
  );
}

if (params.has("shot")) createRoot(document.getElementById("root")!).render(<Shot />);
else {
  fakeDaemon();
  createRoot(document.getElementById("root")!).render(<Page />);
}
