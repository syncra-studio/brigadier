// The Cards page: the dialogs the user fills in, each opened by the act that opens it.
import { useState } from "react";

import { useAddDevice } from "../device/add";
import { FeedbackBar } from "../feedback/bar";
import { done, openFeedback } from "../feedback/state";
import { checkOne, loadProfile } from "../onboarding/api";
import { GlobalSearch, openSearch } from "../palette/palette";
import { openPrDialog } from "../panel/create-pr";
import { AddProjectSheet } from "../projects/sheet";
import { openAddProject } from "../projects/store";
import { ServersDialog } from "../session/servers";
import { SetUpAgentDialog } from "../session/set-up";
import { ClearBrowsingDataDialog } from "../settings/browser-clear";
import { BrowserImportPickerDialog } from "../settings/browser-import";
import { ProfileDeleteDialog, ProfileDialog } from "../settings/browser-profile-dialogs";
import { AddIntegrationDialog } from "../settings/plugins-add-mod";
import { AddDialog, InstallDialog } from "../settings/plugins-dialogs";
import type { ModActions } from "../settings/plugins-integrations";
import { PluginMark } from "../settings/plugins-marks";
import { ViewDialog } from "../settings/plugins-view";
import { JobDialog } from "../settings/routing-job";
import { ImportCredentialsDialog } from "../settings/vault-guide";
import { RenameDialog } from "../sidebar/menu";
import type { Row as SessionRow } from "../../../shared/rows";
import type { ModsPageData } from "../../../shared/mods";
import type { PullRequest } from "../../../shared/pull-requests";
import { putAgent } from "./demo-answers";
import { PROJECTS, useRun } from "./demo-daemon";
import { type Entry, type Group, NOW, Opens, Press, type Shown, useStart } from "./demo-parts";

const FAILS = ["fails", "Can’t be done"] as const;
const PULL = "https://github.com/example/tides/pull/42";
const wait = (ms = 500) => new Promise((ready) => setTimeout(ready, ms));

function CreatePr({ id, state }: Shown) {
  useRun(`host ${id} base`, () => ({ base: "main" }));
  useRun(`host ${id} create`, (args) => {
    if (state === "fails") return { ok: false, error: "GitHub says: you can’t open pull requests here" };
    if (state === "there") return { existing: true, url: PULL };
    if (state === "rebased" && !args.includes("--force-lease")) return { rebased: true, why: "GitHub has other commits on tide-chart, as after a rebase.", remote: "origin", branch: "tide-chart", lease: "a1b2c3d", title: "Draw the tide chart", message: "Draws bars, one an hour." };
    if (state === "unwritten" && !args.includes("--as-is")) return { written: false, why: "The writer didn’t answer", title: "Draw the tide chart", message: "Draw the tide chart\nRead the stations" };
    return { number: 42, url: PULL };
  });
  return <Press label="Create PR" go={() => openPrDialog({ kind: "create", owner: id, repo: "example/tides", branch: state === "new" ? "main" : "tide-chart", changed: true })} />;
}
function AttachPr({ id, state }: Shown) {
  useRun(`host ${id} view`, () => ({ pr: { ref: "example/tides#42" } }));
  useRun(`host ${id} attach`, () => (state === "fails" ? { ok: false, error: "GitHub has no such pull request" } : {}));
  return <Press label="Attach a pull request" go={() => openPrDialog({ kind: "attach", owner: id })} />;
}
const PR = {
  id: "pr-42", number: 42, title: "Draw the tide chart", url: PULL, repo: "example/tides", ref: "example/tides#42", head: "a1b2c3d", host: "GitHub", state: "open", status: "ready", blockers: null, branch: "tide-chart", base: "main", openedBy: "sam",
  openedAtMs: NOW, checkedAtMs: NOW, problem: null, checks: [], comments: [], events: [], body: "", additions: 120, deletions: 14, files: 3, commitCount: 2, commits: [], reviewers: [],
} as unknown as PullRequest;
function MergePr({ id, state }: Shown) {
  const pull = { ...PR, owner: id } as PullRequest;
  useRun("host", () => (state === "fails" ? { ok: false, error: "GitHub says: a review is needed first" } : {}));
  return <Press label="Merge" go={() => openPrDialog({ kind: "merge", pr: pull })} />;
}

