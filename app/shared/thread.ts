import type { Offer } from "./offer";
import type { PendingApproval, PendingQuestion } from "./cards";
import type { Draft } from "./draft";
import type { AppCard } from "./app-card";
import type { Drawing } from "./draw";
import type { Board, BoardRow } from "./mockup";
import type { Made } from "./session/made";
import type { Connections } from "./words";

// What the thread view draws, for both apps [D58]. Rust folds provider events into these; the UI only draws them.

// Draft contract Rust must meet, not final: `n`, `origin`, `backend`, the `group` row, `StepKind` and `Work`, and
// `sentAt`, a tool's `step`/`startedAt`/`endedAt`, `added`/`removed`, `action`, `heading`, a compaction's `progress`
// a turn's `waitingSince`/`waitedMs`, and a subagent's `startedAt`/`endedAt`/`current`/`steps`/`answer`.
// A null number or text means "not reported": rows show nothing for it, never 0 or an empty label.

export type Session = {
  id: string;
  title: string;
  /** The `n` of the first row sent, or null when the whole history came. */
  before?: number | null;
  /** After find went to an island far up: the `n` of the first newer row not held, or null when they reach the newest. */
  after?: number | null;
  turns: Turn[];
  /** Every item of every turn, oldest first: the rows of the thread. */
  items: Item[];
  /** Every subagent's row, oldest first, whether `items` holds it or not; absent from a computer on an older version. */
  subagents?: Item[];
  /** One per finished turn that did work. */
  work?: Work[];
  /** Rust places the latest setup under this row, its launch's input; null while that row isn't in yet. */
  setup?: Setup | null;
  /** Requests still waiting on the user, replayed on reconnect and reconciled by CLI id. */
  approvals?: PendingApproval[];
  questions?: PendingQuestion[];
  /** The user messages a rewind can go back to, by command id; Rust decides [D384]. */
  rewind?: string[];
  /** Its Mockups board, whole, as Rust keeps it, or null; a frame's own `board` replaces it. */
  board?: Board | null;
  /** Its tabs on the computer, as Rust lists them for the phone; a frame's own `tabs` replaces them. */
  tabs?: { open: SessionTab[]; closed: SessionTab[] };
};

/** One tab of a session on the computer: `target` what it shows (an address, a path, a worker), `driver` the agent's
 *  session working it, `scope` a Review tab's last scope, `at` when a closed one closed,
 *  `live` whether a terminal's shell runs (absent from an older computer, null when unknown). */
export type SessionTab = { id: string; kind: string; target?: string | null; driver?: string | null; scope?: string | null; at?: number; live?: boolean | null };

/** Rust owns the reached steps, their order, state and placement; the UI writes their words. */
export type Setup = {
  state: "running" | "done" | "failed";
  after: string | null;
  steps: SetupStep[];
};
export type SetupStep = {
  state: "running" | "done" | "failed";
  error: string | null;
  code?: number | null;
  signal?: number | null;
  interrupted?: boolean;
  /** Ended at its project's time limit, after `minutes`. */
  timedOut?: boolean;
  minutes?: number | null;
} & ({ kind: "worktree"; branch: string | null; base: string | null } | { kind: "build"; beside?: boolean } | { kind: "setupScript" } | { kind: "background" } | { kind: "cli"; cli: string | null });

