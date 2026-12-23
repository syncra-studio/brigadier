// The daemon's wire, once for both apps [D58]: each frame a 4-byte big-endian length and its JSON, and replies by
// request id. The transport is passed in: Electron's port on the desktop, the Noise channel on the phone.

export type Frame = Record<string, any>;
type Reply = (frame: Frame) => void;

/** How long a cut link comes back quietly, the screens as they were: a daemon restarting or updating takes about a second. */
export const QUIET_MS = 5_000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const EMPTY = new Uint8Array(0);

/**
 * `post` sends one whole frame; `onFrame` gets every frame that isn't a reply someone waits for. `onFault` gets a frame
 * that didn't parse (undefined) or whose handler threw, with that handler if it was a reply's; without it the throw goes on.
 */
export function client(post: (frame: Uint8Array) => void, onFrame: (frame: Frame) => void, onFault?: (frame: Frame | undefined, error: unknown, reply?: Reply) => void) {
  let nextId = 0;
  let bytes: Uint8Array = EMPTY;
  // Chunks come after `bytes`; `held` counts both.
  let chunks: Uint8Array[] = [];
  let held = 0;
  // One-off replies by request id, each with its timeout's timer if it has one.
  const replies = new Map<number, { reply: Reply; timer?: ReturnType<typeof setTimeout> }>();
  // Requests given up on (timed out, cancelled): their late answer is dropped, never taken for a pushed frame.
  const late = new Set<number>();

  /** The reply waiting on `id`, taken out with its timer stopped. */
  function take(id: number): Reply | undefined {
    const waiting = replies.get(id);
    if (!waiting) return undefined;
    clearTimeout(waiting.timer);
    replies.delete(id);
    return waiting.reply;
  }

  /** Gives up on `id`'s reply, taken out with its timer stopped. */
  function cancel(id: number): Reply | undefined {
    const reply = take(id);
    if (reply) late.add(id);
    return reply;
  }

  function expire(id: number): void {
    const reply = cancel(id);
    const frame = { ok: false, error: "timeout" };
    try {
      reply?.(frame);
    } catch (error) {
      if (!onFault) throw error;
      onFault(frame, error, reply);
    }
  }

  function send(request: object): number {
    const id = ++nextId;
    const json = encoder.encode(JSON.stringify({ id, ...request }));
    const frame = new Uint8Array(4 + json.length);
    new DataView(frame.buffer).setUint32(0, json.length);
    frame.set(json, 4);
    post(frame);
    return id;
  }

  /** `bytes` with the chunks after it, in one buffer. */
  function join(): void {
    const all = new Uint8Array(held);
    all.set(bytes);
    let at = bytes.length;
    for (const chunk of chunks) {
      all.set(chunk, at);
      at += chunk.length;
    }
    bytes = all;
    chunks = [];
  }

  return {
    send,
    /** Sends a request; `onReply` gets its answer, what `drop` gives it, or a timeout error after `timeoutMs` (none: no limit). */
    ask(request: object, onReply?: Reply, timeoutMs?: number): number {
      const id = send(request);
      if (onReply) replies.set(id, { reply: onReply, timer: timeoutMs ? setTimeout(expire, timeoutMs, id) : undefined });
      return id;
    },
    // A page of older history comes in many chunks: they're joined once its frame is whole, not as each comes.
    receive(chunk: Uint8Array): void {
      chunks.push(chunk);
      held += chunk.length;
      while (held >= 4) {
        if (bytes.length < 4) join();
        const end = 4 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
        if (held < end) return;
        if (bytes.length < end) join();
        const text = decoder.decode(bytes.subarray(4, end));
        // Past the frame first: one whose handler throws is never handled again with the next chunk.
        // Release the backing ArrayBuffer as soon as all bytes are consumed.
        bytes = end === bytes.length ? EMPTY : bytes.subarray(end);
        held -= end;
        let frame: Frame | undefined;
        let reply: Reply | undefined;
        try {
          frame = JSON.parse(text) as Frame;
          reply = take(frame.re);
          if (reply) reply(frame);
          else if (!late.delete(frame.re)) onFrame(frame);
        } catch (error) {
          if (!onFault) throw error;
          onFault(frame, error, reply);
        }
      }
    },
    /** A new or lost connection: no half frame is kept. */
    reset(): void {
      [bytes, chunks, held] = [EMPTY, [], 0];
      late.clear();
    },
    /** Drops one waiting reply by request id (e.g. a per-request timeout that doesn't close the link). */
    cancel,
    /** The connection is lost: the replies still waiting, taken out for the caller to fail. */
    drop(): Reply[] {
      return [...replies.keys()].map((id) => take(id)!);
    },
  };
}
