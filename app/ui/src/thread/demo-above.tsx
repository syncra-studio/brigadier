// The Cards page: what sits above the message field, in the app's own composer over a stand-in chat that queues, steers and stops.
import { useMemo, useRef, useState } from "react";

import type { Row, WorkerRow } from "../../../shared/rows";
import { useRow } from "../daemon-hooks";
import { startFork } from "../home/start";
import { gitFailed } from "../panel/notice";
import { type ComposerRow, daemonRun, SessionComposer } from "../session/composer";
import { withAnswers } from "../session/decisions";
import { useRefusal } from "../session/notices";
import { SentBubbles } from "../session/sent";
import { onRun, putRow, useRowOf, useRun } from "./demo-daemon";
import { type Entry, type Group, NOW, Rows, type Shown, turned, useChat, useOpened, useStart } from "./demo-parts";
import type { Item, Session } from "./item";

type Facts = Partial<Row> & Partial<ComposerRow>;
type Queue = NonNullable<ComposerRow["queue"]>;
type Queued = Queue["items"][number];

const MODEL: Facts = { model: "model-a" } as Facts;
const WORKING: Facts = { ...MODEL, state: "running", running: true, works: true, steer: true } as Facts;
const waits = (id: string, text: string, more: Partial<Queued> = {}): Queued => ({ id, text, ...more });

/** The composer over a chat, with a queue that does what Rust's does. */
function Composer({ id, facts, items = [], more, offline = false }: { id: string; facts: Facts; items?: Partial<Item>[]; more?: Partial<Session>; offline?: boolean }) {
  const store = useChat(id, items, facts.running ? {} : { status: "done", endedAt: NOW }, more);
  const source = useMemo(() => withAnswers(store), [store]);
  const now = useRef(facts);
  useStart(() => putRow(id, facts));
  const put = (next: Facts) => {
    now.current = { ...now.current, ...next, touched: Date.now() } as Facts;
    putRow(id, now.current);
    return { at: (now.current as { touched: number }).touched };
  };
  const queue = (): Queue => now.current.queue ?? { paused: false, items: [] };
  const said = (cid: string, text: string) =>
    store.set((was) => ({
      ...was,
      turns: was.turns.at(-1)?.status === "running" ? was.turns : [...was.turns, { ...was.turns[0]!, id: cid, status: "running", startedAt: Date.now(), endedAt: null }],
      items: [...was.items, { kind: "message", role: "user", text, streaming: false, origin: "user", cid, id: cid, n: was.items.length + 1, turnId: was.turns.at(-1)?.status === "running" ? was.turns.at(-1)!.id : cid } as unknown as Item],
    }));
  useRun(`send ${id}`, (args) => {
    said(args[args.indexOf("--cid") + 1]!, args[2]!);
    return put({ running: true, state: "running", resumable: false });
  });
  useRun(`stop ${id}`, () => {
    store.set(turned({ status: "cancelled", endedAt: Date.now() }));
    return put({ running: false, state: "idle", resumable: true, queue: { ...queue(), paused: queue().items.length > 0 } });
  });
  useRun(`queue ${id}`, (args) => {
    const [what, one = "", to] = args.slice(2);
    const { items: all, editing } = queue();
    const rest = all.filter((each) => each.id !== one);
    const it = all.find((each) => each.id === one);
    const set = (next: Partial<Queue>) => put({ queue: { ...queue(), ...next } });
    const placed = (item: Queued, slot: number) => rest.toSpliced(slot, 0, item);
    if (what === "add") {
      const flag = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
      const parts = flag("--parts");
      return set({ items: all.toSpliced(Number(flag("--at") ?? all.length), 0, { id: flag("--qid")!, text: one, ...(parts && { parts: JSON.parse(parts) }), ...(args.includes("--shell") && { shell: "wait" as const }) }), editing: null });
    }
    if (what === "remove") return set({ items: rest, ...(editing?.id === one && { editing: null }) });
    if (what === "move" && it) return set({ items: placed(it, Number(to)) });
    if (what === "edit" && it) return set({ items: rest, editing: { id: one, text: it.text, parts: it.parts, slot: all.indexOf(it) } });
    if (what === "restore" && editing) return set({ items: all.toSpliced(editing.slot, 0, { id: editing.id, text: editing.text, parts: editing.parts }), editing: null });
    if (what === "steer" && it) {
      if (!it.to) said(one, it.text);
      return put({ running: true, state: "running", queue: { ...queue(), items: rest } });
    }
    if (what === "resume") {
      const first = all[0];
      if (first) said(first.id, first.text);
      return put({ running: true, state: "running", resumable: false, quit: false, queue: { paused: false, items: all.slice(1) } } as Facts);
    }
    return { ok: false, gone: true, error: "no queued message" };
  });
  const row = useRow(id) as ComposerRow | undefined;
  return (
    <div className="flex flex-col gap-4">
      <Rows source={source} />
      <SentBubbles id={id} source={source} />
      <SessionComposer id={id} row={row} offline={offline} source={source} />
    </div>
  );
}

