// Mockup A, "PR tabs": the Pull Requests page is its own tab bar. A pinned "Pull requests" tab holds the list; each PR
// opened is a closable tab beside it, holding today's full PR view (landing/pr-tab.tsx). Not the app.
import { type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";

import "./mockup.css";
import { cx } from "../../src/components/cx";
import { EmptyState } from "../../src/components/empty-state";
import { TooltipIconButton } from "../../src/components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../../src/components/menu";
import { Segmented } from "../../src/components/segmented";
import { Select } from "../../src/components/select";
import { ArrowUp, Check, DotsHorizontal, Link, MagnifyingGlassSearch, Minus, Reload } from "../../src/icons";
import { PrTab } from "../../src/landing/pr-tab";
import type { Sends } from "../../src/landing/pr-parts";
import { fakePr } from "./fake";
import { ArrowUpRight, Pin, SettingsSlider, Unpin } from "../../src/icons/sidebar";
import { age } from "../../src/pull-requests/nav-row";
import { pinned, togglePin } from "../../src/pull-requests/route";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../../src/components/context-menu";
import { copyWithToast } from "../../src/components/copy-button";
import { RowAction, RowActionsSlot } from "../../src/components/row-action";
import { showToast, Toaster } from "../../src/components/toast";
import { NavHeader, NavList, NavRow, NavSection } from "../../src/components/nav";
import { SidebarPanel, SidebarProvider } from "../../src/components/sidebar";
import { TooltipProvider } from "../../src/components/tooltip";
import { ComposeEditSquare, Plugin, PullRequestOpen, X } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";
import { Avatar, StateIcon } from "../../src/landing/pr-parts";
import { BUTTON, CLOSE, LOOK, TAB, TITLE, TITLE_CLOSABLE } from "../../src/shell/chat-tab";

const RECENTS = ["Fix a few things", "Relay timeouts", "Onboarding sound", "Phone build 6", "Docs search"];

function Sidebar() {
  const rows = [
    { title: "New chat", Icon: ComposeEditSquare },
    { title: "Notes", Icon: StickyNote },
    { title: "Plugins", Icon: Plugin },
    { title: "Pull requests", Icon: PullRequestOpen, lit: true },
  ];
  return (
    <SidebarPanel>
      <NavHeader title="Brigadier" />
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto ps-2 pt-1 pb-2">
        <NavList>
          {rows.map(({ title, Icon, lit }) => (
            <li key={title}>
              <NavRow aria-current={lit ? "page" : undefined}>
                <Icon />
                {title}
              </NavRow>
            </li>
          ))}
        </NavList>
        <NavSection title="Recents">
          <NavList>
            {RECENTS.map((title) => (
              <li key={title}>
                <NavRow>{title}</NavRow>
              </li>
            ))}
          </NavList>
        </NavSection>
      </div>
    </SidebarPanel>
  );
}

type Show = "all" | "pinned" | "authored" | "review" | "team" | "merged";
type View = "compact" | "detailed";
const SHOWS: { value: Show; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "pinned", label: "Pinned" },
  { value: "authored", label: "Authored by me" },
  { value: "review", label: "Needs my review" },
  { value: "team", label: "Needs my team's review" },
  { value: "merged", label: "Recently merged" },
];