export type Turn = Made & {
  /** Actions turned down, even when none ran and there is no work fold. */
  denied?: number;
  /** Its agent's own safety check gave no verdict on an action, so the rest of the turn asks you instead (D455). */
  unchecked?: boolean;
  id: string;
  status: "running" | "done" | "failed" | "cancelled";
  startedAt: number;
  endedAt: number | null;
  /** Which backend ran the turn. */
  backend?: string;
  /** When the running turn began waiting on the user (a question or an approval); null when it isn't waiting. */
  waitingSince?: number | null;
  /** That wait is a worker's on its lead alone, not on the user. */
  waitsOnLead?: boolean | null;
  /** How long the turn has waited in all, on the user or its lead (ms). */
  waitedMs?: number;
  /** Drawn stopped by the UI while the user's Stop is on its way to Rust [D693]. */
  stopping?: true;
  /** Its subagents still running after its answer: its block stays open, counting, until the last ends [D114]. */
  helpers?: number;
  /** Answered while its subagents run, or till the agent wakes once they ended: one open block, drawn as running [D118]. */
  held?: boolean;
  /** Rows of its block that stay visible while it is shut, as once it folds [D63]: running, its latest words and its live run too. */
  kept?: number[];
  /** When those subagents last did anything (ms); past 30 minutes of quiet, the block offers Stop. */
  heardAt?: number;
  /** Its parent's turn handling a worker's ask: hidden whole, it shows nothing running [D119]. */
  quiet?: boolean;
  /** Live: the `n` its "Working for" header sits over, after the rows that woke it; null for a quiet turn. */
  workStart?: number | null;
  /** Live: its header holds rows folded away; absent from a computer on an older version, whose `kept` leaves out the agent's latest words. */
  liveFolds?: boolean;
  /** The work block it goes on in, by that block's first turn. */
  block?: string;
  /** Ended, what its block stays open on, how many of each; only `since`: nothing any more, its agent about to wake. */
  waits?: { workers?: number; subagents?: number; jobs?: number; you?: boolean; since?: number };
  /** How long it stood idle between its wakes, which its clock leaves out. */ idleMs?: number;
};

/** What a step of work did, provider-neutral. */
export type StepKind = "read" | "edit" | "list" | "search" | "run" | "web" | "agent" | "skill" | "other";

/**
 * A finished turn's work: how long it took and the items folded under "Worked for …", by `n`, first and last.
 * `ms` leaves out the turn's waits on the user (`Turn.waitedMs`): "Worked for 3m 4s · waited for 1m 2s".
 * `kept`: rows in it that stay visible, its questions with the user's answers [D99].
 * It folds exactly one turn. A background job still running after the turn ends is its own status, not part of it.
 */
export type Work = { turnId: string; ms: number; folded: [number, number]; kept?: number[]; /** Its approvals the user or a rule turned down. */ denied?: number; kind?: FoldKind; /** Its folds, a steer splitting one in two. */ folds?: WorkFold[] };

/** What a fold's header says: "Worked for", "Continued for" (after a steer), "Stopped after", "Failed after". */
export type FoldKind = "work" | "continued" | "stopped" | "failed";

/** One fold of a turn's work; `openWhenLatest`: opened while its turn is the newest (a stop or a failure). */
export type WorkFold = { id: string; kind: FoldKind; ms: number; waitedMs?: number; folded: [number, number]; kept?: number[]; denied?: number; openWhenLatest?: boolean; /** Another session's message its agent had nothing to answer. */ silent?: boolean; /** It ended with no reply, its agent waiting on its workers. */ waits?: boolean };

/** How far an action has got. */
export type Progress = "pending" | "running" | "done" | "failed" | "cancelled";

export type FileChange = {
  path: string;
  change: "added" | "modified" | "deleted" | "renamed";
  /** The old path of a renamed file. */
  from: string | null;
  /** Unified diff; null when the CLI reported none (some report only the path and kind): its row then shows no diff, never an empty one. */
  diff: string | null;
  /** Lines added and removed; null when not reported. */
  added: number | null;
  removed: number | null;
};

/** What an approval asks to do, provider-neutral (the old app's approval kinds). */
export type ApprovalAction = "command" | "edit" | "network" | "permission" | "plan" | "land" | "message" | "browser" | "computer" | "simulator" | "app" | "other";

type Base = {
  id: string;
  turnId: string;
  /** Rust hides work that is still awaiting approval, including groups with no visible steps. */
  hidden?: boolean;
  /** Added once its turn was over, holding nothing: it follows that turn's stamp, in time order. */
  after?: boolean;
  /** Monotonic across the session: a snapshot is at N, events after it count on from N. */
  n?: number;
  /** A fork's copy of its source's thread, read only: no rewind, and its answers fork from the source [D1079]. */
  inherited?: boolean;
};

