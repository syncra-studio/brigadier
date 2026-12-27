import { useEffect, useSyncExternalStore } from "react";
import { DRAW_WORDS, type Drawing, type DrawValue } from "./draw";

type Answer = NonNullable<Drawing["answer"]>;

/** What this window sent, till Rust's row says it. `seen`: the row said it, so once it no longer does the answer was taken back. */
type Sent = { id: string; kind: Answer["kind"]; values?: DrawValue[]; at: number; args: string[]; error?: string; seen?: boolean };
const sents = new Map<string, Sent>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function put(key: string, sent: Sent | undefined) {
  sents.delete(key);
  if (sent) sents.set(key, sent);
  if (sents.size > 64) sents.delete(sents.keys().next().value!);
  listeners.forEach((listener) => listener());
}

/** An answer deleted or refused before it went: its drawing is open again. */
export function dropAnswer(id: string) {
  for (const [key, sent] of sents) if (sent.id === id) put(key, undefined);
}

/** An answer as its drawing shows it. */
export type DrawAnswer = { id: string; kind: Answer["kind"]; state: "sending" | "failed" | "done"; label?: string; values?: DrawValue[]; at: number; error?: string };

type Answering = { draftKey: string; answer?: Answer; run?: (args: string[]) => Promise<string | null> };

/** `answer`: the row's own, once Rust has it. `run` sends the command and gives back what went wrong; none while it can't be sent. */
export function useAnswering({ draftKey, answer, run }: Answering) {
  const sent = useSyncExternalStore(subscribe, () => sents.get(draftKey));
  const cid = answer?.cid;
  useEffect(() => {
    if (!sent) return;
    if (cid === sent.id && !sent.seen) put(draftKey, { ...sent, seen: true, error: undefined });
    else if (cid !== undefined && cid !== sent.id) put(draftKey, undefined);
    else if (cid === undefined && sent.seen) put(draftKey, undefined);
  }, [sent, cid, draftKey]);

  const send = async (next: Sent) => {
    if (!run) return;
    put(draftKey, next);
    const error = await run(next.args).catch(() => DRAW_WORDS.couldntSend);
    const now = sents.get(draftKey);
    if (error && now?.id === next.id && !now.seen) put(draftKey, { ...now, error });
  };
  // Read from the store, not the render: a second press before the redraw sends nothing.
  const free = () => !answer && !sents.has(draftKey);
  const shown: DrawAnswer | undefined = answer
    ? { ...answer, id: answer.cid, state: "done" }
    : sent && !sent.seen
      ? { ...sent, state: sent.error ? "failed" : "sending" }
      : undefined;
  return {
    answer: shown,
    send: run ? (next: Omit<Sent, "at" | "error" | "seen">) => { if (free()) void send({ ...next, at: Date.now() }); } : undefined,
    /** Sends the same answer again, under its own id: one that did arrive isn't taken twice. */
    retry: run && sent?.error ? () => {
      const now = sents.get(draftKey);
      if (!answer && now?.error && !now.seen) void send({ ...now, error: undefined });
    } : undefined,
    /** Back to the open drawing, with what was filled in. */
    edit: () => put(draftKey, undefined),
  };
}
