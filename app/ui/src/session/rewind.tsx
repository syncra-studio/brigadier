import { type ReactNode, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { Dialog, DialogContent } from "../components/dialog";
import { RewindContext, RewindForm } from "../components/thread/rewind";
import { previewOf, redoneWords, REWIND_WORDS, type RewindPreview, rewoundWords, why } from "../../../shared/session/rewind";
import { showToast, toastManager } from "../components/toast";
import { threadSource, useDaemon } from "../daemon";
import type { Source } from "../thread/thread";
import { type ComposerRow, daemonRun, type Runner } from "./composer";
import { putBack } from "./side";
import { newId } from "./store";

// One id for all of a confirmation's tries: a reply lost after the rewind landed is answered as already done.
// No `preview` yet: clicked before Rust's answer came, so the dialog waits for it.
type Asking = { cid: string; op: string; text: string; preview?: RewindPreview; error?: string };
/** Rust's answer per message, and when it was asked for. */
type Looked = { at: number; preview?: RewindPreview };
/** The dialog's card: 28rem, the old app's max-w-md dialog, so no line wraps [D480, D483]; the theme's 28rem token. */
const FRAME = "max-w-card-narrow gap-4 p-5";
/** How long an answer stands before the pointer coming back asks again. */
const FRESH_MS = 2_000;
type Running = { cid: string; n: number | undefined; replied: boolean };

/** Redo file changes, from the restore's toast, one deep [D1196, D1246]: shown at once, then what came back and what stayed. */
function undoRestore(run: Runner, id: string, cid: string, op: string) {
  const pending = showToast(REWIND_WORDS.puttingBack, { stays: true });
  void run(["rewind", id, cid, "--op", op, "--undo"]).then((reply) => {
    toastManager.close(pending);
    if (!reply.ok) return showToast(redoneWords(reply), { tone: "error" });
    showToast(redoneWords(reply), { tone: (reply.kept ?? []).length > 0 ? "neutral" : "success" });
  });
}

/** The session's rewind [D384]: what its messages offer, the confirmation, and the rows dimmed until Rust's thread comes back. */
export function RewindProvider({ id, row, offline, children, run = daemonRun, source = threadSource }: { id: string; row: ComposerRow | undefined; offline: boolean; children: ReactNode; run?: Runner; source?: Source }) {
  const session = useSyncExternalStore(source.subscribe, source.get);
  const { rows } = useDaemon();
  const [asking, setAsking] = useState<Asking | null>(null);
  const [running, setRunning] = useState<Running | null>(null);
  // Edit clicked while the agent works: its turn stops first, then the dialog opens.
  const [stopping, setStopping] = useState<{ cid: string; text: string } | null>(null);
  // Answers stand until a turn starts or ends, or the messages that can be rewound to change.
  const points = session?.rewind?.join(" ");
  const looked = useMemo(() => new Map<string, Looked>(), [id, row?.running, points]);
  // Settled by id: the reply is in and Rust's thread no longer has the message.
  useEffect(() => {
    if (running?.replied && !session?.items.some((item) => "cid" in item && item.cid === running.cid)) setRunning(null);
  }, [running, session]);
  const value = useMemo(() => {
    // A paused queue's messages stay queued through a rewind; one being edited, or a queue about to send, still waits.
    const queued = !!row?.queue?.editing || (!row?.running && !row?.queue?.paused && (row?.queue?.items.length ?? 0) > 0);
    const blocked = offline ? "Reconnecting…" : running || stopping ? "Rewinding…" : queued ? "Send or remove the queued messages first" : undefined;
    // Rust looks at the folder as the pointer or focus reaches the message, so by the click the dialog
    // opens whole, in one frame [D446, D480].
    const look = (cid: string) => {
      const had = looked.get(cid);
      if (had && Date.now() - had.at < FRESH_MS) return;
      const now: Looked = { at: Date.now() };
      looked.set(cid, now);
      void run(["rewind", id, cid, "--preview"]).then((reply) => {
        now.preview = previewOf(reply);
        setAsking((asking) => (asking?.cid === cid && !asking.preview ? { ...asking, preview: now.preview } : asking));
      });
    };
    const open = (cid: string, text: string) => {
      if (row?.running) {
        setStopping({ cid, text });
        void run(["stop", id]).then((reply) => {
          if (reply.ok) return;
          setStopping(null);
          showToast(why(reply), { tone: "error" });
        });
        return;
      }
      if (!looked.has(cid)) look(cid);
      setAsking({ cid, op: newId(), text, preview: looked.get(cid)?.preview });
    };
    const first = running && session?.items.find((item) => "cid" in item && item.cid === running.cid);
    const turnsGone = new Set(running ? session?.turns.slice(session.turns.findIndex((turn) => turn.id === running.cid)).map((turn) => turn.id) : []);
    return {
      offer: (cid: string, text: string) => (session?.rewind?.includes(cid) ? { blocked, open: () => open(cid, text), look: () => look(cid) } : undefined),
      gone: (n: number | undefined, turn: string | undefined) => !!running && ((first && n !== undefined && first.n !== undefined && n >= first.n) || (turn !== undefined && turnsGone.has(turn))),
    };
  }, [session, running, stopping, offline, row?.running, row?.queue, id, run, looked]);
  // The turn has stopped: the edit goes on as if clicked now.
  useEffect(() => {
    if (!stopping || row?.running) return;
    setStopping(null);
    value.offer(stopping.cid, stopping.text)?.open();
  }, [stopping, row?.running, value]);
  const go = (restore: boolean) => {
    if (!asking?.preview) return;
    const { cid, op, text, preview } = asking;
    const item = session?.items.find((each) => "cid" in each && each.cid === cid);
    const n = item?.n;
    setAsking(null);
    setRunning({ cid, n, replied: false });
    void run(["rewind", id, cid, "--op", op, ...(restore ? ["--restore"] : [])]).then((reply) => {
      if (!reply.ok) {
        setRunning(null);
        setAsking({ cid, op, text, preview, error: why(reply) });
        return;
      }
      setRunning((now) => now && { ...now, replied: true });
      // A `!` command's report goes back as the command.
      const draft = item?.kind === "message" ? item.draft : null;
      putBack(id, text, true, draft?.shell ? { parts: [`!${draft.shell}`], attachmentIds: [] } : draft);
      // Rewind removes the message itself, so Redo file changes lives on its toast [D1192, D1196, D1246].
      const actions = restore && reply.restored > 0 ? [{ label: REWIND_WORDS.redo, run: () => undoRestore(run, id, cid, op) }] : [];
      showToast(rewoundWords(reply, restore), { tone: reply.already || (restore && reply.complete === false) ? "neutral" : "success", actions });
    });
  };
  return (
    <RewindContext.Provider value={value}>
      {children}
      <Dialog open={!!asking?.preview} onOpenChange={(next) => !next && setAsking(null)}>
        <DialogContent frame={FRAME}>{asking?.preview && <RewindForm preview={asking.preview} error={asking.error} sharerName={rows?.find((each) => each.id === asking.preview?.sharer?.id)?.title} onKeep={() => go(false)} onRestore={() => go(true)} onCancel={() => setAsking(null)} />}</DialogContent>
      </Dialog>
    </RewindContext.Provider>
  );
}
