import { useContext } from "react";

import { bottomLine, type Row, waitingOn } from "../../../shared/blocks";
import { STILL_STARTING } from "../../../shared/session/turn";
import { finished, reviewer } from "../../../shared/workers";
import { workHeaderWords } from "../../../shared/words";
import { ThinkingLine } from "../components/thread/message";
import { useRow } from "../daemon";
import { Glyphs, type Worker, WorkersPanel } from "../workers/chip";
import { Opens, useWorkers } from "../workers/live";
import { asSubagent, useAgents } from "../workers/subagents";
import type { Session, Turn } from "./item";
import { useSecond } from "./words";

/** "Working for 12s", from the turn's start and never reset; `still`, its motion off while it waits on the user. */
export function Working({ turn, still = false }: { turn: Turn; still?: boolean }) {
  const words = workHeaderWords(turn, undefined, useSecond(true), 0, 0, Infinity);
  if (still) return <p role="status" className="w-fit max-w-full truncate text-sm leading-5.25 text-faint-foreground tabular-nums">{words}</p>;
  const [first, ...rest] = words.split(" ");
  return (
    <div role="status" data-slot="bottom-working" className="flex w-fit max-w-full items-center gap-1">
      <ThinkingLine heading={first} turn={turn.id} />
      {rest.length > 0 && <span className="min-w-0 truncate text-sm leading-5.25 shimmer tabular-nums">{rest.join(" ")}</span>}
    </div>
  );
}

/** "Waiting on 2 workers": the first of them opens. */
function Waiting({ on, one }: { on: readonly Worker[]; one: "worker" | "subagent" }) {
  const { open } = useContext(WorkersPanel);
  return (
    <button type="button" onClick={() => open(on[0]!.id)} className="group flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-control text-start text-sm leading-5.25 text-faint-foreground transition-colors hover:text-foreground focus-visible:focus-ring">
      <Glyphs workers={on} />
      <span className="min-w-0 truncate">{waitingOn(on.length, one)}</span>
    </button>
  );
}

/** The thread's one line on what goes on now, under all its rows, as `bottomLine` says. */
export function BottomLine({ id, tail, last, after }: { id: string; tail: Row | undefined; last: Turn | undefined; after: Session["after"] }) {
  const row = useRow(id);
  const workers = useWorkers(id).filter((worker) => !finished(worker) && !reviewer(worker));
  const agents = useAgents(id).filter(({ progress }) => progress === "running" || progress === "pending").map(asSubagent);
  const now = bottomLine(tail, last, after, row, workers.length + agents.length > 0);
  if (!now) return null;
  return (
    <div className="pt-3">
      {now === "starting" ? (
        <p className="w-fit max-w-full truncate text-sm leading-5.25 text-quiet-foreground">{STILL_STARTING}</p>
      ) : now === "waits" ? (
        <Opens owner={id} tab={workers.length > 0 ? "workers" : "subagents"}>
          <Waiting on={workers.length > 0 ? workers : agents} one={workers.length > 0 ? "worker" : "subagent"} />
        </Opens>
      ) : (
        <Working turn={last!} still={now === "still"} />
      )}
    </div>
  );
}