const states = (all: Record<string, readonly [label: string, ...rest: unknown[]]>) => Object.entries(all).map(([state, [label]]) => [state, label] as const);

const QUEUES: Record<string, [label: string, facts: Facts]> = {
  waiting: ["Waiting", { ...WORKING, queue: { paused: false, items: [waits("q-1", "Then add the high tides for August"), waits("q-2", "And make the title bigger"), waits("q-3", "Last, write the report")] } }],
  paused: ["Paused", { ...MODEL, resumable: true, queue: { paused: true, items: [waits("q-1", "Then add the high tides for August"), waits("q-2", "And make the title bigger")] } }],
  refused: ["Couldn’t send", { ...MODEL, queue: { paused: true, items: [waits("q-1", "Then add the high tides for August", { error: "The agent didn’t start" })] } }],
  fixed: ["Agent can’t take it early", { ...WORKING, steer: false, queue: { paused: false, items: [waits("q-1", "Then add the high tides for August")] } }],
  shell: ["Your own command", { ...WORKING, queue: { paused: false, items: [waits("q-1", "pnpm build", { shell: "wait" }), waits("q-2", "Fix what the build says")] } }],
  worker: ["To a worker", { ...WORKING, queue: { paused: false, items: [waits("q-1", "Use the new chart colours", { to: "w-chart" })] } }],
  ended: ["To a worker that ended", { ...WORKING, queue: { paused: false, items: [waits("q-1", "Use the new chart colours", { to: "w-chart", error: "ended" })] } }],
  peer: ["From another chat", { ...WORKING, queue: { paused: false, items: [waits("q-1", "[From another session]\n\nThe station list moved to a new page.", { origin: "peer:s-site" })] } }],
};
function Waiting({ id, state }: Shown) {
  const named = state === "worker" || state === "ended";
  useRowOf("w-chart", named ? worker(id, "Draw the chart", state === "ended" ? { kind: "stopped", word: "Ended" } : {}) : {});
  useRowOf("s-site", { title: "Website" });
  return <Composer id={id} facts={QUEUES[state]![1]} />;
}

export const worker = (parent: string, title: string, facts: Partial<WorkerRow> = {}): Facts => ({
  title, state: "running", running: true,
  worker: { parent, root: parent, depth: 1, brief: title, started: NOW - 95_000, kind: "working", word: "Working", model: "Model B", receipt: "", ...facts } as WorkerRow,
});
const reading = (input: string) => ({ now: { step: "read", name: "read", input, description: null } as WorkerRow["now"] });
const TEAMS: Record<string, [label: string, ...workers: Facts[]]> = {
  one: ["One", worker("", "Draw the chart", { ...reading("src/chart.ts"), added: 48, removed: 3 })],
  several: ["Several", worker("", "Draw the chart", { ...reading("src/chart.ts"), added: 48, removed: 3 }), worker("", "Read the stations", reading("stations.csv")), worker("", "Write the page", { kind: "needsYou", word: "Needs you" })],
  paused: ["All paused", worker("", "Draw the chart", { kind: "paused", word: "Paused" }), worker("", "Read the stations", { kind: "paused", word: "Paused" })],
  limit: ["At a limit", worker("", "Draw the chart", { kind: "limit", word: "Usage limit" })],
  review: ["Being reviewed", worker("", "Draw the chart", { added: 48, removed: 3 }), worker("", "Review the chart", { reviews: "0", ...reading("src/chart.ts") })],
};
/** Up to three workers of a chat, which its buttons pause, resume and end. */
function Team({ id, state }: Shown) {
  const all = TEAMS[state]!.slice(1) as Facts[];
  const name = (at: number) => `${id}-w${at}`;
  const facts = (at: number): Facts => {
    const one = all[at];
    // One the state doesn't have is no worker: a chat of its own nobody names.
    return one ? { ...one, worker: { ...one.worker!, parent: id, root: id, reviews: one.worker!.reviews ? name(Number(one.worker!.reviews)) : null } } : {};
  };
  useRowOf(name(0), facts(0));
  useRowOf(name(1), facts(1));
  useRowOf(name(2), facts(2));
  useRun(`workers ${id}`, ([, , how, ...ids]) => {
    const [kind, word] = how === "pause" ? ["paused", "Paused"] : how === "resume" ? ["working", "Working"] : ["stopped", "Ended"];
    for (const each of ids) {
      const was = facts(Number(each.at(-1)));
      putRow(each, { ...was, worker: { ...was.worker!, kind: kind as WorkerRow["kind"], word: word! } });
    }
    return {};
  });
  return <Composer id={id} facts={WORKING} />;
}

