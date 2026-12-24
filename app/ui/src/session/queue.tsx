import { type ComponentProps, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { QueueCard } from "../components/composer/queue";
import { type Row, useRowsOf, view } from "../daemon";
import { chipsWritten } from "../panel/chips";
import type { Source } from "../thread/thread";
import { forgetQueued, stuckWords, useStuck } from "../../../shared/session/composer";
import type { Runner } from "../../../shared/session/run";
import { type ComposerRow, goneReply, heldKey, heldOf, inOrder, liveOps, moveArgs, movedOps, type Op, pushes, type QueuedMessage, queueFailure, queueShown, steerOp } from "./queued";
import { addArgs, again, discard } from "./sent";
import { newId } from "./store";
import { useGoingOf } from "./uncertain";

/** The queue, its rows naming other sessions: keeps one QueueCard mounted and subscribes only to the named rows. */
export function NamedQueue({ items, ids, itemsWith, ...card }: Omit<ComponentProps<typeof QueueCard>, "items"> & { items: readonly QueuedMessage[]; ids: readonly string[]; itemsWith: (rows: readonly Row[]) => QueuedMessage[] }) {
  const named = useRowsOf(ids).filter((each): each is Row => each !== undefined);
  return <QueueCard items={ids.length ? itemsWith(named) : items} {...card} />;
}

/** Session `id`'s queue and what's asked of it, for a composer over its thread: `card` is what its `NamedQueue` draws. */
export function useQueue({ id, row, source, run, offline, running, stopping, given = () => null }: { id: string; row: ComposerRow | undefined; source: Source; run: Runner; offline: boolean; running: boolean; stopping: boolean; /** An error to open with. */ given?: () => string | null }) {
  const [ops, setOps] = useState<Op[]>([]);
  const [error, setError] = useState<string | null>(given);
  const canSteer = row?.steer === true;
  const onItsWay = useGoingOf(id).filter((each) => each.kind === "queue" && !each.removing); // Queue adds Rust may not hold, or holds unsettled (uncertain.ts).
  // Subscribe only to whether any queued/pending id has landed in the thread, so streaming tokens never re-render the composer.
  const want = [...ops.map((op) => op.qid), ...(row?.queue?.items.map((each) => each.id) ?? []), ...onItsWay.map((each) => each.cid)];
  const deliveredKey = useSyncExternalStore(source.subscribe, () => heldKey(source.get(), want));
  const delivered = useMemo(() => heldOf(deliveredKey), [deliveredKey]);
  const live = liveOps(ops, row, ops.length ? source.get() : null);
  useEffect(() => {
    if (live.length === ops.length) return;
    ops.filter((op) => !live.includes(op)).forEach((op) => op.done?.());
    setOps(live);
  }, [live, ops]);
  const lost = (qid: string) => onItsWay.find((each) => each.cid === qid);
  const queueWith = (rows: readonly Row[]) => queueShown(row, rows, delivered, live, onItsWay);
  const { items, paused } = queueWith(view.rows ?? []);
  const text = (qid: string) => row?.queue?.items.find((each) => each.id === qid)?.text ?? live.find((op) => op.qid === qid)?.text ?? "";

  /** `behind`: the add it goes only after, though it keeps its place in its own line; nothing goes if that didn't. */
  const act = (op: Omit<Op, "key">, args: string[], fail?: (reply: Record<string, any>) => void, then?: (reply: Record<string, any>) => void, behind?: Promise<Record<string, any>>): Promise<Record<string, any>> => {
    const key = newId();
    setOps((now) => [...now, { ...op, key }]);
    setError(null);
    const send = () => Promise.resolve(behind).then((first) => (first && (!first.ok || first.gone) ? { ok: false, gone: true } : chipsWritten(id).then(() => run(["queue", id, ...args]))));
    // A steer (a worker's too) may wait out a switch or restart in Rust: steers keep their own line, holding no others up.
    const done = inOrder(args[0] === "steer" ? `${id} steer` : id, send);
    void done.then((reply) => {
      then?.(reply);
      if (reply.ok) return setOps((now) => now.map((each) => (each.key === key ? { ...each, at: reply.at ?? 0 } : each)));
      setOps((now) => now.filter((each) => each.key !== key));
      // It went, or was deleted, first: the row has left already, and there's nothing to say.
      if (goneReply(reply)) return op.done?.();
      setError(queueFailure(reply));
      fail?.(reply);
    });
    return done;
  };
  // One clicked before a Stop never goes, though it waits behind another steer till after it [D373].
  const steerQueued = (qid: string) => act(steerOp(items, qid), ["steer", qid, "--stops", String(row?.queue?.stops ?? 0)]);
  // What waits behind a command that runs goes after it, as behind a turn.
  const commands = (row?.queue?.running?.length ?? 0) > 0 || live.some((op) => op.kind === "command");
  const stuck = useStuck(row?.queue?.items);
  const resume = () => act({ kind: "resume", qid: "" }, ["resume"]);
  const resuming = live.some((op) => op.kind === "resume");
  /** `order`: the rows as the card shows them, a move before still on its way, which `to` counts in. */
  const move = (qid: string, to: number, order: readonly QueuedMessage[] = items) => {
    const args = moveArgs(order, live, qid, to, true);
    setOps((now) => movedOps(now, order, qid, to));
    return new Promise<void>((resolve, reject) => act({ kind: "move", qid, done: resolve }, args, reject));
  };
  const card = {
    owner: id,
    items,
    ids: [...new Set((row?.queue?.items ?? []).filter((each) => items.some((shown) => shown.id === each.id)).flatMap((each) => [each.to, each.origin?.startsWith("peer:") ? each.origin.slice(5) : undefined].filter((v): v is string => Boolean(v))))],
    itemsWith: (rows: readonly Row[]) => queueWith(rows).items,
    paused,
    resuming: resuming || stopping || offline,
    ...pushes(row, running, canSteer, commands),
    error: (stuck ? stuckWords(String(stuck.error), Boolean(stuck.to), stuck.parts?.drawing !== undefined) : null) ?? error,
    onResume: resume,
    onSteer: steerQueued,
    onRemove: (qid: string) => (lost(qid) ? discard(run, id, lost(qid)!) : act({ kind: "remove", qid }, ["remove", qid], undefined, forgetQueued(qid))),
    onAddAgain: (qid: string) => void again(run, id, lost(qid)!),
    // Only while Rust still has it, as an edited one: deleted from another client meanwhile, it never comes back.
    onToSession: (qid: string) => act({ kind: "add", qid, text: text(qid) }, [...addArgs(text(qid), qid, undefined, JSON.stringify(row?.queue?.items.find((each) => each.id === qid)?.parts)), "--edited"]),
    onMove: move,
  };
  return { items, paused, act, error, setError, canSteer, commands, resume, resuming, steerQueued, lost, card };
}
