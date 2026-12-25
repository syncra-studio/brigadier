// The Cards page: what a chat says of itself: limits and switches, notices, failures, and the agent's work on screen.
import { useState } from "react";

import { useDaemonStatus } from "../daemon-hooks";
import { openThread } from "../daemon";
import { onRun, putRow, putThread, useRun } from "./demo-daemon";
import { changed, type Entry, type Group, NOW, picture, Rows, type Shown, Still, type Store, turned, useChat, useStart } from "./demo-parts";
import { Raised } from "./demo-offers";
import type { Item } from "./item";

type Switch = Extract<Item, { kind: "switch" }>;
const HOUR = 3_600_000;

/** The limit row, its switch taken a moment later as Rust does. */
function Limit({ id, go, item }: Shown & { item: Partial<Switch> }) {
  const store = useChat(id, [{ kind: "switch", state: "limit", reason: "usage-limit", handoff: true, automatic: false, text: "Usage limit reached", backend: "agent-a", account: "work", resets: NOW + 2 * HOUR, ...item } as Partial<Item>], { status: "done", endedAt: NOW });
  useRun(`switch ${id}`, (args) => {
    if (args.includes("--look")) return { connections: { gained: [], lost: item.state === "limit" ? ["Calendar"] : [] } };
    const to = item.reason === "unresumable" ? "a new conversation" : "Home (Agent A)";
    const step = (state: Switch["state"]) => (store.set(changed(0, { state, to, model: "Model A" })), go(state));
    step("switching");
    setTimeout(() => step("switched"), 2_000);
    return {};
  });
  return <Rows source={store} />;
}
const limit = (name: string, when: string, items: Record<string, [label: string, item: Partial<Switch>]>): Entry => ({
  name,
  when,
  states: Object.entries(items).map(([state, [label]]) => [state, label] as const),
  Show: (shown) => <Limit {...shown} item={(items[shown.state] ?? Object.values(items)[0]!)[1]} />,
});

export const limits: Group = {
  id: "limits",
  name: "Limits and switches",
  entries: [
    limit("Usage limit reached", "When an agent’s account has used up its limit. Changes in place once you switch, or once the limit resets.", {
      limit: ["Reached", { state: "limit" }],
      switching: ["Switching", { state: "switching", from: "Work (Agent A)", to: "Home (Agent A)" }],
      switched: ["Switched", { state: "switched", from: "Work (Agent A)", to: "Home (Agent A)", model: "Model A" }],
      failed: ["Switch failed", { state: "failed", to: "Home (Agent A)", error: "Home isn’t signed in any more" }],
      over: ["Nothing switched", { state: "over" }],
      carried: ["Went on after reset", { state: "over", carried: NOW }],
    }),
    limit("No other account", "When the limit is reached and no other login of that agent is signed in.", {
      limit: ["One login", { backend: "agent-b", account: "" }],
      keeps: ["Agent with one login only", { backend: "agent-c", account: "" }],
    }),
    limit("Plan ended or no credits left", "When an account’s plan ended or its credits ran out. There is no reset to wait for.", {
      limit: ["Ended", { reason: "credits", text: "Credits ran out", resets: null }],
      switched: ["Switched", { reason: "credits", state: "switched", from: "Work (Agent A)", to: "Home (Agent A)", resets: null }],
    }),
    limit("Can’t go on in this account", "When an agent won’t open this conversation on the account you picked. Goes once a new one starts.", {
      limit: ["Asking", { reason: "unresumable", text: "This conversation can’t be opened on this account", resets: null }],
      switching: ["Starting", { reason: "unresumable", state: "switching", to: "a new conversation" }],
      switched: ["Started", { reason: "unresumable", state: "switched", to: "a new conversation" }],
      failed: ["Failed", { reason: "unresumable", state: "failed", to: "a new conversation", error: "The agent didn’t start" }],
    }),
    limit("Moved on by itself", "When you let Brigadier switch by itself at a limit.", {
      next: ["About to move", { state: "next", automatic: true, to: "Agent B" }],
      switched: ["Moved", { state: "switched", automatic: true, from: "Work (Agent A)", to: "Agent B", agent: "Agent B", model: "Model B", toBackend: "agent-b" }],
      connections: ["With other connections", { state: "switched", automatic: true, from: "Work (Agent A)", to: "Agent B", agent: "Agent B", model: "Model B", connections: { gained: ["Tickets"], lost: ["Calendar"] } }],
    }),
    limit("You picked another agent’s model", "When you pick a model of another agent. The next message goes to it.", {
      switching: ["Switching", { state: "switching", reason: "picked", from: "Agent A", to: "Agent B", model: "Model B", text: "" }],
      switched: ["Switched", { state: "switched", reason: "picked", from: "Agent A", to: "Agent B", model: "Model B", text: "" }],
      failed: ["Failed", { state: "failed", reason: "picked", from: "Agent A", to: "Agent B", model: "Model B", text: "", error: "Agent B isn’t signed in" }],
    }),
  ],
};

