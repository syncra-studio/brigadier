// The Cards page: what shows when there is nothing to show, while something loads, and when the link is lost.
import { type ComponentType, useRef, useState } from "react";

import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { ErrorState } from "../components/thread/error-state";
import { WorkingLine } from "../components/thread/work";
import { StartBrowsing } from "../browser/toolbar-parts";
import { useDaemonStatus, useRow } from "../daemon-hooks";
import { FileCard } from "../files/system-view";
import { Chat, Grid, Key, Phone, PlayCircle, Shuffle, Warning } from "../icons";
import { Lock } from "../icons/browser";
import { Starters } from "../notes/starters";
import { AgentCard } from "../onboarding/agents";
import { GitStep } from "../onboarding/git";
import { type Candidate, addAndLand } from "../projects/adding";
import { AddStrip } from "../projects/next-space";
import { useProjects } from "../projects/projects";
import { ArchivedPage } from "../sessions/archived";
import { ArchivedPage as ArchivedSettings } from "../settings/archived";

import type { Agent } from "../../../shared/accounts";
import { STARTING_CONVERSATION } from "../../../shared/session/turn";
import { DEVICE_WORDS } from "../../../shared/device";
import { FILE_WORDS, FILES_WORDS } from "../../../shared/files";
import { NotLoaded } from "./demo-above";
import { cut, link, PROJECTS, putLists, useRun } from "./demo-daemon";
import { type Entry, type Group, Narrow, Press, type Shown, useStart } from "./demo-parts";
import { Loading } from "./loading";

type Icon = ComponentType<{ className?: string }>;
type Nothing = readonly [state: string, label: string, title: string, detail?: string, icon?: Icon];
/** Places with nothing in them, each a state: the app's own piece with the words it has there. */
const nothing = (name: string, when: string, variant: "centered" | "line", all: readonly Nothing[]): Entry => ({
  name,
  when,
  states: all.map(([state, label]) => [state, label]),
  Show: ({ state }) => {
    const [, , title, detail, icon] = all.find(([each]) => each === state)!;
    return <EmptyState variant={variant} icon={icon} title={title} detail={detail} />;
  },
});

const HOUR = 3_600_000;
const CHATS = ["Tide tables", "Harbour map", "Sign-in page"].map((title, at) => ({ id: `old-${at}`, title, project: "p-demo", archived: Date.now() - at * 30 * HOUR, updated: Date.now() - at * 30 * HOUR, created: Date.now() - 200 * HOUR, backend: "agent-a" }));

function Archive({ state }: Shown) {
  const [rows, setRows] = useState(CHATS);
  useRun("restore", ([, id]) => (setRows((was) => was.filter((each) => each.id !== id)), {}));
  useRun("delete", (args) => (args.includes("--check") ? { running: [] } : (setRows((was) => was.filter((each) => each.id !== args[1])), {})));
  useRun("archived", (args) => {
    if (state === "failed") return { ok: false, error: "the list couldn’t be read" };
    if (state === "loading") return { takes: 3_600_000 };
    const typed = args.join(" ").toLowerCase();
    const left = state === "empty" ? [] : rows.filter((each) => !args.includes("--query") || typed.includes(each.title.toLowerCase().slice(0, 3)));
    return { groups: left.length ? [{ key: "p-demo", label: "Tides", rows: left }] : [], projects: [{ value: "p-demo", label: "Tides" }], narrowed: false, total: left.length };
  });
  return (
    <div className="flex h-96 flex-col">
      <ArchivedSettings key={rows.length} />
    </div>
  );
}

function OneArchived({ id, state }: Shown) {
  const row = useRow(id);
  useRun(`restore ${id}`, () => (state === "failed" ? { ok: false, error: "its branch is open in another folder" } : {}));
  return <div className="flex h-72 flex-col">{row && <ArchivedPage row={row} />}</div>;
}

const AGENT: Agent = { name: "agent-d", label: "Agent D", install: true, sign_in: "Sign in", mark: null, enabled: true, update: null, models_off: [], setup: null, path: null, version: null, latest: "2.4.0", outdated: false, signed_in: false, how: null, plan: null, models: [] } as unknown as Agent;
const HERE = { ...AGENT, path: "/usr/local/bin/agent-d", version: "2.4.0" };
const RUNNING = { id: "run-9", running: true, code: null, signal: null, code_page: null, reason: null };
const STANDS: Record<string, Partial<Agent>> = {
  checking: { path: undefined },
  install: {},
  installing: { setup: { ...RUNNING, action: "install" } as unknown as Agent["setup"] },
  signIn: HERE,
  signing: { ...HERE, setup: { ...RUNNING, action: "sign-in", code_page: "https://example.com/device", device_code: "WDJB-MJHT" } as unknown as Agent["setup"] },
  ready: { ...HERE, signed_in: true, how: "subscription", plan: "pro", models: [{ id: "model-d", name: "Model D", local: false, default: true, efforts: [], default_effort: null, images: true }] as unknown as Agent["models"] },
};
function AgentStands({ state, go }: Shown) {
  const failed = state === "failed" ? "The download stopped half way." : undefined;
  return (
    <ul className="flex flex-col gap-3">
      <AgentCard
        agent={{ ...AGENT, ...STANDS[state] }}
        online={state !== "away"}
        starting={false}
        retrying={false}
        failed={failed}
        onAction={(action) => {
          go(action === "install" ? "installing" : "signing");
          setTimeout(() => go(action === "install" ? "signIn" : "ready"), 4_000);
        }}
        onCancel={() => go(state === "installing" ? "install" : "signIn")}
        onRetry={() => go("installing")}
      />
    </ul>
  );
}