const helper = (id: string, n: number, title: string) => ({ kind: "childAgent", id: `${id}-h${n}`, n, turnId: `${id}:turn`, sessionId: `${id}-s${n}`, title, progress: "running", startedAt: NOW - n * 20_000 }) as unknown as Item;
function Helpers({ id, state }: Shown) {
  useOpened(id, { items: ["Find every station", "Check the tide times"].slice(0, state === "one" ? 1 : 2).map((title, at) => helper(id, at + 1, title)) });
  return <Composer id={id} facts={WORKING} />;
}

const job = (n: number, label: string, more: object = {}) => ({ pid: 4000 + n, start_us: (NOW - n * 60_000) * 1000, label, ports: [], apps: [], under: true, ...more });
function Background({ id, state }: Shown) {
  const facts: Facts = {
    ...WORKING,
    ...(state === "watch" ? { watches: [{ task: "t-1", label: "Wait for the build to finish", started: NOW - 30_000 }] } : { background: [job(1, "pnpm test --watch"), job(2, "make tides")].slice(0, state === "one" ? 1 : 2) }),
  } as Facts;
  return <Composer id={id} facts={facts} />;
}

const USING: Record<string, [label: string, use: Partial<NonNullable<Row["computerUse"]>>]> = {
  running: ["Using it", { state: "running" }],
  paused: ["Paused", { state: "paused" }],
  queued: ["In line for it", { state: "queued", ahead: 1 }],
};
function UsingComputer({ id, state }: Shown) {
  const facts = (use: object): Facts => ({ ...WORKING, computerUse: { state: "running", app: "Notes", window: "Notes", step: "Clicking in Notes", path: "", since: NOW, ...use } }) as Facts;
  useRun(`computer pause ${id}`, () => (putRow(id, facts({ state: "paused" })), {}));
  useRun(`computer resume ${id}`, () => (putRow(id, facts({ state: "running" })), {}));
  return <Composer id={id} facts={facts(USING[state]![1])} />;
}

const NIGHTS: Record<string, [label: string, night: NonNullable<Row["overnight"]>]> = {
  work: ["At work", { state: "night", since: NOW - 3 * 3_600_000, step: "work" }],
  try: ["Trying it out", { state: "night", since: NOW - 5 * 3_600_000, step: "try" }],
  fix: ["Fixing", { state: "night", since: NOW - 6 * 3_600_000, step: "fix" }],
  asking: ["Before you go", { state: "asking" }],
};
function Night({ id, state }: Shown) {
  const facts = { ...WORKING, overnight: NIGHTS[state]![1] } as Facts;
  useRun(`overnight ${id}`, (args) => {
    putRow(id, { ...facts, overnight: args[2] === "on" ? { state: "asking" } : null, overnight_op: args.at(-1) } as Facts);
    return {};
  });
  return <Composer id={id} facts={facts} />;
}

const OFFER = { id: "o-above", state: "open", need: "setup", feature: "github", title: "Connect GitHub", explain: "Pull requests and checks show beside the chat.", why: "I want to open the pull request.", accept: "Connect", steps: [], fields: [] };
const AwayOffer = ({ id }: Shown) => {
  // Its card is in the chat, scrolled away: here the composer alone, so it stays out of view.
  const store = useChat(id, [{ kind: "offer", offer: { ...OFFER, id: `${id}-offer` } } as unknown as Partial<Item>]);
  return <SessionComposer id={id} row={useRow(id) as ComposerRow | undefined} offline={false} source={store} />;
};