type Pr = { section: Exclude<Show, "all" | "pinned">; title: string; repo: string; number: number; checks: "success" | "failure" | "pending"; hours: number; author: string; head: string; draft?: boolean; add: number; del: number };
const H = 3_600_000;
const NOW = Date.now();
const PRS: Pr[] = [
  { section: "authored", title: "Pull Requests page keeps the home sidebar", repo: "brigadier", number: 912, checks: "pending", hours: 0.4, author: "sgolban", head: "pr-page-sidebar", add: 214, del: 388 },
  { section: "authored", title: "OpenCode passes its onboarding test prompt", repo: "brigadier", number: 908, checks: "success", hours: 5, author: "sgolban", head: "opencode-test", add: 96, del: 31 },
  { section: "authored", title: "App icon on pure black", repo: "brigadier", number: 901, checks: "failure", hours: 26, author: "sgolban", head: "icon-black", draft: true, add: 4, del: 4 },
  { section: "review", title: "Relay reconnects after 30s idle on slow Wi-Fi", repo: "brigadier", number: 905, checks: "success", hours: 3, author: "mira-k", head: "relay-idle", add: 142, del: 18 },
  { section: "review", title: "Docs search ranks headings first", repo: "website", number: 77, checks: "pending", hours: 9, author: "jonas", head: "search-rank", add: 58, del: 12 },
  { section: "team", title: "Bump Electron to 41", repo: "brigadier", number: 899, checks: "failure", hours: 50, author: "renovate", head: "renovate/electron-41", add: 3, del: 3 },
  { section: "team", title: "Pricing table on narrow screens", repo: "website", number: 74, checks: "success", hours: 72, author: "ada", head: "pricing-narrow", add: 40, del: 22 },
  { section: "merged", title: "A hand-off's Next names finished workers", repo: "brigadier", number: 904, checks: "success", hours: 20, author: "sgolban", head: "handoff-next", add: 77, del: 9 },
  { section: "merged", title: "Window warns when a same-build daemon keeps serving", repo: "brigadier", number: 902, checks: "success", hours: 30, author: "sgolban", head: "daemon-warn", add: 61, del: 5 },
];
const refOf = (pr: Pr) => `github.com/brigadier-sh/${pr.repo}#${pr.number}`;
// The real Pin store the PR toolbar's Pin writes, so pinning in a PR tab lands in the list's Pinned at once; two to start.
if (!localStorage.getItem("pr-tabs-mockup-seeded")) {
  localStorage.setItem("pr-tabs-mockup-seeded", "1");
  pinned.set(PRS.filter((pr) => pr.number === 905 || pr.number === 899).map(rowOf));
}
const urlOf = (pr: Pr) => `https://github.com/brigadier-sh/${pr.repo}/pull/${pr.number}`;
const rowOf = (pr: Pr) => ({ ref: refOf(pr), number: pr.number, title: pr.title, url: urlOf(pr), state: "open" as const, author: pr.author, createdAtMs: NOW - pr.hours * H });
const stateOf = (pr: Pr) => (pr.section === "merged" ? "merged" : pr.draft ? "draft" : "open");
const CHECKS = { success: ["bg-success", "Checks passed"], failure: ["bg-destructive", "Checks failing"], pending: ["bg-warning", "Checks running"] } as const;

/** A row's actions, the same in its "…" and its right-click menu. Open on GitHub goes as the user's link settings send it. */
function RowItems({ pr, onOpen }: { pr: Pr; onOpen: () => void }) {
  const isPinned = pinned.use().some((each) => each.ref === refOf(pr));
  return (
    <>
      <DropdownMenuItem onClick={onOpen}>
        <PullRequestOpen />
        Open in a tab
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => showToast(`Opens ${urlOf(pr)}`)}>
        <ArrowUpRight />
        Open on GitHub
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => copyWithToast(urlOf(pr), "link")}>
        <Link />
        Copy link
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => togglePin(rowOf(pr))}>
        {isPinned ? <Unpin /> : <Pin />}
        {isPinned ? "Unpin" : "Pin"}
      </DropdownMenuItem>
    </>
  );
}

