import { useEffect, useState, useSyncExternalStore } from "react";
import { DRAW_WORDS, drawAnswerArgs, drawFailedArgs, type Drawing, drawSkipArgs, type DrawValue, type FromPage } from "./draw";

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
function useAnswering({ draftKey, answer, run }: Answering) {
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

/**
 * A drawing's row in the chat, as both apps keep it: its page's life, what the user filled in, and its answer. `able`:
 * the session it can be answered from, none for a fork's copy or with no connection; `run` as `useAnswering` has it.
 */
export function useDrawingRow({ item, draftKey, able, run }: { item: Drawing; draftKey: string; able: string | undefined; run: Answering["run"] }) {
  const { drawing, rev } = item;
  const { answer, send, retry, edit } = useAnswering({ draftKey, answer: item.answer, run: able ? run : undefined });
  const [broken, setBroken] = useState(0);
  const [filled, setFilled] = useState<{ rev: number; values: DrawValue[]; valid: boolean }>();
  const [missing, setMissing] = useState(false);
  // One seen while it's written is drawn in the page it began in, also once done; any other loads its revision.
  const [live, setLive] = useState<"writing" | "done" | null>(rev === 0 ? "writing" : null);
  if (live === "writing" && rev > 0) setLive(rev === 1 && item.page !== undefined ? "done" : null);
  // An answer takes the page away: opened again once its row let the source go, it loads its revision.
  else if (live === "done" && (rev !== 1 || (answer && item.page === undefined))) setLive(null);
  const [begun, setBegun] = useState(false);
  const fail = (error: string) => {
    setBroken(rev);
    if (able) void run?.(drawFailedArgs(able, drawing, rev, error));
  };
  const now = filled?.rev === rev ? filled : undefined;
  return {
    answer,
    retry,
    edit,
    /** What was answered, as its card lists it. */
    rows: (answer?.values ?? []).map(({ label, name, value }) => ({ label: label || name, value: value || DRAW_WORDS.blank })),
    failed: Boolean(item.failed) || (rev > 0 && broken === rev),
    live,
    /** Its page has something to show. */
    begun,
    filled,
    /** Its send button works. */
    ready: now !== undefined,
    /** Sent before it was whole: says what's missing. */
    missing,
    fail,
    /** What the page said of itself; anything else it says is the app's. */
    onSaid(said: FromPage) {
      if (said.type === "error") fail(said.message);
      else if (said.type === "height") setBegun(true);
      else if (said.type === "values") {
        setFilled({ rev, values: said.values, valid: said.valid });
        if (said.valid) setMissing(false);
      }
    },
    /** Sends the answer; `check` has the page mark what's missing instead. */
    submit(check: () => void) {
      if (!able || !now) return;
      if (!now.valid) {
        setMissing(true);
        return check();
      }
      const id = crypto.randomUUID();
      send?.({ id, kind: "answered", values: now.values, args: drawAnswerArgs(able, drawing, now.values, id) });
    },
    skip() {
      const id = crypto.randomUUID();
      if (able) send?.({ id, kind: "skipped", args: drawSkipArgs(able, drawing, id) });
    },
  };
}