const PAUSED_FACTS: Facts = { ...MODEL, resumable: true, queue: { paused: true, items: [waits("q-1", "Then add the high tides for August")] } };
function SendPaused({ id }: Shown) {
  // The words are in the field already, so Send is all there is to press.
  useRun(`draft ${id}`, () => ({ draft: JSON.stringify({ parts: ["Use the local time instead"], attachmentIds: [] }), rev: 1 }));
  return <Composer id={id} facts={PAUSED_FACTS} />;
}

const NOTICES: Record<string, [label: string]> = {
  sending: ["Couldn’t send"],
  disk: ["Disk full"],
  setup: ["Setup failed"],
  quit: ["Stopped by quitting"],
  git: ["Git failed"],
  retiring: ["Model going away"],
  offline: ["Reconnecting"],
};
const SETUP = { steps: [{ kind: "worktree", state: "done" }, { kind: "setupScript", state: "failed", error: "pnpm: command not found" }] } as unknown as Session["setup"];
function Said({ id, state }: Shown) {
  if (state === "sending" || state === "disk") return <Refused id={id} text={state === "disk" ? "Your disk is full, so Brigadier couldn’t save this. Free some space and try again." : "The agent didn’t start: command not found"} />;
  if (state === "git") return <GitSaid id={id} />;
  if (state === "quit") return <Quit id={id} />;
  return <Composer id={id} offline={state === "offline"} facts={state === "retiring" ? ({ ...MODEL, model: "model-old" } as Facts) : MODEL} more={state === "setup" ? { setup: SETUP } : undefined} />;
}
/** In a group of its own: the app has one open chat, and the helpers above need it. */
export const NotLoaded = ({ id }: { id: string }) => (useOpened(id, null), (<Composer id={id} facts={MODEL} />));
function Refused({ id, text }: { id: string; text: string }) {
  useRefusal(id, "send", text, () => {});
  return <Composer id={id} facts={MODEL} />;
}
function GitSaid({ id }: { id: string }) {
  useStart(() => gitFailed({ session: id }, "Couldn’t push: the branch on GitHub has commits you don’t have.", "! [rejected] tides -> tides (fetch first)\nerror: failed to push some refs"));
  return <Composer id={id} facts={MODEL} />;
}
function Quit({ id }: { id: string }) {
  useRowOf(`${id}-other`, { title: "Website", quit: true } as Facts);
  return <Composer id={id} facts={{ ...MODEL, quit: true, resumable: true } as Facts} />;
}

/** A chat that couldn't start, started for real against the stand-in; the page's own address is put back at once. */
function NotStarted() {
  const [made, setMade] = useState<string>();
  useStart(() => {
    const over = onRun("fork", () => ({ ok: false, error: "The agent didn’t start: command not found" }));
    const here = location.hash;
    setMade(startFork("s-src", "p-demo", "a-1", "local", "", "Tide tables"));
    history.replaceState(null, "", here);
    return over;
  });
  return made && <Composer id={made} facts={MODEL} />;
}

const entry = (name: string, when: string, all: Record<string, readonly [label: string, ...rest: unknown[]]> | null, Show: Entry["Show"]): Entry => ({ name, when, states: all ? states(all) : undefined, Show });
export const above: Group = {
  id: "above",
  name: "Above the message field",
  entries: [
    entry("Messages waiting their turn", "When you send while the agent works, or after Stop. Each goes at the turn’s end, or at once with its arrow. You can move, edit and delete them.", QUEUES, Waiting),
    entry("Sending while the queue is paused", "When you send with paused messages in line. Press Send to be asked.", null, SendPaused),
    entry("A setup card waits out of view", "When a setup card waits on you and is scrolled away. Show brings it back; it goes once the card is in view or answered.", null, AwayOffer),
    entry("Workers at work", "While workers of this chat run, wait or are paused. Goes once all have ended.", TEAMS, Team),
    entry("The agent’s own helpers", "While the agent has started helpers of its own. Goes as they finish.", { one: ["One"], two: ["Two"] }, Helpers),
    entry("Running in the background", "While a command the agent put in the background runs. Goes once it ends or you stop it.", { one: ["One"], two: ["Two"], watch: ["Waiting for something"] }, Background),
    entry("Using your computer", "While this chat’s agent uses an app on this computer.", USING, UsingComputer),
    entry("Overnight", "While it finishes the job without you. “I’m back” ends it.", NIGHTS, Night),
    entry("Short notices", "When something about this chat went wrong or needs a word. ✕ hides it.", NOTICES, Said),
    entry("A chat couldn’t start", "When a new chat or a fork couldn’t be made. Try again asks once more.", null, NotStarted),
  ],
};