/** A file a user message carried, by its attachment id; `pasted`: a long paste, sent in the text whole. */
export type SentFile = { id: string; name: string; mime: string; bytes: number; pasted?: boolean };

export type Item = Base &
  (
    | {
        kind: "message";
        role: "user" | "assistant";
        text: string;
        streaming: boolean;
        /** True only on an ended turn's last assistant message. */
        final?: boolean;
        /** Who sent an input item: the user, the app on their behalf, or another session (`from`), never the user [D2034]. */
        origin?: "user" | "system" | "peer";
        from?: string;
        /** When it was sent, ms since the epoch. */
        sentAt?: number;
        /** The input's command id, which the app's own copy settles by and a rewind names. */
        cid?: string;
        /** Steered into the running turn: it sits inside that turn's work and starts no turn of its own. */
        steer?: boolean;
        /** A user message's files (its images, pastes and attached files), stored in its session's folder. */
        files?: SentFile[] | null;
        /** A user message's whole draft, which Retry and Rewind send again or put back. */
        draft?: Draft | null;
      }
    /**
     * Steps that came one after another in a turn, as one row: counts per kind, and the steps' items by `n`, first
     * and last, which follow it. Its id is the turn id plus the group's index in the turn, so an update replaces it.
     */
    /** `server`: an MCP server's calls, counted apart [D176]. */
    /** `run`: the running turn's latest run, nothing after it yet; shows its live line alongside any ended steps. */
    | { kind: "group"; steps: { kind: StepKind; n: number; server?: string | null }[]; span: [number, number]; run?: boolean; /** Its steps are pictures the agent looked at, and nothing else. */ seen?: boolean }
    /** A turn's one card for its work in the browser, an app or a simulator, where the first such step came; `picture`: its last one, kept with the session. */
    | { kind: "live"; picture: string }
    | {
        kind: "reasoning";
        text: string;
        streaming: boolean;
        /** The newest bold heading or plain-prose first sentence in the text, which Rust extracts; null until one completes. */
        heading?: string | null;
      }
    | {
        kind: "tool";
        /** What the agent ran, as it named it: a shell command, a search, an MCP tool. */
        name: string;
        input: string;
        output: string;
        progress: Progress;
        exitCode: number | null;
        /** Which kind of step it is, the same kinds as groups. */
        step?: StepKind;
        startedAt?: number;
        /** Null while it runs or when not reported. */
        endedAt?: number | null;
        /** The MCP server it comes from, as configured ("atlassian") [D176]. */
        server?: string | null;
        /** What the user allowed it, when it asked [D173]. */
        approval?: PendingApproval;
        /** A skill's own steps as it runs them, as a subagent's `log` [D211]. */
        log?: Item[];
        /** Its `log`'s ended steps counted as a group's, which Rust makes [D227]. */
        logSteps?: Extract<Item, { kind: "group" }>["steps"];
        /** What the agent said it does, when it said; empty otherwise [D214]. */
        description?: string;
        /** A shell command's line, whatever its step says it does [D116]. */
        command?: string | null;
        /** What on screen it uses (`brigadier browser|computer|sim <verb> …`), its verb and what follows it. */
        uses?: { surface: "browser" | "computer" | "sim"; verb: string; rest: string };
        /** The copy kept of the picture it looked at, there when the file was. */
        picture?: string;
      }
    | { kind: "fileChange"; changes: FileChange[]; progress: Progress; approval?: PendingApproval }
    | { kind: "approval"; request: PendingApproval; decision: "approved" | "denied" | "withdrawn" | null; to?: "parent" | "brigadier" | "review"; by?: "parent" | "review" | "relayed"; /** Withdrawn because its agent stopped. */ cut?: true }
    | { kind: "question"; question: string; options: string[]; answer: string | null; cid?: string; request?: PendingQuestion; answers?: (string | null)[]; /** Each answer's files, as a sent message's. */ files?: (SentFile[] | null)[] | null; withdrawn?: boolean; /** Withdrawn because its agent stopped. */ cut?: true; to?: "parent"; /** A worker's routing hold: it waits with no turn running [D2028]. */ held?: true }
    | {
        kind: "childAgent";
        sessionId: string;
        title: string;
        progress: Progress;
        /** When it started and ended (ms); null while it runs. */
        startedAt?: number;
        endedAt?: number | null;
        /** Its own steps, as tool rows without output, for the side panel; absent where its CLI doesn't stream them [D115]. */
        log?: Item[];
        /** Its final answer, once done. */
        answer?: string | null;
      }
    | { kind: "compaction"; summary: string | null; progress?: Progress }
    /**
     * An image the agent makes or made, kept in this session's attachments by `attachment` and `name` once done; a
     * worker's (`from`) shows in its parent's thread too [D289].
     */
    | { kind: "image"; progress: Progress; attachment?: string | null; name?: string | null; prompt?: string | null; error?: string | null; from?: string | null }
    /** An old widget, as its words; none from a computer yet to update. */
    | { kind: "a2ui"; text?: string }
    | Drawing
    | AppCard
    | { kind: "notice"; level: "info" | "warning" | "error"; text: string }
    /** A notice Rust sends as structure, its words written here: `untrusted`, trust taken back holds this turn to Ask [D166]. */
    | { kind: "notice"; reason: "untrusted" }
    /** Computer use's first action in one of the user's own browsers, once a chat: Brigadier's browser is the better place [D2032]. */
    | { kind: "notice"; reason: "other-browser"; /** What would help: `browser`, or `browser-import`. */ feature?: string | null }
    /** First outside simulator/emulator run while Brigadier's Simulators extension isn't installed yet. */
    | { kind: "notice"; reason: "other-sim"; target?: "ios" | "android" }
    /** A reply the agent's safety checks withheld, with its CLI's words [D487]. */
    | { kind: "notice"; reason: "blocked"; text: string }
    /**
     * A failed turn, one row at its end with the CLI's own words [D54]: it didn't finish (`cause: "capacity"` when the
     * model's servers were busy), its model isn't available, or a safety check ended the conversation.
     */
    | { kind: "notice"; reason: "failed"; why: "turn-failed" | "start-failed" | "model-unavailable" | "ended-for-safety" | "context-full"; cause: "capacity" | "connection" | "timeout" | null; text: string | null; resumed?: boolean }
    /** A sign-in error, its line linking to where sign-in lives [D381]: the agent's own, or a library server's (`plugin`, its key) [wave4 D2043]. */
    | { kind: "notice"; reason: "sign-in"; text: string; plugin?: string | null }
    /**
     * A usage limit (or a refused resume) and the switch past it: one row Rust changes in place [D51, D132], in the
     * kit's switch shape (D133). Rust sends `limit`, `switching` from a pick mid-turn or the switch's input till the new
     * model's first output [D241], `switched`, and `over` for a limit no switch took (a Stop, a new message); the click
     * shows `switching` and `failed` as its own pending states until Rust's row moves. `from`/`to` are
     * display names Rust resolved once switched; at the limit, `backend` and `account` say which side it hit.
     */
    | {
        kind: "switch";
        state: "limit" | "next" | "switching" | "switched" | "failed" | "over";
        /** `picked`: the user picked another agent's model, and the next message went to it [D129]. */
        reason: "usage-limit" | "credits" | "unresumable" | "picked";
        from?: string | null;
        to?: string | null;
        model?: string | null;
        handoff: boolean;
        automatic: boolean;
        /** A worker's move to its job's next model, as Rust wrote it [D375]. */
        moved?: string | null;
        /** The servers and connectors an automatic move gained and lost, by name; null when none changed [D225]. */
        connections?: Connections | null;
        error?: string;
        /** The whole note as Rust wrote it, for a switch logged before the shape. */
        text: string;
        backend?: string;
        account?: string;
        /** When the limit resets (ms), if its CLI said; null otherwise [D74]. */
        resets?: number | null;
        /** When Brigadier carried the chat on once it reset (ms) [C34, C54]. */
        carried?: number | null;
        /** `op`: the app's pick it came from, to take its pending line's place [D76]. */
        op?: string;
        /** The side switched to, for its logo in place of `agent`, its name (D231); `login` where it names one (D133). */
        agent?: string | null;
        toBackend?: string | null;
        effort?: string | null;
        login?: string | null;
      }
    /** Where a fork starts, after its inherited rows [D48, D1063]; `where` null for a chat's. */
    | { kind: "forked"; source: string; where: "worktree" | null; summary: boolean; leftOut: string[] }
    /** A `!` command the user ran [D316]: running, then how it ended with its newest output (the rest: `shell output`). */
    | { kind: "shell"; cmd: string; command: string; progress: Progress; output: string; exitCode: number | null; ms?: number; error?: string | null }
    /**
     * A session this one's message started [D204, D206]: Rust's row from the source's log, its intent (`starting`,
     * with the text) then its result in place. The new session's title and status come from its own row; `title`
     * here is for when that row is gone. `replay` allows resuming Send as new. `failed`: Rust's `error`, and what
     * its cleanup couldn't remove (`left`).
     */
    | {
        kind: "started";
        session: string;
        state: "starting" | "started" | "failed";
        replay: boolean;
        text: string | null;
        base?: string | null;
        title?: string | null;
        error?: string | null;
        left?: string[] | null;
      }
    /**
     * A line across the thread where something changed, its words written here (D487): a model the same agent moved to, picked between turns or the CLI's own reroute; the user's Stop
     * (`ms` since the turn started; null when not known), or a worker's Pause in its own thread; a turn the agent's
     * automatic reviewer ended; a failed turn's message sent again in its place (D492); a run that stopped before its
     * turn ended (D92).
     */
    /** Only from a computer on an older version. */
    | { kind: "line"; reason: "limit-reset"; at: number; carried?: number | null }
    /** `op`: the app's pick it came from, to take its pending line's place [D76]; `live` till the new model draws a row [D241]. */
    | { kind: "line"; reason: "model"; why: "changed" | "rerouted"; from: string | null; to: string; op?: string; live?: boolean }
    /** `by` "lead": a session ended it, `from` that session [C76]; else the user's Stop. */
    | { kind: "line"; reason: "stopped"; ms: number | null; /** quit: the app's quit stopped it. */ by?: "lead" | "quit"; from?: string | null }
    | { kind: "line"; reason: "paused"; ms: number | null }
    | { kind: "line"; reason: "interrupted"; resumed?: boolean }
    | { kind: "line"; reason: "review-ended" }
    | { kind: "line"; reason: "retried" }
    /** The rebirth loop guard stopped the turn: two fresh conversations in a row did nothing new; Continue goes on [D144]. */
    | { kind: "line"; reason: "stalled" }
    /**
     * Workers in the parent's thread, from Rust's notes and results [D3009, D3010]: started (in one turn, merged), ended, Stop
     * left running. A start's `done` are those whose run is over; a result's `how` is its worker's (`context`, `refused`, …).
     * A start's `names`: its workers' titles, for the moment before their rows arrive.
     * `runs`: when each run that is over began and ended (ms), fixed once written; none when its start isn't known.
     */
    | { kind: "team"; word: "started" | "finished" | "failed" | "stopped"; workers: string[]; merge?: Merge | null; how?: string; done?: string[]; names?: Record<string, string | null>; runs?: Record<string, { from: number; to: number }> }
    | { kind: "team_step"; type: "stopped"; byUser: boolean; rewound?: boolean; workers: string[] }
    | { kind: "team_step"; type: "paused" | "resumed"; workers: string[] }
    | { kind: "team_step"; type: "messaged"; byUser: boolean; workers: string[]; text?: string }
    | { kind: "team_still"; workers: string[] }
    | BoardRow
    /** A setup or suggestion card, one row Rust changes in place. */
    | { kind: "offer"; offer: Offer }
    /** What a board's designer or builder said as it finished, under its cursor's colour; `frame` is the one it drew. */
    | { kind: "board_line"; name: string; color: string; frame: string; text: string }
    /** A message this session's agent sent another, from Rust's notes [D2034, D3014]; `waited` once a `--wait` ended. */
    | {
        kind: "peer";
        mid: string;
        to: string;
        text: string;
        wait: boolean;
        state: "sending" | "sent" | "uncertain" | "dropped" | "stopped" | "refused";
        why: string | null;
        waited?: "replied" | "timeout";
      }
    /** Overnight in the thread: the night's start, and the report it ends with. */
    | { kind: "overnight"; moment: "started"; at: number }
    | {
        kind: "overnight";
        moment: "report";
        at: number;
        ms: number;
        /** The user's I'm back ended it; false where the night ended by itself. Absent on an older report: theirs. */
        back?: boolean;
        /** Does it work, in the words of the agent that used it. */
        summary: string;
        /** Where the work can be tried. */
        url?: string | null;
        /** What that agent saw, kept with the session's attachments; none on an older report. */
        pictures?: { attachment: string; name: string; width: number; height: number; caption: string }[];
        done: { title: string; proof: string }[];
        /** What isn't done: a part given up, one that was broken or couldn't be tried, or a check that fails. No `how` on an older report. */
        left: { title: string; why: string; how?: "left" | "broken" | "couldnt" | "check" }[];
        decided: { title: string; why: string; /** What it could be instead. */ other?: string | null }[];
      }
    /**
     * An agent's browser tab handed to the user (a sign-in, a captcha, its ask, a takeover): waiting, then settled in
     * place as it's handed back, closed, or ended with the window. `note`: the user's words as they handed it back.
     */
    | { kind: "browser_handoff"; tab: string; site: string; reason: string; status: "waiting" | "handed_back" | "closed" | "ended"; note: string | null }
    /** An event the UI can't draw yet, kept as it came. */
    | { kind: "unknown"; raw: unknown }
  );

