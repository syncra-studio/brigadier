// The Cards page: the summary beside a chat, its parts on a stand-in checkout that updates, restores and switches back.
import { useRef, useState } from "react";

import type { Truth } from "../../../shared/git";
import type { Pr, Row } from "../../../shared/rows";
import { AttachmentsCard, type CardFile, ChangesCard, FolderChanges } from "../panel/card";
import { BackgroundCard } from "../panel/background";
import { PrsCard } from "../panel/card-prs";
import { ResultsCard } from "../panel/card-results";
import { openSources, SourcesCard } from "../panel/card-sources";
import { useGitWatch } from "../panel/git";
import { openPr, openReview } from "../panel/open";
import { Plan } from "../panel/plan";
import { useSource } from "../panel/source/view";
import { EmptyState } from "../components/empty-state";
import { useRow } from "../daemon-hooks";
import { SURFACE } from "../shell/summary-pane";
import { openAttachment } from "../shell/tab-store";
import { AgentsCard } from "../workers/live";
import made from "../../../shared/samples/made.json";
import { worker } from "./demo-above";
import { onRun, PROJECTS, putRow, useRowOf, useRun } from "./demo-daemon";
import { type Entry, type Group, NOW, picture, type Shown, useOpened, useStart } from "./demo-parts";
import type { Item, Turn } from "./item";

// The page's other chats have no checkout to read ahead.
onRun("source", () => ({ ok: false, error: "not_found" }));

const HOUR = 3_600_000;
const labels = (all: Record<string, readonly [label: string, ...rest: unknown[]]>) => Object.entries(all).map(([state, [label]]) => [state, label] as const);

type Checkout = { files?: boolean; truth?: Partial<Truth>; error?: string; /** What Update and Restore answer. */ update?: "conflict"; restore?: string };
const behind = { name: "main", upstream: "origin/main", behind: 3, fetchedAtMs: NOW };
const CHECKOUTS: Record<string, [label: string, checkout: Checkout]> = {
  changed: ["Files changed", { files: true }],
  clean: ["Nothing changed", {}],
  behind: ["Behind", { files: true, truth: { base: behind } }],
  conflict: ["Behind, with conflicts", { files: true, truth: { base: behind }, update: "conflict" }],
  other: ["On another branch", { files: true, truth: { branch: "try-colours", recordedBranch: "tide-chart", mismatch: true, recordedExists: true } }],
  freed: ["Folder freed", { truth: { missing: true, freed: true, restorable: true } }],
  gone: ["Can’t be restored", { truth: { missing: true, freed: true, restorable: true }, restore: "Its branch is gone" }],
  error: ["Couldn’t read", { error: "fatal: index file corrupt" }],
};
const FILES = [
  { path: "src/chart.ts", old: null, staged: null, changes: "modified", insertions: 48, deletions: 3 },
  { path: "src/tides.css", old: null, staged: null, changes: "added", insertions: 21, deletions: 0 },
];
/** The card's Changes over a checkout read, updated and restored through the app's own calls. */
function Changes({ id, state }: Shown) {
  const { files, truth, error, update, restore } = CHECKOUTS[state]![1];
  const now = useRef<Truth>({ missing: false, restorable: false, branch: "tide-chart", head: "a1b2c3d", detached: null, recordedBranch: "tide-chart", mismatch: false, recordedExists: true, base: null, ...truth });
  const reads = useRef(0);
  const set = (next: Partial<Truth>) => (Object.assign(now.current, next), {});
  useRun("git", () => {
    if (now.current.missing) return { ok: false, error: "not_found" };
    // The next read goes well, as after Try again.
    if (error && !reads.current++) return { ok: false, error };
    return { n: 0, git: { head: { branch: now.current.branch, head: "a1b2c3d", upstream: "origin/tide-chart", ahead: 1, behind: 0, checkout: "worktree", remote: "origin" }, files: files ? FILES : [] } };
  });
  useRun(`source ${id}`, ([, , what]) => {
    if (what === "truth") return { truth: { ...now.current } };
    if (what === "review") return { review: { files: files ? FILES : [] } };
    if (what === "update") return { ...set({ base: { ...behind, behind: 0 } }), why: update ?? null };
    if (what === "restore-checkout") return restore ? { ok: false, error: restore } : set({ missing: false });
    return set({ mismatch: false, recordedBranch: what === "use-branch" ? now.current.branch : "tide-chart", branch: what === "use-branch" ? now.current.branch : "tide-chart" });
  });
  useGitWatch(id);
  const { data, ops } = useSource(id);
  return (
    <div className={SURFACE}>
      <ChangesCard data={data} project="Tides" ops={ops} nowMs={Date.now()} onReview={() => openReview(id)} owner={id} prs={[]} />
    </div>
  );
}

const REPOS = [
  { name: "tides-app", claimed: true, changed: true, branch: "tide-chart", added: 69, removed: 3 },
  { name: "tides-data", claimed: true, changed: false, branch: "tide-chart", added: 0, removed: 0 },
];
const Repos = () => (
  <div className={SURFACE}>
    <FolderChanges repos={REPOS} project="p-site" projectName={PROJECTS[1]!.name} agentWorking={false} offline={false} onReview={() => {}} onMoved={() => {}} />
  </div>
);

