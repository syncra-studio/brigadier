// The Cards page: what stands inside an answer, from the same samples the thread demo draws.
import { useMemo, useRef } from "react";

import type { FoldKind } from "../../../shared/thread";
import type { Board } from "../../../shared/mockup";
import { setBoard } from "../mockup/board";
import { PrHoverCard } from "../pull-requests/hover-card";
import type { Item, Turn } from "./item";
import { rows } from "./demo-chat";
import { later, useRun } from "./demo-daemon";
import { PR } from "./demo-forms";
import { type Group, NOW, type Shown, Still } from "./demo-parts";
import DESIGN from "./demo-design.svg?no-inline";
import { AnsweredCard } from "./drawing-answer";

const files = import.meta.glob<{ items: Item[]; turn?: Partial<Turn>; board?: Board }>("../../../shared/samples/*.json", { eager: true, import: "default" });
const sample = (name: string) => files[`../../../shared/samples/${name}.json`]!;
/** A sample's rows, `at` of them; all with none. */
const of = (name: string, ...at: number[]): Item[] => (at.length ? at.map((n) => sample(name).items[n]!) : sample(name).items);
/** The same rows as if their work were under way since a moment ago. */
const now = (items: Item[]): Item[] => items.map((item) => ({ ...item, startedAt: NOW - 8_000 }) as Item);

// The samples' own designs can't run a script in a browser page: each is the same page from the page's server.
const { items: cards, board } = JSON.parse(JSON.stringify(sample("board"), (key, value) => (key === "url" ? DESIGN : value))) as { items: Item[]; board: Board };
function Mockup({ id }: Shown) {
  useMemo(() => setBoard(id, { ...board, rounds: board.rounds!.map((each) => ({ ...each, at: NOW - 72_000 })) }), [id]);
  // Build starts a builder, whose page is there a while later.
  useRun(`mockup ${id} build`, (args) => {
    const { frame } = JSON.parse(args[3]!) as { frame: string };
    const step = (phase: "building" | "built", state: "drawing" | "ready") =>
      setBoard(id, { ...board, phase, picked: frame, frames: [...board.frames, { ...board.frames.find((each) => each.id === frame)!, id: "built", kind: "built", state }] });
    later(() => step("building", "drawing"));
    later(() => step("built", "ready"), 5_000);
    return {};
  });
  return <Still id={id} items={cards} />;
}

const ANSWER = { kind: "message", role: "assistant", text: "Fixed. The test looked at the page before signing in had finished." } as Item;
/** A turn whose thoughts and steps stand folded over its answer; open from the start where it was cut short. */
function Folded({ id, state }: Shown) {
  const facts = { ms: 42_000, folded: [2, 4] as [number, number], kind: state as FoldKind };
  const steps = [...of("reasoning", 0), ...of("tool", 5), ...of("file-change", 0)];
  const more = { work: [{ turnId: `${id}:turn`, ...facts, folds: [{ id: `${id}:fold`, ...facts, openWhenLatest: state !== "work" }] }] };
  return <Still id={id} items={[...of("message", 0), ...steps, ...(state === "work" ? [ANSWER] : [])]} turn={{ status: state === "work" ? "done" : state === "failed" ? "failed" : "cancelled" }} more={more} />;
}

const PULL = { ...PR, additions: 120, deletions: 14, checks: [{ name: "Tests", state: "passed" }] };
function PullCard() {
  useRun("host @ view", () => ({ pr: { ...PULL, checkedAtMs: Date.now() } }));
  return (
    <PrHoverCard refName={PR.ref!}>
      <button type="button" className="w-fit cursor-pointer text-sm text-link">{PR.ref}</button>
    </PrHoverCard>
  );
}

const FORM = { title: "Which harbours?", rows: [{ label: "Harbour", value: "Whitby" }, { label: "From", value: "1 January" }, { label: "Email me the report", value: "Yes" }] };
function Filled({ state, go }: Shown) {
  const card = useRef<HTMLDivElement>(null);
  const answer = { kind: state === "skipped" ? "skipped" : "answered", state: state === "skipped" ? "sent" : state, at: NOW, error: state === "failed" ? "the chat was busy" : undefined } as Parameters<typeof AnsweredCard>[0]["answer"];
  const again = () => (go("sending"), setTimeout(() => go("sent"), 1_200));
  return <AnsweredCard ref={card} {...FORM} answer={answer} onRetry={state === "failed" ? again : undefined} onEdit={state === "failed" ? again : undefined} />;
}

