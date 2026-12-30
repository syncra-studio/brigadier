import type { Turn } from "../thread";

/**
 * The session's turn as its thread shows it, so Send changes in the same frame as the thread's Thinking: `turn` is the
 * thread's newest when the thread holds it, else Rust's row decides. A message on its way runs already. Answered, its
 * block still open on its subagents or workers, it runs on: Stop stays, but no turn runs (`turning`), so a message goes
 * at once as its next turn [D118, D151, D521].
 */
export function turnState(turn: Turn | undefined, row: { running?: boolean; holding?: boolean; workersBusy?: boolean; resumable?: boolean; state?: string; reset?: { due?: number | null; held?: string } | null } | undefined, sending: boolean) {
  // Held only by paused workers, Rust's row holds nothing: Send, the block still open [D553]; a row a beat behind still runs.
  const holds = row === undefined || row.holding === true || row.running === true;
  // A question closed its block before it, so the thread's newest turn reads done while the CLI still waits on an answer.
  const asking = row?.running === true && row?.state === "waiting_answer";
  const running = turn ? turn.status === "running" || (turn.held === true && holds) || (turn.status === "done" && asking) : row?.running === true || row?.holding === true;
  // Only after a stopped turn; stopped in the thread before Rust's row says so (it still runs there), Resume at once.
  // Stopped while waiting on a question, the pre-question block stays done while Rust's row reads resumable.
  const resumable = !sending && (turn ? (turn.status === "cancelled" && (row?.resumable === true || row?.running === true)) || (turn.status === "done" && row?.resumable === true) : row?.resumable === true);
  // Waiting to carry on at its usage limit's reset, or for its usage to give one: Stop ends the wait [D182].
  const waits = !running && !sending && (row?.reset?.due != null || row?.reset?.held === "unknown");
  // A turn of the agent's runs now, not only a block held open: held, Rust takes a message at once as the block's next
  // turn [D521], so Enter sends rather than queues.
  const turning = turn ? turn.status === "running" || (turn.status === "done" && asking) : row?.running === true;
  // Stopped in the view while Rust's Stop is on its way: Resume waits for it [D693].
  // Its agent is free while what it waits on works: not for the user, nor for paused workers alone.
  const on = turn?.waits;
  const free = !sending && !turning && (running || (!on?.you && Boolean(on?.subagents || on?.jobs || (on?.workers && row?.workersBusy))));
  return { running, turning, free, busy: running || sending, waits, resumable, stopping: turn?.stopping === true };
}

/**
 * The live line a running turn may draw, by Rust's state, so the thread never says Thinking while the agent isn't: none
 * while it waits on an answer (the CLI's spinner stops there too) or its stall, retry or safety hold has its own line;
 * "Still starting" while its CLI has given nothing yet past its clock [D148, D170]. Unknown or any other state: Thinking,
 * as before, so a row a beat behind never holds it back.
 */
export function liveLine(state: string | undefined, optimizing?: boolean): "thinking" | "starting" | "refreshing" | null {
  if (optimizing) return "refreshing";
  if (state === "no_turn_started") return "starting";
  return state !== undefined && QUIET.has(state) ? null : "thinking";
}
const QUIET = new Set(["waiting_answer", "sign_in", "stalled", "retrying", "checking", "unresponsive"]);

/** What the thread says in the live line's place for a quiet state with no row of its own; only a `live` one moves. */
export const STATUS_LINES: Readonly<Record<string, { words: string; live: boolean } | undefined>> = {
  stalled: { words: "Stalled · no output from the agent for a while", live: false },
  checking: { words: "Running extra safety checks · this can take a little longer", live: true },
  unresponsive: { words: "Not responding", live: false },
};

export const STARTING_CONVERSATION = "Starting the conversation";

/** Its words in Thinking's place, as the session's hover card says them [D148]. */
export const STILL_STARTING = "Still starting";
/** Shown only when a hand-off actually waits > 500 ms (never flickers on instant pre-indexed renewals). */
export const REFRESHING_MEMORY = "Refreshing memory…";

/**
 * A playful word in Thinking's place while the agent works, as Claude Code's spinner verbs: one per turn so it holds
 * still, the same on the desktop and the phone (a sent message's cid is its turn's id); with no turn, the first word.
 * A thought's own heading still wins: it says what the agent does [D177, D183].
 */
export function workingWord(seed: string | undefined): string {
  let hash = 0;
  for (const char of seed ?? "") hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  return WORKING_WORDS[hash % WORKING_WORDS.length]!;
}
const WORKING_WORDS = [
  "Mustering", "Marshalling", "Rallying the troops", "Drilling", "Reconnoitring", "Flanking", "Bivouacking",
  "Polishing boots", "Forming ranks", "Scouting ahead", "Plotting the route", "Reading the map", "Checking the compass",
  "Briefing the brigade", "Sounding the bugle", "Raising the colours", "Pitching tents", "Quick-marching", "Advancing",
  "Fortifying", "Signalling", "Decoding dispatches", "Sending runners", "Surveying the terrain", "Inspecting the ranks",
  "Shining buttons", "Polishing medals", "Waxing the moustache", "Consulting the manual", "Calling the roll",
  "Taking the high ground", "Charting a course", "Rousing the regiment", "Requisitioning", "Manoeuvring", "Strategising",
  "Saluting", "Tidying the barracks", "Spit-shining", "Putting the kettle on",
  "Pondering", "Tinkering", "Noodling", "Puzzling", "Whittling", "Simmering", "Percolating", "Concocting", "Doodling", "Mulling",
];