/** Whether a finished worker merged its branch back into its parent's, by Rust's result [D97]. */
export type Merge = { into: string; ok: boolean };

/**
 * A thread push put into the rows held, for both apps' stores: `before` and `after` are the held pages' ends (null
 * for none), `at` each held row's place, kept up to date. A row older than the pages held, or newer than an island's,
 * comes with its page, and an older turn with it; under an island a new turn does too, unless its last block goes on in it, so the turns stay in order.
 * Null when a row's new words alone (`textFrom`) don't go on from the text held: the caller asks for a fresh thread.
 */
export function applyThreadFrame(session: Session, frame: Record<string, any>, before: number | null, after: number | null, at = new Map(session.items.map((item, i) => [item.id, i]))): Session | null {
  const items = frame.items.length ? session.items.slice() : session.items;
  for (const { textFrom, ...item } of frame.items as (Item & { textFrom?: number })[]) {
    const i = at.get(item.id);
    if (i === undefined && before !== null && item.n !== undefined && item.n < before) continue;
    if (i === undefined && after !== null && item.n !== undefined && item.n >= after) continue;
    const held = textFrom === undefined ? "" : (items[i ?? -1] as { text?: string | null } | undefined)?.text;
    if (textFrom !== undefined && held?.length !== textFrom) return null;
    if (held && "text" in item) item.text = held + item.text;
    if (i === undefined) at.set(item.id, items.push(item) - 1);
    else items[i] = item;
  }
  let turns = session.turns;
  for (const turn of frame.turns as Turn[]) {
    const i = turns.findIndex((each) => each.id === turn.id);
    if (i < 0 && ((after !== null && !(turn.block && turn.block === (turns.at(-1)?.block ?? turns.at(-1)?.id))) || (before !== null && turn.startedAt < (turns[0]?.startedAt ?? 0)))) continue;
    turns = i < 0 ? [...turns, turn] : turns.map((each, j) => (j === i ? turn : each));
  }
  let subagents = session.subagents;
  if (subagents && (frame.items as Item[]).some((item) => item.kind === "childAgent")) {
    subagents = subagents.slice();
    for (const item of frame.items as Item[]) {
      if (item.kind !== "childAgent") continue;
      const i = subagents.findLastIndex((each) => each.id === item.id);
      if (i < 0) subagents.push(item);
      else subagents[i] = item;
    }
  }
  const work = after === null ? (frame.work as Work[]) : (frame.work as Work[]).filter((each) => turns.some((turn) => turn.id === each.turnId));
  return {
    ...session,
    items,
    subagents,
    turns,
    // A block carried on comes again by its turn id: its new work replaces its old.
    work: work.length ? [...(session.work ?? []).filter((each) => !work.some((w) => w.turnId === each.turnId)), ...work] : session.work,
    setup: "setup" in frame ? frame.setup : session.setup,
    approvals: frame.approvals ?? session.approvals,
    questions: frame.questions ?? session.questions,
    rewind: frame.rewind ?? session.rewind,
  };
}