/** A row that only shows, one for each state. */
export function rows(name: string, when: string, states: Record<string, [label: string, ...items: object[]]>, turn: object = {}, row?: Entry["row"]): Entry {
  return { name, when, row, states: Object.entries(states).map(([state, [label]]) => [state, label] as const), Show: ({ id, state }) => <Still id={id} items={states[state]!.slice(1) as Partial<Item>[]} turn={turn} /> };
}
const notice = (facts: object) => ({ kind: "notice", ...facts });
const failed = (why: string, text: string | null = null, cause: string | null = null) => notice({ reason: "failed", why, cause, text });

/** A failed turn in the open chat, whose Try again carries on in it. */
function FailedTurn({ id, state }: Shown) {
  const store = useChat(id, [{ kind: "message", role: "user", text: "Draw the tide chart for Whitby." } as Partial<Item>, failed("turn-failed", "The connection was lost.", state) as Partial<Item>], { status: "failed", endedAt: NOW });
  const { daemon } = useDaemonStatus();
  useStart(() => {
    if (!daemon) return;
    putThread(id, store.get());
    openThread(id);
  }, String(daemon));
  useRun(`reconnect ${id}`, () => {
    putRow(id, { state: "running", reconnect: { turn: `${id}:turn` } as never });
    setTimeout(() => {
      putRow(id);
      store.set(changed(1, { resumed: true }));
    }, 3_000);
    return {};
  });
  return <Rows source={store} />;
}

const BETTER: Record<string, [label: string, facts: object, title?: string]> = {
  browser: ["Your own browser", { reason: "other-browser", feature: "browser" }],
  signins: ["Without your sign-ins", { reason: "other-browser", feature: "browser-import" }],
  ios: ["Another iPhone simulator", { reason: "other-sim", target: "ios" }, "iPhone"],
  android: ["Another Android emulator", { reason: "other-sim", target: "android" }, "Android"],
};
function Better({ id, state }: Shown) {
  const [, facts, title] = BETTER[state]!;
  const [up, setUp] = useState<string>();
  useRun(`offer ${id} raise`, (args) => (setUp(args[3]), { id: `offer-${id}-0` }));
  return (
    <div className="flex flex-col gap-4">
      <Still id={id} items={[notice(facts) as Partial<Item>]} />
      {up && <Raised id={id} feature={up} title={title} />}
    </div>
  );
}

export const notices: Group = {
  id: "notices",
  name: "Notices and errors",
  entries: [
    { name: "The turn failed", when: "When the connection drops or the model is too busy. Try again carries on where it stopped.", states: [["connection", "Connection lost"], ["capacity", "Model busy"], ["timeout", "No answer"]], row: { state: "failed" }, Show: FailedTurn },
    rows("The agent couldn’t go on", "At the end of a turn that failed for another reason. It stays, as what happened.", {
      failed: ["Ended early", failed("turn-failed", "exit status 1")],
      start: ["Couldn’t start", failed("start-failed", "command not found")],
      model: ["Model not available", failed("model-unavailable")],
      safety: ["Ended for safety", failed("ended-for-safety")],
      full: ["Conversation too long", failed("context-full")],
      blocked: ["Reply held back", notice({ reason: "blocked", text: "This reply was withheld by a safety check." })],
    }, { status: "failed" }),
    rows("Sign-in needed", "When the agent, or a server it uses, isn’t signed in. It links to where you sign in.", {
      agent: ["The agent", notice({ reason: "sign-in", text: "Not signed in" })],
      plugin: ["A server", notice({ reason: "sign-in", text: "Tickets needs you to sign in again", plugin: "server:tickets" })],
    }),
    { name: "A better place for this", when: "The first time an agent uses your own browser, or a simulator outside Brigadier. Its button puts up the setup card, or opens the import.", states: Object.entries(BETTER).map(([state, [label]]) => [state, label] as const), Show: Better },
    rows("Plain notices", "What the agent’s own tool, or Brigadier, says between steps. They stay.", {
      info: ["For your information", notice({ level: "info", text: "Resumed from the saved conversation." })],
      warning: ["Careful", notice({ level: "warning", text: "The working tree has uncommitted changes." })],
      error: ["Error", notice({ level: "error", text: "The agent’s process ended unexpectedly." })],
      untrusted: ["Folder not trusted", notice({ reason: "untrusted" })],
    }),
    rows("Lines across the chat", "Where something about the chat changed. They stay.", {
      model: ["Model picked", { kind: "line", reason: "model", why: "changed", from: "Model A", to: "Model B" }],
      moved: ["Model rerouted", { kind: "line", reason: "model", why: "rerouted", from: "Model A", to: "Model B" }],
      stopped: ["You stopped it", { kind: "line", reason: "stopped", ms: 42_000 }],
      lead: ["Its lead stopped it", { kind: "line", reason: "stopped", ms: null, by: "lead", from: "s-lead" }],
      quit: ["Quit stopped it", { kind: "line", reason: "stopped", ms: 42_000, by: "quit" }],
      paused: ["Paused", { kind: "line", reason: "paused", ms: 5_000 }],
      interrupted: ["Cut off", { kind: "line", reason: "interrupted" }],
      review: ["Ended by its reviewer", { kind: "line", reason: "review-ended" }],
      retried: ["Tried again", { kind: "line", reason: "retried" }],
    }),
    { name: "Stopped going in circles", when: "When two fresh starts in a row got nowhere. Goes once you press Continue.", Show: Stalled },
    rows("Making room in the conversation", "When a long conversation is summed up so it can go on.", {
      running: ["Under way", { kind: "compaction", summary: null, progress: "running" }],
      done: ["Done", { kind: "compaction", summary: "Fixed the login test; logout left to check.", progress: "done" }],
      failed: ["Failed", { kind: "compaction", summary: null, progress: "failed" }],
    }),
  ],
};