/** The row, its "…" over its end while hovered, the same menu on a right-click. */
function Row({ pr, view, onOpen }: { pr: Pr; view: View; onOpen: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={<li className="group/row relative" />}>
        <RowButton pr={pr} view={view} onOpen={onOpen} />
        <RowActionsSlot thread className="end-3">
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={<RowAction thread aria-label={`Actions for ${pr.title}`} />}>
              <DotsHorizontal />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <RowItems pr={pr} onOpen={onOpen} />
            </DropdownMenuContent>
          </DropdownMenu>
        </RowActionsSlot>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <RowItems pr={pr} onOpen={onOpen} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

function RowButton({ pr, view, onOpen }: { pr: Pr; view: View; onOpen: () => void }) {
  const [dot, said] = CHECKS[pr.checks];
  const checks = <span role="img" aria-label={said} title={said} className={cx("size-1.5 shrink-0 rounded-full", dot)} />;
  if (view === "compact")
    return (
      <button type="button" onClick={onOpen} className="flex w-full cursor-pointer items-center gap-3 rounded-row ps-3 pe-10 py-1.5 text-start group-hover/row:bg-fill focus-visible:focus-ring">
          <StateIcon state={stateOf(pr)} />
          <span className="min-w-0 flex-1 truncate text-sm">{pr.title}</span>
          <span className="shrink-0 text-xs text-faint-foreground">
            {pr.repo} #{pr.number}
          </span>
          {checks}
          <span className="w-7 shrink-0 text-end text-xs tabular-nums text-faint-foreground">{age(NOW - pr.hours * H, NOW)}</span>
      </button>
    );
  return (
    <button type="button" onClick={onOpen} className="flex w-full cursor-pointer gap-3 rounded-row ps-3 pe-10 py-2.5 text-start group-hover/row:bg-fill focus-visible:focus-ring">
        <StateIcon state={stateOf(pr)} className="pt-0.5" />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex min-w-0 items-center gap-3">
            <span className="min-w-0 flex-1 truncate text-sm text-foreground">{pr.title}</span>
            {checks}
            <span className="shrink-0 text-xs tabular-nums">
              <span className="text-success">+{pr.add}</span> <span className="text-destructive">−{pr.del}</span>
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-xs whitespace-nowrap text-faint-foreground">
            <Avatar login={pr.author} size="size-4" />
            <span>{pr.author}</span>
            <span>· {age(NOW - pr.hours * H, NOW)}</span>
            <span>
              · {pr.repo} #{pr.number}
            </span>
            <span className="min-w-0 truncate font-mono">· {pr.head} → main</span>
          </span>
        </span>
    </button>
  );
}

/** The project settings modal's GitHub account label (projects/settings.tsx Login): avatar and @login. */
const Login = ({ login }: { login: string }) => (
  <span className="flex min-w-0 items-center gap-2">
    <Avatar login={login} size="size-4" />
    <span className="truncate">@{login}</span>
  </span>
);

function List({ onOpen }: { onOpen: (pr: Pr) => void }) {
  const [show, setShow] = useState<Show>("all");
  const [state, setState] = useState<"open" | "closed">("open");
  const [view, setView] = useState<View>("detailed");
  const [project, setProject] = useState("all");
  const [account, setAccount] = useState("sgolban");
  const [words, setWords] = useState("");
  const indicator = <Check className="size-icon-md" />;
  const pins = new Set(pinned.use().map((each) => each.ref));
  // Open is the open PRs and the recently merged; Closed is closed ones, none here.
  const sections = SHOWS.filter((each) => each.value !== "all" && (show === "all" || show === each.value));
  return (
    <div className="flex w-full flex-col gap-5 px-6 pt-8 pb-12">
      <header className="flex items-center gap-4">
        <h1 className="min-w-0 flex-1 text-page-title font-medium">Pull requests</h1>
        <Segmented label="State" value={state} onChange={setState} options={[{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} />
        {/* The filter menu: what was the Show picker, then the view. */}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<TooltipIconButton size="icon-sm" tooltip="Filter and view" className={cx(show !== "all" && "text-link")}><SettingsSlider /></TooltipIconButton>} />
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel variant="heading">Show</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={show} onValueChange={(next: Show) => setShow(next)}>
              {SHOWS.map((each) => (
                <DropdownMenuRadioItem key={each.value} value={each.value} indicator={indicator}>
                  {each.label}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuLabel variant="heading">View</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={view} onValueChange={(next: View) => setView(next)}>
              <DropdownMenuRadioItem value="compact" indicator={indicator}>Compact</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="detailed" indicator={indicator}>Detailed</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <TooltipIconButton tooltip="Refresh" size="icon-sm">
          <Reload />
        </TooltipIconButton>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-nav-search min-w-0 flex-1 basis-64 items-center gap-2 rounded-capsule border border-fill-active bg-fill px-3 has-focus-visible:focus-ring">
          <MagnifyingGlassSearch aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
          <input
            aria-label="Search pull requests"
            placeholder="Search, label:bug, or paste a PR link"
            value={words}
            onChange={(event) => setWords(event.target.value)}
            className="min-w-0 flex-1 cursor-text bg-transparent text-sm outline-none placeholder:text-faint-foreground"
          />
        </label>
        <Select
          label="Project"
          value={project}
          onChange={setProject}
          options={[
            { value: "all", label: "All projects", shown: "Project: All" },
            { value: "brigadier", label: "brigadier", shown: "Project: brigadier", hint: "brigadier-sh/brigadier" },
            { value: "website", label: "website", shown: "Project: website", hint: "brigadier-sh/website" },
          ]}
        />
        {/* The project settings modal's GitHub account Select, as it is there. */}
        <Select
          label="GitHub account"
          value={account}
          align="end"
          placeholder="Choose an account"
          onChange={setAccount}
          options={[
            { value: "sgolban", label: <Login login="sgolban" />, hint: "Can see all 2 repositories" },
            { value: "brigadier-bot", label: <Login login="brigadier-bot" />, hint: "Can't see all 2 repositories" },
            { value: "stephen-old", label: <Login login="stephen-old" />, hint: "Not signed in to gh" },
          ]}
        />
      </div>
      {state === "closed" ? (
        <EmptyState variant="centered" title="No pull requests" detail="You have no closed pull requests" className="py-16" />
      ) : (
        sections.map((each) => {
          // Pinned first; under Everything a pinned PR shows there alone, not again in its own section.
          const of = (pr: Pr) => (each.value === "pinned" ? pins.has(refOf(pr)) : pr.section === each.value && !(show === "all" && pins.has(refOf(pr))));
          const rows = PRS.filter((pr) => of(pr) && (project === "all" || pr.repo === project) && pr.title.toLowerCase().includes(words.trim().toLowerCase()));
          return (
            !!rows.length && (
              <section key={each.value} className="flex flex-col gap-1">
                {show === "all" && (
                  <h2 className="flex items-center gap-2 px-3 text-sm text-quiet-foreground">
                    {each.value === "pinned" && <Pin className="size-icon-sm" />}
                    {each.label}
                    <span className="text-faint-foreground">{rows.length}</span>
                  </h2>
                )}
                <ul className="flex flex-col">
                  {rows.map((pr) => (
                    <Row key={pr.number} pr={pr} view={view} onOpen={() => onOpen(pr)} />
                  ))}
                </ul>
              </section>
            )
          );
        })
      )}
    </div>
  );
}

type Opened = { number: number; repo: string; state: "open" | "draft" | "merged" | "closed" };
const SENDS: Sends = { now: NOW, offline: false, onOpen: () => {}, onChanged: () => {} };

/** A PR's tab: today's full PR view (toolbar, Summary / Changes), its review chat floating at the foot as the page has it. */
function PrView({ number }: { number: number }) {
  const pr = PRS.find((each) => each.number === number)!;
  const read = fakePr({ ...pr, state: stateOf(pr) });
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <PrTab owner="@" target={`brigadier-sh/${pr.repo}#${pr.number}`} pr={read} row={undefined} checking={false} sends={SENDS} onCheck={() => {}} onFix={() => {}} onReview={() => {}} onAddToChat={() => {}} />
      <Dock name={`${pr.repo} #${pr.number}`} />
    </div>
  );
}

/** The review chat as the page floats it (pull-requests/page.tsx ReviewDock), compact: its header and a composer. */
function Dock({ name }: { name: string }) {
  return (
    <section data-dock="compact" aria-label={`Reviewing ${name}`} className="review-dock review-dock-place absolute z-20 flex flex-col rounded-dock bg-popover p-1.5 shadow-summary">
      <header className="mx-1.5 flex h-tab-bar shrink-0 items-center gap-1.5 border-b border-border px-2">
        <TooltipIconButton tooltip="Minimize chat" look="round">
          <Minus />
        </TooltipIconButton>
        <h2 className="min-w-0 flex-1 truncate text-base font-medium text-muted-foreground">Reviewing {name}</h2>
      </header>
      <div className="flex items-end gap-2 px-3 pt-3 pb-1.5">
        <span className="min-h-12 flex-1 text-sm text-faint-foreground">Ask about this pull request, or ask for a review</span>
        <TooltipIconButton tooltip="Send" look="round" className="bg-foreground text-background hover:bg-foreground">
          <ArrowUp />
        </TooltipIconButton>
      </div>
    </section>
  );
}
const LIST = "list";

/** The page's tab bar, drawn with the session tab bar's own tab classes (shell/chat-tab.tsx): the list first and pinned, no ×. */
function Tabs({ opened, active, onSelect, onClose }: { opened: Opened[]; active: string; onSelect: (id: string) => void; onClose: (id: string) => void }) {
  return (
    <header className="app-drag @container flex h-tab-bar shrink-0 items-center gap-2 border-b border-divider px-2">
      <div role="tablist" aria-label="Pull request tabs" data-count={opened.length + 1} className="session-tab-list app-no-drag isolate flex h-8 min-w-0 items-center">
        <div data-session-tab data-tab-id="chat" data-active={active === LIST || undefined} data-separator={active !== LIST && opened[0] && active !== String(opened[0].number) ? true : undefined} className={cx(TAB, LOOK(active === LIST))}>
          <button type="button" role="tab" aria-selected={active === LIST} onClick={() => onSelect(LIST)} className={BUTTON}>
            <PullRequestOpen className="size-icon-md shrink-0" />
            <span className={TITLE}>Pull requests</span>
          </button>
        </div>
        {opened.map((pr, at) => {
          const id = String(pr.number);
          const name = `${pr.repo} #${pr.number}`;
          return (
            <div key={id} data-session-tab data-active={active === id || undefined} data-separator={at < opened.length - 1 && active !== id && active !== String(opened[at + 1]?.number) ? true : undefined} className={cx(TAB, LOOK(active === id))}>
              <button type="button" role="tab" aria-selected={active === id} onClick={() => onSelect(id)} onAuxClick={(event) => event.button === 1 && onClose(id)} className={BUTTON}>
                <StateIcon state={pr.state} />
                <span className={cx(TITLE, TITLE_CLOSABLE)}>{name}</span>
              </button>
              <button type="button" aria-label={`Close ${name}`} onClick={() => onClose(id)} className={CLOSE}>
                <X className="size-icon-sm" />
              </button>
            </div>
          );
        })}
      </div>
    </header>
  );
}

function Page() {
  const [opened, setOpened] = useState<Opened[]>([
    { number: 905, repo: "brigadier", state: "open" },
    { number: 77, repo: "website", state: "open" },
  ]);
  const [active, setActive] = useState(LIST);
  // Opening a PR already in a tab goes to it; else its tab opens after the last and comes to the front.
  const open = (pr: Pr) => {
    if (!opened.some((each) => each.number === pr.number)) setOpened([...opened, { number: pr.number, repo: pr.repo, state: stateOf(pr) }]);
    setActive(String(pr.number));
  };
  const close = (id: string) => {
    const at = opened.findIndex((pr) => String(pr.number) === id);
    const rest = opened.filter((pr) => String(pr.number) !== id);
    setOpened(rest);
    // Closing the front tab shows its left neighbour, as the session tab bar does.
    if (active === id) setActive(at > 0 ? String(rest[at - 1]!.number) : LIST);
  };
  return (
    <main className="main-surface relative flex min-w-0 flex-1 flex-col">
      <Tabs opened={opened} active={active} onSelect={setActive} onClose={close} />
      <div className={cx("flex min-h-0 flex-1 flex-col", active === LIST && "overflow-y-auto")}>
        {active === LIST ? <List onOpen={open} /> : <PrView key={active} number={Number(active)} />}
      </div>
    </main>
  );
}

function A() {
  return (
    <TooltipProvider>
      <div className="fixed inset-0 flex">
        <SidebarProvider open onOpenChange={() => {}}>
          <Sidebar />
          <Page />
        </SidebarProvider>
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

createRoot(document.getElementById("root")!).render(<A />);
