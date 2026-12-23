import { useEffect, useSyncExternalStore } from "react";
import { a2uiActionArgs, a2uiSkipArgs, type A2uiAction } from "../a2ui";
import type { Item } from "../thread";
import { A2UI_WORDS } from "../words";

type Answer = NonNullable<Extract<Item, { kind: "a2ui" }>["answer"]>;

/** What this window sent, till Rust's row says it. `seen`: the row said it, so once it no longer does the answer was taken back. */
type Sent = { id: string; kind: Answer["kind"]; source?: string; at: number; args: string[]; error?: string; seen?: boolean };
const sents = new Map<string, Sent>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function put(key: string, sent: Sent | undefined) {
  sents.delete(key);
  if (sent) sents.set(key, sent);
  if (sents.size > 64) sents.delete(sents.keys().next().value!);
  listeners.forEach((listener) => listener());
}

/** An answer deleted or refused before it went: its widget is open again. */
export function dropAnswer(id: string) {
  for (const [key, sent] of sents) if (sent.id === id) put(key, undefined);
}

/** An answer as its widget shows it. `known`: the widget's data holds what was sent, so its values can be shown. */
export type WidgetAnswer = { id: string; kind: Answer["kind"]; state: "sending" | "failed" | "done"; source?: string; label?: string; at: number; error?: string; known: boolean };

/** `answer`: the row's own, once Rust has it. `run` sends the command and gives back what went wrong; none while it can't be sent. */
export function useAnswer({ session, surfaceId, draftKey, answer, run }: {
  session?: string;
  surfaceId: string;
  draftKey: string;
  answer?: Answer;
  run?: (args: string[]) => Promise<string | null>;
}) {
  const sent = useSyncExternalStore(subscribe, () => sents.get(draftKey));
  const cid = answer?.cid;
  useEffect(() => {
    if (!sent) return;
    if (cid === sent.id && !sent.seen) put(draftKey, { ...sent, seen: true, error: undefined });
    else if (cid === undefined && sent.seen) put(draftKey, undefined);
  }, [sent, cid, draftKey]);

  const send = async (next: Sent) => {
    if (!run) return;
    put(draftKey, next);
    const error = await run(next.args).catch(() => A2UI_WORDS.failed);
    const now = sents.get(draftKey);
    if (error && now?.id === next.id && !now.seen) put(draftKey, { ...now, error });
  };
  // Read from the store, not the render: a second press before the redraw sends nothing.
  const free = () => !answer && !sents.has(draftKey);
  const shown: WidgetAnswer | undefined = answer
    ? { ...answer, id: answer.cid, state: "done", known: answer.delivered || sent?.id === answer.cid }
    : sent && !sent.seen
      ? { ...sent, state: sent.error ? "failed" : "sending", known: true }
      : undefined;
  return {
    answer: shown,
    act: run && session ? (action: A2uiAction) => { if (free()) void send({ id: action.id, kind: "answered", source: action.source, at: Date.now(), args: a2uiActionArgs(session, surfaceId, action) }); } : undefined,
    skip: run && session ? () => {
      const id = crypto.randomUUID();
      if (free()) void send({ id, kind: "skipped", at: Date.now(), args: a2uiSkipArgs(session, surfaceId, id) });
    } : undefined,
    /** Sends the same answer again, under its own id: one that did arrive isn't taken twice. */
    retry: run && sent?.error ? () => void send({ ...sent, error: undefined }) : undefined,
    /** Back to the open widget, with what was filled in. */
    edit: () => put(draftKey, undefined),
  };
}
