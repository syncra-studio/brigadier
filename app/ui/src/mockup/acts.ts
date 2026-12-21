// What the board's controls ask of Rust: `mockup <session> <verb> <json of the rest>`. Rust folds it and answers with
// the board as saved, shown at once; the push brings the same board again.
import { features } from "../../../shared/board";
import type { Board, BoardAsk } from "../../../shared/mockup";
import { failure } from "../../../shared/session/run";
import { originOf } from "../browser/pages";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { setBoard, setView, wholeBoard } from "./board";

// Each session's newest ask: an older one's answer, come late, never undoes a newer board.
const asked = new Map<string, number>();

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

/** Starts a frame's page again where its server is gone: "" once it answers, else why it can't be had. */
export async function wakePage(session: string, frame: string): Promise<string> {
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
}
