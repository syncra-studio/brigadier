// What the board's controls ask of Rust: `mockup <session> <verb> <json of the rest>`. Rust folds it and answers with
// the board as saved, shown at once; the push brings the same board again.
import { featureId, features } from "../../../shared/board";
import type { Board, BoardAsk, BoardFrame } from "../../../shared/mockup";
import { failure } from "../../../shared/session/run";
import { originOf } from "../browser/pages";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { openTab } from "../shell/tab-store";
import { setBoard, setView, viewOf, wholeBoard } from "./board";

// Each session's newest ask: an older one's answer, come late, never undoes a newer board.
const asked = new Map<string, number>();

/** Maps `fn` across the root board and any sibling features in `more`. */
function mapFeatures(board: Board, fn: (each: Board) => Board): Board {
  const next = fn(board);
  return next.more ? { ...next, more: next.more.map((each) => mapFeatures(each, fn)) } : next;
}

/** `now`: the change shown before Rust answers, put back if it refuses. */
export function act(session: string, ask: BoardAsk, now?: (board: Board) => Board): Promise<boolean> {
  const { verb, ...rest } = ask;
  const n = (asked.get(session) ?? 0) + 1;
  asked.set(session, n);
  const was = wholeBoard(session);
  if (now && was) setBoard(session, now(was));
  const shown = wholeBoard(session);
  return daemonRun(["mockup", session, verb, JSON.stringify(rest)]).then((said) => {
    if (said?.ok) {
      if (asked.get(session) === n) setBoard(session, (said as { board?: never }).board);
      return true;
    }
    if (shown !== was && wholeBoard(session) === shown) setBoard(session, was);
    showToast(typeof said?.error === "string" ? said.error : "The board didn't take that. Try again.", { tone: "error" });
    return false;
  });
}

/** Starts building a direction: shows it picked and the card building at once, settled by Rust. */
export function buildFrame(session: string, frame: string): Promise<boolean> {
  return act(session, { verb: "build", frame }, (root) =>
    mapFeatures(root, (each) => (each.frames.some((f) => f.id === frame) ? { ...each, phase: "building", picked: frame, frames: each.frames.filter((f) => f.kind !== "built") } : each)),
  );
}

/** Stops a build: puts all back and clears the pick at once, leaving nothing marked. A change after it was built stops
 *  alone: the build stays. */
export function stopBuilding(session: string, frame: string): Promise<boolean> {
  return act(session, { verb: "stop", frame }, (root) =>
    mapFeatures(root, (each) => {
      const its = each.frames.find((f) => f.id === frame);
      if (!its) return each;
      if (its.kind === "built" && its.state === "ready") return { ...each, agents: each.agents.map((a) => (a.frame === frame && a.state === "working" ? { ...a, state: "stopped" } : a)) };
      return {
        ...each,
        phase: "designed",
        picked: null,
        frames: each.frames.filter((f) => !(f.kind === "built" && f.state === "drawing")),
        agents: each.agents.map((a) => (a.role === "builder" && a.state === "working" ? { ...a, state: "stopped" } : a)),
      };
    }),
  );
}

/** Steps a frame to version `to` (1-indexed): updates the shown version number at once. */
export function stepVersion(session: string, frame: string, to: number): Promise<boolean> {
  return act(session, { verb: "version", frame, to }, (root) =>
    mapFeatures(root, (each) =>
      each.frames.some((f) => f.id === frame) ? { ...each, frames: each.frames.map((f) => (f.id === frame ? { ...f, version: to } : f)) } : each,
    ),
  );
}

/** Its tab is in front: its dot goes at once, and stays gone once Rust has it. */
export function seeBoard(session: string, feature: number): void {
  const root = wholeBoard(session);
  if (root) setBoard(session, mapFeatures(root, (each) => (featureId(each) === feature ? { ...each, unseen: false } : each)));
  void daemonRun(["mockup", session, "seen", JSON.stringify({ feature })]);
}

/** Asks for two more ideas beside the current drawing(s) in `feature`. */
export async function moreIdeas(session: string, feature: number): Promise<boolean> {
  setView(session, (view) => ({ ideasPending: { ...view.ideasPending, [feature]: true } }));
  try {
    return await act(session, { verb: "ideas", feature });
  } finally {
    setView(session, (view) => ({ ideasPending: { ...view.ideasPending, [feature]: false } }));
  }
}

/** Opens the built app in a Browser tab for "See it in your app", waking its server first if stopped. */
export async function seeInApp(session: string, board: Board | null, frame: BoardFrame): Promise<void> {
  const built = frame.kind === "built" ? frame : board?.frames.findLast((f) => f.kind === "built");
  const target = [built, frame].find((f): f is BoardFrame => !!f?.url && /^https?:\/\//i.test(f.url));
  if (!target) {
    showToast("Your app isn’t running at a web address yet.");
    return;
  }
  let url = target.url;
  if (viewOf(session).gone[target.id]) {
    const why = await wakePage(session, target.id);
    if (why) {
      showToast(why, { tone: "error" });
      return;
    }
    const fresh = features(wholeBoard(session))
      .flatMap((each) => each.frames)
      .find((each) => each.id === target.id);
    if (fresh?.url && /^https?:\/\//i.test(fresh.url)) url = fresh.url;
  }
  openTab(session, "browser", url);
}

// Concurrent wakes of the same frame share one in-flight RPC.
const waking = new Map<string, Promise<string>>();

/** Starts a frame's page again where its server is gone: "" once it answers, else why it can't be had. */
export function wakePage(session: string, frame: string): Promise<string> {
  const key = `${session}:${frame}`;
  const active = waking.get(key);
  if (active) return active;
  const run = (async () => {
    const said = await daemonRun(["mockup", session, "wake", JSON.stringify({ frame })]);
    if (!said?.ok) return failure(said);
    // Before the frame goes live: its page may be at a new address.
    setBoard(session, (said as { board?: never }).board);
    // Every frame on that server is back with it.
    const frames = features(wholeBoard(session)).flatMap((each) => each.frames);
    const at = originOf(frames.find((each) => each.id === frame)?.url ?? "");
    const back = frames.filter((each) => each.id === frame || (at && originOf(each.url) === at)).map((each) => [each.id, false]);
    setView(session, (view) => ({ gone: { ...view.gone, ...Object.fromEntries(back) } }));
    return "";
  })().finally(() => {
    if (waking.get(key) === run) waking.delete(key);
  });
  waking.set(key, run);
  return run;
}

export { featureId };