const forge = (name: string, label: string, more: object) => ({ name, label, cli: true, cli_name: label, auth: "cli", multi_account: name === "github", logins: [], docs: "https://example.com/docs", setup: null, ...more });
function Hosts({ state, go }: Shown) {
  useRun("forges", () => (state === "failed" ? { ok: false, error: "the check timed out" } : { forges: [forge("github", "GitHub", { logins: state === "in" ? ["sam"] : [] }), forge("gitlab", "GitLab", { cli: false }), forge("bitbucket", "Bitbucket", { auth: "token" })] }));
  return <GitStep key={state} onBack={() => {}} onContinue={() => go(state)} />;
}

/** Really cuts the page's link, then puts it back: every entry of the page is cut with it, so it keeps what it drew. */
function Lost() {
  const { daemon } = useDaemonStatus();
  return (
    <div className="flex flex-col gap-3">
      <Press
        label="Stop it for 12 seconds"
        go={() => {
          cut();
          setTimeout(link, 12_000);
        }}
      />
      <WorkingLine state={daemon ? "interrupted" : "disconnected"}>{daemon ? "Connected" : "Reconnecting…"}</WorkingLine>
    </div>
  );
}

let made = 0;
function Adding({ state }: Shown) {
  const { current: name } = useRef(`tides-${++made}`);
  const ghost = useProjects()?.find((each) => each.name === name);
  const tries = useRef(0);
  useRun("project check", ([, , path]) => ({ kind: "repo", path, repo: path }));
  useRun("projects clone", (args) => (state === "failed" && tries.current++ === 0 ? { ok: false, error: "GitHub didn’t answer" } : { takes: 6_000, project: { ...PROJECTS[0], id: args.at(-1), name } }));
  useStart(() => {
    const candidate: Candidate = { key: name, kind: "clone", name, hint: "example", repo: `example/${name}` };
    void addAndLand(candidate);
    return () => putLists({ projects: PROJECTS });
  });
  return <Narrow>{ghost ? <AddStrip project={ghost} /> : <p className="text-sm text-muted-foreground">It is in the sidebar now, so the strip has gone.</p>}</Narrow>;
}

const file = (size: number) => ({ size, text: null, truncated: false, at: "/srv/tides/tides.sketch", stamp: "1" });

