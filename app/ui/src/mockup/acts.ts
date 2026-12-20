// What the board's controls ask of Rust: `mockup <session> <verb> <json of the rest>`. Rust folds it and answers with
// the board as saved, shown at once; the push brings the same board again.
import type { BoardAsk } from "../../../shared/mockup";
import { showToast } from "../components/toast";
import { daemonRun } from "../session/composer";
import { setBoard } from "./board";

export function act(session: string, ask: BoardAsk): void {
  const { verb, ...rest } = ask;
  void daemonRun(["mockup", session, verb, JSON.stringify(rest)]).then((said) => {
    if (said?.ok) return setBoard(session, (said as { board?: never }).board);
    showToast(typeof said?.error === "string" ? said.error : "The board didn't take that. Try again.", { tone: "error" });
  });
}