/**
 * A page or an island put with the rows held (`before`, `after`: their ends): where they touch, one run of rows by
 * `n`, the page's copies winning (it was read after them); where they don't (`touch` false), the island alone, and
 * the rows newer than it come as the view gets there.
 */
export function mergePage(session: Session, frame: Record<string, any>, before: number | null, after: number | null): { session: Session; touch: boolean } {
  const got = frame.items as Item[];
  const [first, end] = [session.items[0]?.n ?? Infinity, after ?? Infinity];
  const [from, to] = [got[0]?.n ?? Infinity, (frame.after as number | null) ?? Infinity];
  const touch = from <= end && to >= first;
  const above = from < first;
  const byId = new Map(touch ? session.items.map((item) => [item.id, item]) : []);
  for (const item of got) byId.set(item.id, item);
  const items = touch && got.length === 0 ? session.items : [...byId.values()].sort((a, b) => (a.n ?? 0) - (b.n ?? 0));
  if (!touch || above) before = frame.before;
  if (!touch) after = frame.after;
  else if (frame.after === null || after === null) after = null;
  else after = Math.max(after, frame.after);
  const join = <T>(have: readonly T[], come: readonly T[], key: (each: T) => string): T[] => {
    if (!touch) return [...come];
    const fresh = new Map(come.map((each) => [key(each), each]));
    const kept = new Set(have.map(key));
    const extra = come.filter((each) => !kept.has(key(each)));
    const now = have.map((each) => fresh.get(key(each)) ?? each);
    return above ? [...extra, ...now] : [...now, ...extra];
  };
  const turns = join(session.turns, frame.turns as Turn[], (turn) => turn.id);
  return { session: { ...session, before, after, items, turns, work: join(session.work ?? [], frame.work as Work[], (each) => each.turnId) }, touch };
}

