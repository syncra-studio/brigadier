// What the board's controls ask of Rust: `mockup <session> <verb> <json of the rest>`. Rust folds it and answers with
// the board as saved, shown at once; the push brings the same board again.
import type { Board, BoardAsk } from "../../../shared/mockup";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { boardOf, setBoard } from "./board";

/** `now`: the change shown before Rust answers, put back if it refuses. */
export function act(session: string, ask: BoardAsk, now?: (board: Board) => Board): void {
  const { verb, ...rest } = ask;
  const was = boardOf(session);
  const shown = now && was ? now(was) : null;
  if (shown) setBoard(session, shown);
  void daemonRun(["mockup", session, verb, JSON.stringify(rest)]).then((said) => {
    if (said?.ok) return setBoard(session, (said as { board?: never }).board);
    if (shown && boardOf(session) === shown) setBoard(session, was);
    showToast(typeof said?.error === "string" ? said.error : "The board didn't take that. Try again.", { tone: "error" });
  });
}