const app = (facts: object) => ({ kind: "app", app: "a1", title: "Tide map", server: "charts", ...facts });
// A made picture is read from its chat's folder on the page's server: this one lies beside this file.
const PICTURE = { kind: "image", progress: "done", prompt: "A settings page", name: "settings.svg", attachment: `../..${DESIGN}` };

export const answer: Group = {
  id: "answer",
  name: "Inside an answer",
  entries: [
    { name: "What the work made", when: "At the end of an answer that made pictures or used pages. It stays.", Show: ({ id }) => <Still id={id} items={of("made")} turn={sample("made").turn} /> },
    rows("Written text", "Every answer. A pull request or a web page named in it shows its card when the pointer rests on it.", {
      text: ["Lists and tables", ...of("markdown", 0, 1)],
      links: ["Links, code and drafts", ...of("markdown", 2)],
      code: ["Formulas and charts", ...of("markdown", 3)],
    }),
    rows("Your messages", "Whatever you send, or another chat sends here. They stay.", {
      plain: ["Sent", ...of("message", 0)],
      steer: ["Sent while it worked", ...of("message", 2)],
      files: ["With files", ...of("message", 3)],
      peer: ["From another chat", ...of("message", 4)],
    }),
    { name: "A pull request’s card", when: "When the pointer rests on a pull request in an answer or the sidebar. It goes when the pointer leaves.", Show: PullCard },
    { name: "Folded work", when: "Over an answer, once its work ends. A press opens its steps and what the agent thought between them.", states: [["work", "Finished"], ["stopped", "You stopped it"], ["failed", "Failed"]], Show: Folded },
    rows("A step of the work", "Each thing an agent does. The steps fold into one line when the answer comes.", {
      running: ["Running", ...now(of("tool", 1))],
      failed: ["Failed", ...of("tool", 0)],
      server: ["A server’s tool", ...of("tool", 2)],
      skill: ["A skill", ...of("tool", 3)],
      web: ["A web search", ...of("tool", 4)],
      allowed: ["You allowed it", ...of("tool", 5)],
      several: ["Several at once", ...of("group", 1, 2, 3)],
      unknown: ["Not known yet", ...of("unknown")],
    }),
    rows("Changed files", "When an agent changes files. They stay with the answer.", { edited: ["Edited", ...of("file-change", 0)], added: ["Added", ...of("file-change", 1)], failed: ["Failed", ...of("file-change", 2)] }),
    rows("A command you ran", "When you type ! and a command. It stays.", { done: ["Done", ...of("shell", 0)], running: ["Running", ...of("shell", 1)], failed: ["Failed", ...of("shell", 2)] }),
    rows("A picture it draws", "When an agent makes a picture. It stays.", { running: ["Under way", ...of("image", 0)], done: ["Done", PICTURE], failed: ["Failed", ...of("image", 1)] }),
    { name: "A page design", when: "When an agent draws designs of a screen for you to pick from. It stays, and Open shows them large.", Show: Mockup },
    { name: "A form you filled in", when: "After you send or skip a form the agent drew. It stays.", states: [["sent", "Sent"], ["sending", "Sending"], ["failed", "Didn’t send"], ["skipped", "Skipped"]], Show: Filled },
    rows("A tool’s own page", "When a server’s tool answers with a page of its own. It stays.", {
      opening: ["Opening", app({})],
      failed: ["Failed", app({ failed: "The map couldn’t be loaded." })],
    }),
    rows("Helpers", "When an agent sends out a helper of its own. It changes as the helper works.", { running: ["Working", ...now(of("child-agent", 1))], done: ["Done", ...of("child-agent", 0)] }),
    rows("Workers", "When a chat leads other chats. Each line says what happened to them.", {
      started: ["Started", ...of("team", 0)],
      finished: ["Finished", ...of("team", 1)],
      failed: ["Failed", ...of("team", 2)],
      stopped: ["You stopped one", ...of("team", 3)],
      paused: ["Paused", ...of("team", 4)],
      told: ["You told one", ...of("team", 5)],
    }),
    rows("Another chat started or asked", "When an agent opens a chat for you or messages one.", {
      starting: ["Starting", ...of("started", 0)],
      started: ["Started", ...of("started", 1)],
      failed: ["Couldn’t start", ...of("started", 2)],
      asked: ["Asked, answered", ...of("peer", 0)],
      refused: ["Asked, refused", ...of("peer", 1)],
      unsure: ["Maybe not heard", ...of("peer", 2)],
      copied: ["Continued from another", ...of("forked", 0)],
      summary: ["Continued from a summary", ...of("forked", 1)],
    }),
    rows("Overnight", "When Overnight starts, and in the morning. The report stays.", { started: ["Started", ...of("overnight", 0)], report: ["The report", ...of("overnight", 1)] }),
  ],
};