function Rename({ id, state }: Shown) {
  useRun(`rename ${id}`, (args) => (args.includes("--preview") ? (state === "kept" ? { branch: null, reason: "Its branch has a pull request, so it keeps its name." } : { branch: "tide-tables" }) : {}));
  return <Opens label="Rename…">{(open, setOpen) => <RenameDialog row={open ? ({ id, title: "Tide tables" } as SessionRow) : null} onClose={() => setOpen(false)} onRename={() => {}} />}</Opens>;
}

const FRESH: Record<string, Parameters<typeof putAgent>[1]> = {
  signin: { setup: null, signed_in: false, path: "/usr/local/bin/agent-c", models: [] },
  install: { setup: null, signed_in: false, path: null, models: [] },
  failed: { signed_in: false, models: [], setup: { id: "run-0", action: "sign-in", running: false, code: 1, signal: null, code_page: null, reason: "The sign-in page closed before you were done." } },
};
function SetUp({ state }: Shown) {
  useStart(() => (putAgent("agent-c", FRESH[state]!), void checkOne("agent-c"), () => (putAgent("agent-c", FRESH.signin!), void checkOne("agent-c"))), state);
  return <Opens label="Set up Agent C">{(open, setOpen) => <SetUpAgentDialog name={open ? "agent-c" : null} onClose={() => setOpen(false)} />}</Opens>;
}

function Servers({ id, state }: Shown) {
  const server = (name: string, on: boolean) => ({ name, on, agent: "Agent A", profile: "Work", host: `${name.toLowerCase()}.example.com`, source: "Your settings" });
  useRun(`commands ${id} servers`, () => (state === "fails" ? { ok: false, error: "The agent didn’t answer" } : { servers: state === "none" ? [] : [server("Issues", true), server("Designs", false)] }));
  return <Opens label="Type /mcp">{(open, setOpen) => <ServersDialog owner={id} open={open} onClose={() => setOpen(false)} />}</Opens>;
}

function AddDevice({ id, state }: Shown) {
  const { open, dialog } = useAddDevice();
  const [asked, ask] = useState(false);
  useRun("sim_create", () => {
    if (state === "fails") return { ok: false, error: "This computer has no iOS yet. Get it in Settings, Simulators." };
    if (asked) return { name: "iPhone 17" };
    ask(true);
    return { runtimes: [{ id: "ios-26", name: "iOS 26", kinds: [{ id: "k-1", name: "iPhone 17" }, { id: "k-2", name: "iPhone Air" }] }, { id: "ios-18", name: "iOS 18", kinds: [{ id: "k-3", name: "iPhone 16" }] }], runtime: "ios-26", kind: "k-1" };
  });
  return (
    <div key={id}>
      <Press label="Add an iPhone" go={() => (ask(false), open("ios"))} />
      {dialog}
    </div>
  );
}

const actions = {
  signIn: async (_: string, shown: (device: { code: string; page: string }) => void) => (await wait(), shown({ code: "WDJB-MJHT", page: "https://example.com/device" }), wait(5_000)),
  cancel: async () => {},
};
const projects = PROJECTS;
const pickFolder = async () => "/srv/skills/release-notes";
const Install = ({ state }: Shown) => (
  <Opens label="Install">
    {(open, setOpen) =>
      open && (
        <InstallDialog
          name="Issue tracker"
          mark={<PluginMark item={{ kind: "server", name: "Issue tracker", detail: "https://mcp.example.com" }} />}
          line="Reads and writes issues, from any chat."
          projects={projects}
          install={async () => (await wait(), state === "signin" ? "issues" : null)}
          actions={state === "signin" ? actions : { ...actions, signIn: async () => {} }}
          onClose={() => setOpen(false)}
        />
      )
    }
  </Opens>
);
const AddPlugin = ({ state }: Shown) => (
  <Opens label="Add">
    {(open, setOpen) =>
      open && (
        <AddDialog
          remote
          projects={projects}
          pickFolder={pickFolder}
          onAdd={async () => {
            await wait();
            if (state === "fails") throw new Error("Nothing answers at that address.");
            return null;
          }}
          actions={actions}
          onClose={() => setOpen(false)}
        />
      )
    }
  </Opens>
);
const NO_MODS: ModsPageData = { catalog: [], installed: [], projects };
const modActions: ModActions = { install: async () => NO_MODS, add: async () => (await wait(), NO_MODS), set: async () => NO_MODS, remove: async () => NO_MODS, reveal: async () => {}, pickFolder: async () => "/srv/tide-tools" };
const AddMod = ({ state }: Shown) => (
  <Opens label="Add an extension">
    {(open, setOpen) =>
      open && <AddIntegrationDialog projects={projects} actions={state === "fails" ? { ...modActions, add: async () => (await wait(), Promise.reject(new Error("That folder has no mod.json"))) } : modActions} onAdded={() => {}} onClose={() => setOpen(false)} />
    }
  </Opens>
);
const SKILL = [{ name: "SKILL.md", path: "/srv/skills/release-notes/SKILL.md", text: "# Release notes\n\nWrite what changed for users, in plain words." }, { name: "words.txt", path: "/srv/skills/release-notes/words.txt", text: "Say “new”, not “added support for”." }];
const ViewPlugin = ({ state }: Shown) => (
  <Opens label="View">
    {(open, setOpen) =>
      open && <ViewDialog title="Release notes" kind="skill" read={async () => (await wait(), state === "fails" ? Promise.reject(new Error("Its folder is gone.")) : SKILL)} reveal={async () => {}} onClose={() => setOpen(false)} />
    }
  </Opens>
);

