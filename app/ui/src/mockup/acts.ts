// What the board's controls ask of Rust: `mockup <session> <verb> <json of the rest>`. Rust folds it and answers with
// the board as saved, shown at once; the push brings the same board again.
import { featureId, features } from "../../../shared/board";
import type { Board, BoardAsk, BoardFrame } from "../../../shared/mockup";
import { viewImage } from "../components/image-viewer";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { openTab } from "../shell/tab-store";
import { setBoard, wholeBoard } from "./board";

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

/** Its tab is in front: its dot goes at once, and stays gone once Rust has it. */
export function seeBoard(session: string, feature: number): void {
  const root = wholeBoard(session);
  if (root) setBoard(session, mapFeatures(root, (each) => (featureId(each) === feature ? { ...each, unseen: false } : each)));
  void daemonRun(["mockup", session, "seen", JSON.stringify({ feature })]);
}

/** Whether a design's page answers: one from before packed pages gets one. */
export const answers = (session: string, frame: BoardFrame): Promise<boolean> => daemonRun(["mockup", session, "wake", JSON.stringify({ frame: frame.id })]).then((said) => !!said?.ok);

/** Opens the built app in a Browser tab, its server started again where it stopped since, maybe at another address; one with no address, as its picture. */
export async function seeInApp(session: string, frame: BoardFrame): Promise<void> {
  if (!/^https?:\/\//i.test(frame.url)) return frame.shot ? viewImage([{ name: frame.name, url: frame.shot }], 0) : void showToast("Your app isn’t running at a web address yet.");
  if (!(await act(session, { verb: "wake", frame: frame.id, start: true }))) return;
  const now = features(wholeBoard(session)).flatMap((each) => each.frames).find((each) => each.id === frame.id);
  openTab(session, "browser", (now ?? frame).url);
}