export const pr = (number: number, title: string, more: Partial<Pr> = {}): Pr => ({
  number, title, state: "open", health: "ready", failed: 0, url: `https://github.com/example/tides/pull/${number}`, branch: "tide-chart", head: "a1b2c3d", checks: { ok: 4, all: 4, mark: "pass" }, updatedAtMs: NOW - 2 * HOUR, ...more,
});
const PRS: Record<string, [label: string, prs: Pr[], error?: string]> = {
  open: ["Open", [pr(42, "Draw the tide chart")]],
  draft: ["Draft", [pr(42, "Draw the tide chart", { draft: true })]],
  failed: ["Checks failed", [pr(42, "Draw the tide chart", { health: "failed", failed: 1, failedChecks: ["Build"], checks: { ok: 3, all: 4, mark: "fail" } })]],
  behind: ["Behind", [pr(42, "Draw the tide chart", { health: "behind", mergeState: "behind" })]],
  merged: ["Merged", [pr(41, "Read the stations", { state: "merged" })]],
  closed: ["Closed", [pr(40, "Try another chart", { state: "closed" })]],
  many: ["Several", [pr(45, "Add the moon"), pr(44, "Use local time", { health: "failed", failed: 2, failedChecks: ["Test"], checks: { ok: 2, all: 4, mark: "fail" } }), pr(43, "Bigger title", { draft: true }), pr(42, "Draw the tide chart"), pr(41, "Read the stations", { state: "merged" })]],
  error: ["Couldn’t check", [pr(42, "Draw the tide chart")], "GitHub didn’t answer"],
};
function Prs({ id, state }: Shown) {
  const [, first, error] = PRS[state]!;
  const [prs, setPrs] = useState(first);
  useRun(`host ${id} update-branch`, () => (setPrs((was) => was.map((each) => ({ ...each, health: "running", mergeState: "clean" }))), {}));
  useRun(`host ${id} watch`, (args) => (putRow(id, { prWatch: { enabled: args[3] === "on", on: [], prs: args[3] === "on" ? [args.at(-1)!] : [] } }), {}));
  return (
    <div className={SURFACE}>
      <PrsCard owner={id} prs={prs} kept={error ? { okAt: NOW - HOUR, error, prs } : null} nowMs={Date.now()} />
    </div>
  );
}

const steps = (...all: string[]) => ["Read the station list", "Draw the chart", "Check it on a phone", "Write the page"].map((text, at) => ({ text, status: all[at] ?? "pending" }));
const PLANS: Record<string, [label: string, plan: ReturnType<typeof steps>, working: boolean]> = {
  working: ["Working", steps("completed", "in_progress"), true],
  stopped: ["Stopped", steps("completed", "in_progress"), false],
  failed: ["One didn’t work", steps("completed", "failed", "in_progress"), true],
  done: ["Done", steps("completed", "completed", "cancelled", "completed"), false],
  one: ["One step", steps("in_progress").slice(0, 1), true],
};
const Steps = ({ id, state }: Shown) => <Plan owner={id} plan={PLANS[state]![1]} working={PLANS[state]![2]} places={undefined} surface={SURFACE} onJump={() => {}} />;

const job = (n: number, label: string, port: number) => ({ pid: 5000 + n, start_us: (NOW - n * HOUR) * 1000, label, ports: [port], apps: [] });
const RAN: Partial<Row> = { background: [job(1, "pnpm dev", 5173), job(2, "make preview", 8080)], background_ran: true } as Partial<Row>;
/** Everything else a chat ran, made and read, from the open chat as the app reads it. */
function Rest({ id, state }: Shown) {
  const full = state !== "empty";
  const turn = `${id}:turn`;
  useOpened(id, full ? { turns: [{ ...made.turn, id: turn, status: "done", startedAt: NOW - HOUR, endedAt: NOW } as Turn], items: made.items.map((item, at) => ({ ...item, turnId: turn, n: at + 1 }) as Item) } : { turns: [] });
  useRowOf(`${id}-w0`, full ? { ...worker(id, "Draw the chart"), project: "p-demo" } : {});
  useRowOf(`${id}-w1`, full ? worker(id, "Read the stations", { kind: "done", word: "Done" }) : {});
  useStart(() => (state === "reply" ? openSources(id, turn) : undefined));
  const row = useRow(id);
  useRun(`jobs ${id} stop`, (args) => (putRow(id, { ...RAN, background: row?.background?.filter((each) => String(each.pid) !== args[3]) }), {}));
  const [files] = useState((): CardFile[] => (full ? [{ id: "a-1", name: "sketch.png", mime: "image/png", url: picture(6) }, { id: "a-2", name: "stations.csv", mime: "text/csv", url: "" }] : []));
  return (
    <div className={SURFACE}>
      <AgentsCard owner={id} />
      <BackgroundCard owner={id} />
      <ResultsCard owner={id} />
      <SourcesCard owner={id} />
      <AttachmentsCard files={files} onOpen={(file, label) => openAttachment(id, file.id, label)} />
      <EmptyState variant="centered" title="Nothing here yet" detail="What this chat changes, runs and makes shows here" className="m-auto hidden only:flex" />
    </div>
  );
}

const entry = (name: string, when: string, all: Record<string, readonly [label: string, ...rest: unknown[]]> | null, Show: Entry["Show"], row?: Entry["row"]): Entry => ({ name, when, states: all ? labels(all) : undefined, Show, row });
export const summary: Group = {
  id: "summary",
  name: "Summary beside a chat",
  entries: [
    entry("Changes", "In every chat of a project with files under git. The row opens the review, which isn’t on this page.", CHECKOUTS, Changes),
    entry("Changes in several projects", "In a chat on a folder that holds several projects, once it has touched one.", null, Repos),
    entry("Pull requests", "Once the chat has a pull request. Merged ones fold away under Merged PRs.", PRS, Prs),
    entry("The agent’s steps", "Once the agent writes itself a list of several steps. Press it to see them all; it shrinks to one line when done.", PLANS, Steps),
    entry("What it ran, made and read", "Each part comes with its first helper, running app, result, link or file. With none of them the chat says so.", { full: ["Everything"], reply: ["Sources of one answer"], empty: ["Nothing yet"] }, Rest, (state) => (state === "empty" ? {} : RAN)),
  ],
};
