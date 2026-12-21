import { useContext } from "react";

import { STILL_STARTING } from "../../../shared/session/turn";
import { finished, reviewer } from "../../../shared/workers";
import { workHeaderWords } from "../../../shared/words";
import { ThinkingLine } from "../components/thread/message";
import { useRow } from "../daemon";
import { Glyphs, type Worker, WorkersPanel } from "../workers/chip";
import { Opens, useWorkers } from "../workers/live";
import { asSubagent, useAgents } from "../workers/subagents";
import type { Session, Turn } from "./item";
import { type Line, threadActivity } from "./lines";
import type { Row } from "./blocks";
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
function Waiting({ on, one }: { on: readonly Worker[]; one: string }) {
  const { open } = useContext(WorkersPanel);
  return (
    <button type="button" onClick={() => open(on[0]!.id)} className="group flex w-fit max-w-full cursor-pointer items-center gap-2 rounded-control text-start text-sm leading-5.25 text-faint-foreground transition-colors hover:text-foreground focus-visible:focus-ring">
      <Glyphs workers={on} />
      <span className="min-w-0 truncate">{`Waiting on ${on.length} ${one}${on.length === 1 ? "" : "s"}`}</span>
    </button>
  );
}

/**
 * The thread's one line on what goes on now, under all its rows: the lead's work and its clock, or, while the lead
 * is idle, the workers or subagents it waits on. None where a row or the session's own status line says it.
 */
export function BottomLine({ id, tail, last, after }: { id: string; tail: Row | undefined; last: Turn | undefined; after: Session["after"] }) {
  const row = useRow(id);
  const workers = useWorkers(id).filter((worker) => !finished(worker) && !reviewer(worker));
  const agents = useAgents(id).filter(({ progress }) => progress === "running" || progress === "pending").map(asSubagent);
  if (after != null) return null;
  const waits = workers.length + agents.length > 0;
  let line;
  if (last && !last.quiet && (last.status === "running" || (last.held && !waits))) {
    // A switch or a reconnect under way says so in its own row; no step does, so the clock never leaves.
    const own = tail?.type === "item" && (tail.item.kind === "switch" || tail.item.kind === "notice") ? (tail as Line) : undefined;
    const now = threadActivity(own, last, after, row);
    if (now === "starting") line = <p className="w-fit max-w-full truncate text-sm leading-5.25 text-quiet-foreground">{STILL_STARTING}</p>;
    else if (now) line = <Working turn={last} />;
    else if (row?.state === "waiting_answer" || row?.state === "sign_in") line = <Working turn={last} still />;
  } else if (waits)
    line = (
      <Opens owner={id} tab={workers.length > 0 ? "workers" : "subagents"}>
        <Waiting on={workers.length > 0 ? workers : agents} one={workers.length > 0 ? "worker" : "subagent"} />
      </Opens>
    );
  return line ? <div className="pt-3">{line}</div> : null;
}