function Stalled({ id }: Shown) {
  const store = useChat(id, [{ kind: "line", reason: "stalled" }], { status: "done", endedAt: NOW });
  useStart(() => putRow(id, { stalled: `${id}:turn` } as never));
  useRun(`rebirth ${id}`, () => (setTimeout(() => putRow(id), 1_500), {}));
  return <Rows source={store} />;
}

const uses = (surface: string, verb: string, rest: string, more: object = {}) => ({ kind: "tool", name: "shell", input: `${surface} ${verb} ${rest}`, output: "", progress: "done", exitCode: 0, startedAt: NOW - 20_000, endedAt: NOW - 18_000, uses: { surface, verb, rest }, ...more });
const WORK = {
  browser: [uses("browser", "open", "https://example.com/tides"), uses("browser", "click", "e12")],
  computer: [uses("computer", "see", "Notes"), uses("computer", "click", "Notes 14")],
  sim: [uses("sim", "launch", "iPhone 17"), uses("sim", "tap", "iPhone 17 e4")],
};
/** Work on screen from its start to its end; `shows`, whether a picture of it was ever taken. */
function OnScreen({ id, state, surface, shows }: Shown & { surface: keyof typeof WORK; shows: boolean }) {
  const steps = WORK[surface];
  const store: Store = useChat(id, [{ kind: "live", picture: `${id}-picture` }, ...steps.slice(0, -1), { ...steps.at(-1)!, progress: "running", exitCode: null, endedAt: null }] as Partial<Item>[]);
  useStart(() => onRun(`computer picture ${id}`, () => ({ picture: shows ? picture(9).split(",")[1] : null })));
  useStart(() => {
    putRow(id, { state: "running", works: true, running: true, computerUse: surface === "computer" && shows ? { state: "running", app: "Notes", window: "Notes", step: "", path: "", since: NOW } : null });
    if (state !== "done") return;
    // Its last picture is the one it keeps, so it has to have been at work for a moment.
    const timer = setTimeout(() => {
      store.set((was) => turned({ status: "done", endedAt: Date.now() })(changed(steps.length, { progress: "done", exitCode: 0, endedAt: Date.now() })(was)));
      putRow(id);
    }, shows ? 2_000 : 0);
    return () => clearTimeout(timer);
  });
  return <Rows source={store} />;
}
const screen = (name: string, when: string, surface: keyof typeof WORK, shows = false): Entry => ({ name, when, states: [["live", "At work"], ["done", "Finished"]], Show: (shown) => <OnScreen {...shown} surface={surface} shows={shows} /> });

const handoff = (status: string, note: string | null = null) => ({ kind: "browser_handoff", tab: "t-1", site: "staging.example.com", reason: "Sign in to the staging site", status, note });
export const screens: Group = {
  id: "screen",
  name: "Work on screen",
  entries: [
    screen("In an app, with a picture", "While an agent uses an app. Once finished it’s a small card with its last picture. “Finished” works for two seconds first, to have one.", "computer", true),
    screen("In an app, no picture", "The same, when no picture of the window could be taken. Once finished it’s one line.", "computer"),
    screen("In the browser", "While an agent uses a page. Finished with no picture, it’s one line.", "browser"),
    screen("On a simulator", "While an agent uses a phone or tablet drawn on this computer. It has no picture, so it ends as one line.", "sim"),
    rows("The page is yours for a moment", "When the agent hands you its tab, to sign in or pass a check. Ends when you hand it back.", {
      waiting: ["Waiting", handoff("waiting")],
      back: ["Handed back", handoff("handed_back", "Signed in as Sam")],
      closed: ["Tab closed", handoff("closed")],
      ended: ["Agent stopped", handoff("ended")],
    }),
    rows("Asked to use an app, turned down", "What stays when you say no to an app.", {
      denied: ["Turned down", { kind: "approval", request: { id: "a-1", action: "app", reason: null, input: "/System/Applications/Notes.app", body: "To copy the shopping list", grant: { scope: "tool", pattern: "Notes" } }, decision: "denied" }],
    }),
  ],
};