const WORK = { id: "p-work", name: "Work", hue: 4 };
const JOB = { id: "job-1", name: "Charts", for: "Drawing and checking charts", instructions: "Look at every chart at two sizes.", entries: [], mode: "auto", own: null, on: "coding" } as unknown as Parameters<typeof JobDialog>[0]["job"];

const REPO = { name: "example/moon", description: "Moon phases", private: false };
function AddProject({ state }: Shown) {
  useRun("projects", () => ({ found: ["/srv/moon"], parent: "/srv" }));
  useRun("projects nearby", () => ({ repos: [{ path: "/srv/moon", name: "moon", used: NOW }, { path: "/srv/harbour", name: "harbour", used: null }] }));
  useRun("projects github", () => ({ github: state === "signin" ? { gh: "signed-out" } : { repos: [REPO, { ...REPO, name: "example/harbour", description: "Harbour list", private: true }] } }));
  useRun("projects inspect", (args) => ({ check: state === "plain" ? { kind: "plain", path: args.at(-1), name: "moon" } : { kind: "repo", repo: args.at(-1), name: "moon", project_id: null } }));
  useRun("projects identity", () => ({ set: state !== "plain", name: "Sam", email: "sam@example.com" }));
  const fails = () => (state === "fails" ? { ok: false, error: "The folder can’t be read" } : {});
  useRun("projects add", fails);
  useRun("projects clone", fails);
  useRun("projects init", fails);
  return (
    <>
      <Press label="Add project" go={() => openAddProject(state === "plain" ? "/srv/moon" : "")} />
      <AddProjectSheet />
    </>
  );
}

function Search() {
  useRun("profile", () => ({ name: "Sam", onboarded: true, intro_version: 1, intro_current: 1, agents: [], tour_seen: true }));
  useRun("search", ([, q]) => ({ hits: [], q }));
  useStart(loadProfile);
  return (
    <>
      <Press label="Search" go={openSearch} />
      <GlobalSearch />
    </>
  );
}

const DRAFT = { title: "The chart is cut off", body: "The chart is cut off at the right edge." };
let posted = 0;
function Feedback({ state }: Shown) {
  useRun("feedback context", () => ({ system: "macOS 26", app: "Brigadier 1.0", daemon: "running", agent: "Agent A" }));
  useRun("feedback prepare", () => ({ drafts: [state === "same" ? { ...DRAFT, duplicate: 12, duplicate_title: "Chart runs off the page" } : DRAFT] }));
  useRun("feedback account", () => ({ signed_in: state !== "signin" }));
  useRun("feedback sign-in", () => ({ state: "code", code: "WDJB-MJHT", url: "https://github.com/login/device" }));
  useRun("feedback sign-in wait", () => ({ takes: 6_000 }));
  useRun("feedback post", () => (state === "fails" ? { ok: false, error: "GitHub didn’t answer" } : { url: `https://github.com/syncra-studio/brigadier/issues/${++posted}`, title: DRAFT.title }));
  useStart(() => done, state);
  return (
    <>
      <Press label="Send feedback" go={() => void openFeedback()} />
      <FeedbackBar />
    </>
  );
}

