import { useMemo, useRef, useState, useSyncExternalStore } from "react";

import { threadSource, useThreadId } from "../daemon";
import type { Item, Turn } from "../thread/item";
import type { Worker } from "./chip";
import { subagentOf } from "../../../shared/workers";
import { Opens } from "./live";
import { BatchRow } from "./sentence";
import { subagentParts } from "../../../shared/team-words";
import { WorkerDetails, WorkerHeader, WorkerThread } from "./view";

/*
 * The agent CLI's own subagents [D78, D115]: in the thread one row per batch, "‹A› and ‹B› started working", then
 * "finished" [D103]; their steps live in the Agents tab, which each one's row in the opened batch opens; the
 * card counts them. They draw with the workers' parts, as workers that can't be paused or ended from here.
 */

type Agent = Extract<Item, { kind: "childAgent" }>;

/** A subagent's row as a worker: its row's id (its glyph never changes as its own id comes in), its task as its name. */
export const asSubagent: (item: Agent) => Worker = subagentOf;

const NONE: readonly Item[] = [];

const NO_AGENTS: Agent[] = [];

/**
 * The open thread's shown subagent rows (not a moved one's old row), when it's `owner`'s.
 * shortcut: only the rows the view holds (the newest 2000 and any paged in); have Rust send the session's list if older ones must count.
 */
export function useAgents(owner: string): Agent[] {
  const last = useRef<Agent[]>(NO_AGENTS);
  return useSyncExternalStore(threadSource.subscribe, () => {
    const session = threadSource.get();
    const items = session?.id === owner ? session.items : NONE;
    const next = items.filter((item): item is Agent => item.kind === "childAgent" && !item.hidden);
    if (next.length === 0) return (last.current = NO_AGENTS);
    if (next.length === last.current.length && next.every((item, at) => item === last.current[at])) return last.current;
    return (last.current = next);
  });
}

/** A batch's row in the thread: "Find the parser and Count lines started working", each opening in the Agents tab [D81, D103]. */
export function SubagentRow({ items }: { items: readonly Agent[] }) {
  const owner = useThreadId() ?? "";
  const workers = items.map(asSubagent);
  return (
    <Opens owner={owner} tab="subagents">
      <BatchRow keep={items[0]!.id} workers={workers} {...subagentParts(workers)} />
    </Opens>
  );
}

const NO_TURNS: readonly Turn[] = [];

/** One subagent in the Agents tab: its header, its steps as they come, and its answer once it's in. */
export function SubagentView({ item, backend }: { item: Agent; backend?: string }) {
  const worker = useMemo(() => ({ ...asSubagent(item), backend }), [item, backend]);
  const [details, setDetails] = useState(false);
  const items = useMemo<Item[]>(
    () => [...(item.log ?? []), ...(item.answer ? [{ id: `${item.id}:answer`, turnId: item.turnId, kind: "message" as const, role: "assistant" as const, text: item.answer, streaming: false }] : [])],
    [item],
  );
  return (
    <section aria-label={`Subagent: ${worker.name}`} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <WorkerHeader
        worker={worker}
        subagent
        details={details}
        onBack={details ? () => setDetails(false) : undefined}
        onToggleDetails={() => setDetails(!details)}
      />
      {details ? <WorkerDetails worker={worker} /> : <WorkerThread worker={worker} items={items} turns={NO_TURNS} />}
    </section>
  );
}