type Report = Extract<Item, { kind: "overnight"; moment: "report" }>;

/** What the morning's own buttons say. */
export const MORNING_WORDS = { tryIt: "Try it", review: "Review changes", instead: "Instead:", change: "Change to this", keep: "Keep as it is" } as const;

const LEFT = { left: "isn’t done", broken: "doesn’t work yet", couldnt: "couldn’t be tried" };
const leftLine = ({ title, why, how = "left" }: Report["left"][number]): string => (how === "check" ? `${title}.` : `“${title}” ${LEFT[how]}: ${why}`);
/** What is left, as a reply says it: one thing in a sentence, more in a list; nothing when nothing is. */
export const leftWords = ({ left }: Report): string =>
  left.length > 1 ? `${left.length} things are left:\n\n${left.map((each) => `- ${leftLine(each)}`).join("\n")}` : left.map((each) => `One thing is left. ${leftLine(each)}`).join("");

/** The one line its parts done and the choices made open from: "3 of 4 done · 2 choices made for you". */
export const morningTally = ({ done, left, decided }: Report): string =>
  [
    done.length > 0 && `${done.length} of ${done.length + left.filter((each) => each.how !== "check").length} done`,
    decided.length > 0 && `${decided.length} ${decided.length === 1 ? "choice" : "choices"} made for you`,
  ]
    .filter(Boolean)
    .join(" · ");

/** What changing a decision puts in the composer: readable on its own. */
export const changeWords = (each: Report["decided"][number]): string => `Change last night's decision\nWas: ${each.title}\nNow: ${each.other}`;