export const forms: Group = {
  id: "forms",
  name: "Dialogs to fill in",
  entries: [
    { name: "Create a pull request", when: "When you press Create PR beside a chat. It closes once GitHub has it, and a message says so.", states: [["ok", "Works"], ["new", "Needs a branch"], ["there", "Already there"], ["rebased", "Needs a force push"], ["unwritten", "No text written"], FAILS], Show: CreatePr },
    { name: "Attach a pull request", when: "When you tie a pull request that is there already to a chat.", states: [["ok", "Works"], FAILS], Show: AttachPr },
    { name: "Merge a pull request", when: "When you press Merge on a pull request that is ready.", states: [["ok", "Works"], FAILS], Show: MergePr },
    { name: "Rename a chat", when: "When you pick Rename in a chat’s menu.", states: [["branch", "Its branch too"], ["kept", "Branch keeps its name"]], Show: Rename },
    { name: "Set up an agent", when: "When you pick an agent that isn’t ready in the model menu. It closes by itself once the agent is.", states: [["signin", "Sign in"], ["install", "Install"], ["failed", "Failed"]], Show: SetUp },
    { name: "This chat’s servers", when: "When you type /mcp in a chat.", states: [["some", "Two"], ["none", "None"], FAILS], Show: Servers },
    { name: "Add a simulator", when: "When you add an iPhone or Android device in the devices list.", states: [["ok", "Works"], FAILS], Show: AddDevice },
    { name: "Bring sign-ins from another browser", when: "In Settings, Browser, when you press Import.", Show: () => <Opens label="Import">{(open, setOpen) => <BrowserImportPickerDialog open={open} onOpenChange={setOpen} />}</Opens> },
    { name: "Bring passwords from a file", when: "In the vault, when you press Import.", Show: () => <Opens label="Import passwords">{(open, setOpen) => <ImportCredentialsDialog open={open} onClose={() => setOpen(false)} onImported={() => {}} />}</Opens> },
    { name: "Clear browsing data", when: "In Settings, Browser, when you press Clear.", Show: () => <Opens label="Clear">{(open, setOpen) => <ClearBrowsingDataDialog open={open} onOpenChange={setOpen} />}</Opens> },
    { name: "Browser profile", when: "In Settings, Browser, when you add a profile or edit one.", states: [["new", "New"], ["edit", "Edit"]], Show: ({ state }) => <Opens label={state === "edit" ? "Edit Work" : "Add a profile"}>{(open, setOpen) => <ProfileDialog open={open} onOpenChange={setOpen} editing={state === "edit" ? WORK : undefined} />}</Opens> },
    { name: "Delete a browser profile", when: "In Settings, Browser. You type its name to go on.", Show: () => <Opens label="Delete Work">{(open, setOpen) => <ProfileDeleteDialog profile={WORK} open={open} onOpenChange={setOpen} />}</Opens> },
    { name: "Install a plugin", when: "On the Extensions page, when you press Install.", states: [["plain", "No sign-in"], ["signin", "Signs in"]], Show: Install },
    { name: "Add your own plugin", when: "On the Extensions page, when you press Add.", states: [["ok", "Works"], FAILS], Show: AddPlugin },
    { name: "Add an extension", when: "On the Extensions page, from a folder or from GitHub.", states: [["ok", "Works"], FAILS], Show: AddMod },
    { name: "Read a skill", when: "On the Extensions page, when you press View.", states: [["ok", "Opens"], FAILS], Show: ViewPlugin },
    { name: "A job for your agents", when: "In Settings, Routing, when you add a job or edit one.", states: [["new", "New"], ["edit", "Edit"]], Show: ({ state }) => <Opens label={state === "edit" ? "Edit Charts" : "Add a job"}>{(open, setOpen) => <JobDialog open={open} job={state === "edit" ? JOB : null} taken={(name) => name === "Code"} onDone={() => setOpen(false)} onDelete={() => setOpen(false)} />}</Opens> },
    { name: "Add a project", when: "When you press Add project in the sidebar.", states: [["ok", "Works"], ["signin", "GitHub signed out"], ["plain", "A plain folder"], FAILS], Show: AddProject },
    { name: "Search everything", when: "When you press ⌘K.", Show: Search },
    { name: "Send feedback", when: "When you pick Send feedback in the help menu. Sent, it says so and closes by itself.", states: [["ok", "Works"], ["same", "Reported before"], ["signin", "Signs in first"], FAILS], Show: Feedback },
  ] satisfies Entry[],
};