export const states: Group = {
  id: "states",
  name: "Empty, loading and lost",
  entries: [
    nothing("A place with nothing in it", "The first time you open it. It goes with the first thing added.", "centered", [
      ["messages", "Side chat", "No messages yet", "Send one to start.", Chat],
      ["mockups", "Mockups", "No mockups yet", "Ask in the chat to draw a screen, and it will appear here.", Grid],
      ["devices", "Devices", DEVICE_WORDS.none, DEVICE_WORDS.noneLine, Phone],
      ["panel", "Devices, none here", DEVICE_WORDS.noDevices, DEVICE_WORDS.noDevicesLine, Phone],
      ["picked", "Passwords, none picked", "Nothing picked", "Import a browser or a password manager, or add a login.", Lock],
      ["agents", "Who does what, no agents", "No agents yet", "Set one up, and each kind of work gets its model here.", Shuffle],
      ["activity", "Password activity", "Nothing yet", "Site grants and agent fills show here.", Key],
    ]),
    nothing("Something that isn’t there", "When what you opened was deleted or can’t be read. It goes when you open something else.", "centered", [
      ["chat", "A chat", "This conversation isn’t available", "Brigadier has no conversation by this name. Pick another in the sidebar.", Chat],
      ["file", "A file", FILE_WORDS.gone, FILE_WORDS.goneDetail],
      ["device", "A device", DEVICE_WORDS.gone, DEVICE_WORDS.goneLine, Phone],
      ["page", "A settings page", "This page couldn't open", undefined, Warning],
      ["mockups", "Mockups, cut off", "Couldn’t load mockups", "Try again once Brigadier reconnects.", Grid],
      ["runs", "Workflow runs", "Couldn't read the runs", undefined, PlayCircle],
    ]),
    nothing("An empty list", "In a list or a search with nothing to show. It goes when something fits.", "line", [
      ["files", "Files", FILES_WORDS.none],
      ["noMatch", "Files, filtered", FILES_WORDS.noMatch],
      ["empty", "An empty file", FILE_WORDS.empty],
      ["runs", "Workflow runs", "No workflow runs match"],
      ["jobs", "A run’s jobs", "This run has no jobs"],
      ["shortcuts", "Shortcuts", "No shortcuts match"],
      ["saved", "Passwords", "Nothing saved yet"],
      ["logs", "A device’s log", DEVICE_WORDS.noLogs],
    ]),
    { name: "No notes yet", when: "On the Notes page before your first note. It goes when you pick one, which opens the new note.", Show: Starters },
    { name: "A new browser tab", when: "In an empty browser tab. It goes when you type an address.", Show: () => <div className="relative h-60"><StartBrowsing /></div> },
    { name: "A chat is loading", when: "When a chat takes a moment to open. It goes when its messages arrive.", Show: Loading },
    { name: "A chat couldn’t load", when: "Above the message field, when a chat’s messages can’t be read. It goes once Retry works, or with ✕.", Show: NotLoaded },
    {
      name: "A line that says it’s working",
      when: "Under your message while something runs. It goes when the work ends.",
      states: [["starting", "Starting a chat"], ["thinking", "Thinking"], ["back", "Waiting for the network"], ["stalled", "Quiet too long"], ["interrupted", "Stopped"], ["cut", "Cut off"]],
      Show: ({ state }) => {
        const [how, words] = ({ starting: ["live", STARTING_CONVERSATION], thinking: ["live", "Thinking"], back: ["live", "Reconnecting…"], stalled: ["stalled", "Thinking"], interrupted: ["interrupted", "Stopped"], cut: ["disconnected", "Reconnecting…"] } as const)[state]!;
        return <WorkingLine state={how}>{words}</WorkingLine>;
      },
    },
    { name: "Brigadier’s engine stops", when: "When the part that runs your chats stops or restarts. The window waits 5 seconds before it says so, and everything comes back by itself. Press the button, then look at any other card here in that time.", Show: Lost },
    {
      name: "Something couldn’t be shown",
      when: "Where a piece of a page failed. It goes when Try again works.",
      states: [["details", "With details"], ["plain", "Plain"], ["line", "One line"]],
      Show: ({ state }) => {
        const [busy, setBusy] = useState(false);
        const again = () => (setBusy(true), setTimeout(() => setBusy(false), 800));
        if (busy) return <Loading />;
        if (state === "line") return <ErrorLine error="Couldn't list the files: the folder is gone" actions={<Button variant="outline" size="xs" onClick={again}>Try again</Button>} />;
        return <ErrorState summary="This answer couldn’t be drawn" details={state === "details" ? "Error: the chart has no numbers\n  at line 12" : null} onRetry={again} />;
      },
    },
    { name: "A file with no view", when: "When you open a kind of file Brigadier can’t show. It goes when you close its tab.", states: [["none", "No view"], ["play", "Can’t be played"], ["picture", "Broken picture"]], Show: ({ state }) => <div className="flex h-72 flex-col"><FileCard file={file(2_400_000)} path={state === "play" ? "wave.mp4" : state === "picture" ? "chart.png" : "tides.sketch"} why={state === "play" ? FILE_WORDS.cantPlay : state === "picture" ? FILE_WORDS.cantShow : undefined} /></div> },
    {
      name: "An archived chat",
      when: "When you open a chat you archived. It goes when the chat is restored.",
      states: [["archived", "Archived"], ["archiving", "Being archived"], ["restoring", "Being restored"], ["failed", "Restore fails"]],
      row: (state) => ({ archived: true, ...(state === "archiving" ? { lifecycle: { op: "archive" } } : state === "restoring" ? { lifecycle: { op: "restore" } } : {}) }) as object,
      Show: OneArchived,
    },
    { name: "Archived chats", when: "In Settings, under Archived chats. A row goes when you restore or delete it.", states: [["some", "Some"], ["empty", "None"], ["loading", "Loading"], ["failed", "Can’t be read"]], wide: true, Show: Archive },
    { name: "An agent while you set it up", when: "On the first run and in Settings. Each step goes when the next one starts.", states: [["install", "Not installed"], ["checking", "Checking"], ["installing", "Installing"], ["failed", "Install failed"], ["signIn", "Not signed in"], ["signing", "Signing in"], ["ready", "Ready"], ["away", "Cut off"]], Show: AgentStands },
    { name: "Where your code is kept", when: "On the first run. It goes when you continue.", states: [["out", "Not signed in"], ["in", "Signed in"], ["failed", "Can’t be read"]], wide: true, Show: Hosts },
    { name: "A project being added", when: "Under a project’s name in the sidebar while it is copied to this computer. It goes when the copy is done.", states: [["works", "Works"], ["failed", "Fails once"]], Show: Adding },
  ],
};
