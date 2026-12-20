import { type ComponentProps, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { SharedComposer } from "../components/composer/composer";
import { body, type Draft, isEmpty, plainText, sendMode, swapWords } from "../components/composer/draft";
import { asWords, commandOf, isShell } from "../../../shared/shell";
import { picksCommand } from "../../../shared/draft";
import { ComposerField, type ComposerFieldHandle } from "../components/composer/field";
import { QueueCard } from "../components/composer/queue";
import { PausedSendDialog } from "../components/composer/rail";
import { openWorker, SessionWorkersStrip } from "../workers/live";
import { ToWorkerChip } from "../workers/to-chip";
import { SendButton } from "../components/composer/send-button";
import { ask, type Row, showStop, useDaemonStatus, useRowsOf, useSteadyRow, view } from "../daemon";
import { sessionId } from "../home/start";
import { type Chip, chipsWritten, handOff, leaveChips, useChips, withChips } from "../panel/chips";
import { ChipTiles, pickedFiles, pickHeld } from "./chip-tiles";
import { sendFailed } from "../thread/follow";
import type { Source } from "../thread/thread";
import { answerWith, answeringSource, SessionApprovals, SessionQuestions, useDecisions } from "./decisions";
import { SessionLevel } from "./level";
import { modelSetSettled, takesImages, useSessionModel } from "./model";
import { modelScope } from "../../../shared/session/model";
import { prependParts } from "../../../shared/session/draft";
import { SessionNotices, useRefusal } from "./notices";
import { draftOf, givenError, keepDraft, loadDraft, onGiven, revOf, takeBack } from "./draft";
import { useComposerCommands } from "./commands";
import { payload, useComposerFiles } from "./files";
import { NEW_SESSION, sendAsNew, usePutBack } from "./side";
import { newId } from "./store";
import { askEdit, type ComposerRow, editAnswered, editAsked, editedParts, goneReply, heldKey, heldOf, inOrder, liveOps, moveArgs, movedOps, type Op, pushes, type QueuedMessage, queueFailure, queueShown, rowShown, showing, steerOp, type Kept, type Sub, toArgs } from "./queued";
export type { ComposerRow };
import { addArgs, again, answered, discard, draftArgs, go, keep, sendOp, useHanding, useOnItsWay } from "./sent";
import { useGoingOf } from "./uncertain";
import { useTurn } from "./turn";
import { asIs, changedFrom, type Pulled, pulledOf, pulledRef, useLetGo, useTakeOver } from "./editing";
import { OVERNIGHT, overnight, useOvernight } from "../sessions/overnight";
import { OvernightStrip, SessionOvernight } from "../sessions/overnight-parts";

/** Runs a brigadier command and answers its whole reply, a refusal included. */
import { failure, type Runner } from "../../../shared/session/run";
export type { Runner } from "../../../shared/session/run";
import { COMPOSER_WORDS, forgetQueued, messageTo, nightPlaceholder, stuckWords, useStuck } from "../../../shared/session/composer";
import { VoiceInput } from "./voice";
export { failure };
export const daemonRun: Runner = (args) => new Promise((resolve) => ask({ op: "run", args }, resolve));

/** Nothing to send: a command with no words too. */
const blank = (parts: Draft["parts"]) => isEmpty({ parts: isShell(parts) ? [plainText(parts).slice(1)] : parts, attachmentIds: [] });

/** The queue, its rows naming other sessions: keeps one QueueCard mounted and subscribes only to the named rows. */
function NamedQueue({ items, ids, itemsWith, ...card }: Omit<ComponentProps<typeof QueueCard>, "items"> & { items: readonly QueuedMessage[]; ids: readonly string[]; itemsWith: (rows: readonly Row[]) => QueuedMessage[] }) {
  const named = useRowsOf(ids).filter((each): each is Row => each !== undefined);
  return <QueueCard items={ids.length ? itemsWith(named) : items} {...card} />;
}

/** The composer being left had the keyboard: the session opened in its place takes it. */
let hadKeyboard = false;

/**
 * The composer under a session's thread [D183, D188]: ⏎ sends, or while a turn runs queues (the fixed default until
 * wave 3, D191); ⌘⏎ or ⌥⏎ does the other, steering only where the agent can; ⌘⏎ in an empty field steers the first
 * queued message. Rust keeps the queue and sends it in order; Stop (■, Esc Esc) pauses it until Resume [D159]. `!`
 * first makes it a command, which waits its turn in the queue and runs at once between turns [D316].
 */
export function SessionComposer({ id, row, offline, blocked, onSent, run = daemonRun, source = answeringSource, placeholder = COMPOSER_WORDS.placeholder, worker = false, isolated = false }: { id: string; row: ComposerRow | undefined; offline: boolean; /** Why sending waits (a start Rust hasn't made yet); the field stays usable. */ blocked?: string; onSent?: (id: string) => void; run?: Runner; source?: Source; placeholder?: string; /** A worker's own tab: its model shown but fixed, no permission picker, no Stop or Resume, no new session [D293]. */ worker?: boolean; /** Thread composer on an opaque ground: isolates its glass strips from the thread tail above. */ isolated?: boolean }) {
  const field = useRef<ComposerFieldHandle>(null);
  const model = useSessionModel(id, row, offline, worker);
  // An approval takes the composer's place [D199, D317].
  const waiting = useDecisions(id, source);
  const approval = waiting.approvals.length > 0;
  const [initial] = useState(() => draftOf(id));
  const [empty, setEmpty] = useState(() => blank(initial?.parts ?? []));
  const [shell, setShell] = useState(() => !worker && isShell(initial?.parts ?? []));
  // What the field last reported, for drawing: reading the field mid-draw flushes its update into the draw (React error 520).
  const typed = useRef(initial?.parts ?? []);
  const files = useComposerFiles({ owner: id, run, field, backend: row?.backend, project: null, images: takesImages(row?.backend, row?.model, modelScope(id, row)), onTiles: (tiles) => keepDraft(run, id, { parts: field.current?.parts() ?? [], attachmentIds: tiles }) });
  const [ops, setOps] = useState<Op[]>([]);
  const [error, setError] = useState<string | null>(() => givenError(id));
  const [stopError, setStopError] = useState<string | null>(null);
  const editing = useMemo(() => pulledRef(id), [id]);
  // A send into the paused queue, asked about first; its words stay in the field meanwhile.
  const [asking, setAsking] = useState<string | null>(null);
  // What waits above the field for the agent, and the chips the message being asked about carries [D1040].
  const chips = useChips(id);
  const held = (offline ? COMPOSER_WORDS.reconnecting : blocked) ?? pickHeld(chips, files.attachments);
  const askingChips = useRef<readonly Chip[]>([]);
  // The To: the worker the next message goes to alone (@ › Message directly); leaving the session takes it away.
  // A reopened edit's To comes back before its row does [D3050].
  const [to, setTo] = useState<string | null>(() => pulledRef(id).current?.to ?? null);
  const [toSending, setToSending] = useState(false);
  const { daemon } = useDaemonStatus();
  const toRow = useSteadyRow(to ?? undefined);
  const toWorker = toRow?.worker?.parent === id ? { id: toRow.id, name: toRow.title, kind: toRow.worker.kind, word: toRow.worker.word, startedAt: toRow.worker.started } : null;
  useLayoutEffect(() => () => void (hadKeyboard = document.activeElement?.closest("[data-slot=composer-field]") != null), []);
  useEffect(() => {
    if (hadKeyboard) field.current?.focus();
    hadKeyboard = false;
  }, []);
  const draftIn = useRef(false); // Rust's draft is in the field.
  // Emptied, its To and a question about sending it go with it: the next message isn't the worker's, nor this one again.
  const { letGo, settle } = useLetGo(row, editing, draftIn, field, files, (pulled) => (setEmpty(true), setAsking(null), pulled.to && setTo((now) => (now === pulled.to ? null : now))));
  const takeOver = useTakeOver(id, row, editing, draftIn, field, files, setTo, setEmpty);
  // After a restart the draft is Rust's alone: it comes back unless something was typed first. One given back while
  // the session was closed brings its tiles.
  useEffect(() => {
    if (initial?.attachmentIds.some((tile) => !files.tileIds.includes(tile))) files.restore(initial.attachmentIds);
    void loadDraft(run, id)
      .then((saved) => {
        const now = field.current;
        const parts = now?.parts() ?? [];
        if (!saved || !now || (!isEmpty({ parts, attachmentIds: [] }) && !(editing.current && asIs(parts, editing.current)))) return;
        now.set(saved.parts);
        files.restore(saved.attachmentIds);
        setEmpty(false);
      }, () => {})
      // Put back or sent from another client while this was closed: the field's copy is let go, as it is open.
      .then(() => ((draftIn.current = true), settle(), takeOver()));
  }, []);
  const sending = useOnItsWay(id);
  const { running, turning, busy, waits, resumable, stopping } = useTurn(id, row, source, sending);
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
  const night = useOvernight(id, worker ? undefined : row);
  // Its turn's last questions are in the thread already, waiting or answered.
  const asked = useSyncExternalStore(source.subscribe, () => {
    const thread = night?.state === "asking" ? source.get() : null;
    const turn = thread?.id === id ? thread.turns.at(-1)?.id : undefined;
    return turn !== undefined && thread!.items.some((item) => item.kind === "question" && item.turnId === turn);
  });
  useHanding(id, daemon, run);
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
  /** With `sub`, the field's own message: kept first, it takes its chips as it goes, and Rust gives it back if it's refused. */
  /** An edited one (`pulled`) goes in its slot only while Rust holds it: sent or deleted from another client
   * meanwhile, though a late row still shows it held, it isn't made again, and only changed words come back [D363]. */
  const queue = (message: string, qid = newId(), pulled?: Pulled | null, parts?: string, sub?: Sub) => {
    const args = [...addArgs(message, qid, pulled?.slot, parts, sub?.chips), ...(pulled ? ["--edited"] : [])];
    const entry = sub && keep(id, { cid: qid, kind: "queue", op: ["queue", id, ...args], draft: sub.draft, rev: sub.rev, chips: sub.chips, at: Date.now() });
    return act({ kind: "add", qid, text: message, slot: pulled?.slot }, [...args, ...draftArgs(sub?.draft, sub?.rev ?? null)], gave(pulled ?? null), (reply) => {
      if (entry) answered(run, id, entry, reply);
      if (reply.gone) pulled && sub && wentElsewhere(pulled, qid, sub.draft, sub.chips);
    });
  };
  const wentElsewhere = (pulled: Pulled, cid: string, draft: Draft, chips: readonly Chip[]) => changedFrom(pulled, draft.parts, draft.attachmentIds) && takeBack(run, id, { cid, ...draft, chips });
  /** Given back, an edited message's kept copy goes: its words come back as a new draft, never under the refused id. */
  const gave = (pulled: typeof editing.current) => (reply: Record<string, any>) => reply.given_back && pulled && act({ kind: "remove", qid: pulled.qid }, ["remove", pulled.qid]);
  /** The field and the chips leave at once, the message kept first (uncertain.ts), so a reload loses nothing; `send` sends it with its chips [D30,
   * D1174, D1195, D363]. Send as new (`into`: the session it starts) hands its chips over first; refused, all come back above what's typed since. */
  const going = (sent: readonly Chip[], msg: string, send: (pulled: typeof editing.current, sub: Sub) => void, into?: string) => {
    const sub: Sub = { draft: { parts: field.current?.parts() ?? [], attachmentIds: [...files.tileIds] }, rev: revOf(id), chips: sent };
    const pulled = editing.current;
    // Why the last one didn't go; this one brings its own if it's refused.
    setError(null);
    files.sent(into ? [] : sub.draft.parts); // Its tabs are its agent's before it goes [D775].
    if (!into) send(pulled, sub);
    take();
    leaveChips(id, sent);
    if (into) handOff(id, sent, msg, () => send(pulled, sub), (reply) => {
      editing.current ??= pulled;
      takeBack(run, id, { cid: msg, ...sub.draft, chips: sent, error: failure(reply) });
    }, into);
  };
  /** With `pulled`, the edited message it is: Rust drops its held copy as it sends [D75 T2]; one sent or deleted elsewhere
   * meanwhile isn't sent, and only changed words come back [D363]. */
  const now = (message: string, steer: boolean, cid: string, parts: string | undefined, sub: Sub, pulled?: Pulled | null) => {
    onSent?.(cid);
    const send = (args: string[]) => Promise.all([chipsWritten(id), modelSetSettled(id)]).then(() => run(args)).then((reply) => (reply.gone && pulled && wentElsewhere(pulled, cid, sub.draft, sub.chips), reply));
    void go(send, id, { cid, kind: "send", op: sendOp(id, message, cid, { parts, steer, chips: sub.chips, edited: pulled?.qid }), draft: sub.draft, chips: sub.chips, at: Date.now() }, sub.rev);
  };
  // One clicked before a Stop never goes, though it waits behind another steer till after it [D373].
  const steerQueued = (qid: string) => act(steerOp(items, qid), ["steer", qid, "--stops", String(row?.queue?.stops ?? 0)]);
  // What waits behind a command that runs goes after it, as behind a turn.
  const commands = (row?.queue?.running?.length ?? 0) > 0 || live.some((op) => op.kind === "command");
  /** A `!` command, through Rust's queue: at once between turns, else in its turn. Refused, its words come back, under what's typed since. */
  const runCommand = (line: string, parts: Draft["parts"]) => {
    const pulled = take();
    const qid = pulled?.qid ?? `c-${newId()}`;
    // As Rust's `at_once`: a block only held open runs it now, and a paused queue holds back only the commands in it.
    const waits = turning || commands || items.some((each) => each.shell && each.state !== "delivered") || (!paused && items.length > 0);
    const back = () => {
      const since = field.current?.parts() ?? [];
      field.current?.set(blank(since) ? parts : [...since, "\n\n", ...parts]);
    };
    // An edited one run or deleted from another client meanwhile isn't run again; changed, its words come back.
    const edited = pulled ? ["--at", String(pulled.slot), "--edited"] : [];
    act({ kind: waits ? "add" : "command", qid, text: line, slot: pulled?.slot, shell: true }, ["add", line, "--qid", qid, "--shell", ...edited], () => (sendFailed(qid), back(), (editing.current ??= pulled)), (reply) => reply.gone && pulled && changedFrom(pulled, parts, []) && back());
    if (!waits) onSent?.(qid);
  };
  const edit = (qid: string) => {
    // One Rust may not hold goes from there, its words above what's typed, as a new message [D363].
    const mine = lost(qid);
    if (mine) return discard(run, id, mine, true);
    // One at a time: a second pull would put the first back in the queue with its words still in the field.
    if (editAsked(id)) return;
    askEdit(id, qid);
    // Its words come into the field only once Rust holds it as edited: one the turn's end is sending is refused, so
    // the field never holds a message that also goes by itself, to be sent a second time.
    act({ kind: "remove", qid }, ["edit", qid], undefined, (reply) => editAnswered(id, reply));
  };
  /** What Rust holds as edited for an Edit of this session's, in the field above what's typed since, never over it [D363]. */
  const show = (kept: Kept) => {
    if (editing.current?.qid === kept.id) return;
    if (editing.current) letGo(editing.current.qid); // back in its slot in Rust's queue
    editing.current = pulledOf(kept, rowShown(id)?.touched);
    // One for a worker comes back with its To, as the old app's [D3050].
    if (kept.to) setTo(kept.to);
    const typed = field.current?.parts() ?? [];
    const back = editedParts(kept, kept.text);
    field.current?.set(blank(typed) ? back : [...back, "\n\n", ...typed]);
    files.restore(kept.parts?.attachmentIds ?? []);
    setEmpty(!kept.text.trim() && blank(typed));
  };
  useEffect(() => showing(id, { row, show }));
  useEffect(() => () => showing(id, null), [id]);

  // Send as new, from a project session only: ⌥⌘⏎, ⌘-click on Send, or the /new chip in the text [D183, D204].
  const inProject = Boolean(row?.project) && !worker;
  const extras = useComposerCommands({ owner: id, run, field, own: !worker, extra: worker ? [] : [...(inProject ? [NEW_SESSION] : []), { ...OVERNIGHT, run: () => overnight(id, night ? "off" : "on") }], fresh: running, onFiles: (picked) => picked.forEach((file) => files.attach(crypto.randomUUID(), file, false)) });
  /** Empties the field for a message that's going, and answers the queued message it was edited from. */
  const take = () => {
    const pulled = editing.current;
    editing.current = null;
    field.current?.set([]);
    setEmpty(true);
    return pulled;
  };
  const isNew = (part: Draft["parts"][number]) => typeof part !== "string" && part.kind === "command" && part.id === NEW_SESSION.id;
  const submitNew = () => {
    const rest = (field.current?.parts() ?? []).filter((part) => !isNew(part));
    const tiles = files.tiles();
    if (held || files.hold(rest) || (isEmpty({ parts: rest, attachmentIds: tiles }) && chips.length === 0)) return;
    const text = withChips(plainText(rest), chips);
    const made = { id: sessionId(), cid: newId() };
    const parts = body(rest, tiles, chips);
    going(chips, made.cid, (pulled) => sendAsNew(id, text, pulled?.qid, made, parts), made.id);
  };
  // A message Rust gave back goes above what's typed since, never over it, with its files [D363].
  const givenRef = useRef<(back: { parts: Draft["parts"]; attachmentIds: string[]; error?: string }) => Draft>(() => ({ parts: [], attachmentIds: [] }));
  givenRef.current = (back) => {
    const typed = field.current?.parts() ?? [];
    const parts = prependParts(back.parts, typed);
    field.current?.set(parts);
    files.restore(back.attachmentIds);
    setEmpty(isEmpty({ parts, attachmentIds: back.attachmentIds }));
    if (back.error) setError(back.error);
    return { parts, attachmentIds: [...new Set([...back.attachmentIds, ...files.tileIds])] };
  };
  useEffect(() => onGiven(id, (back) => givenRef.current(back)), [id]);
  usePutBack(id, (message, above, draft, swap) => {
    const swapped = swap && swapWords(field.current?.parts() ?? [], swap.was, swap.now);
    if (swapped) {
      field.current?.set(asWords(swapped));
      setEmpty(isEmpty({ parts: swapped, attachmentIds: files.tiles() }));
      return field.current?.focus();
    }
    // Words taken out that were already gone: nothing to do.
    if (swap && !message) return;
    // A rewound message goes above what's already being typed, never over it [D363]; its files come back with it.
    const typed = above ? (field.current?.parts() ?? []) : [];
    const back = draft?.parts ?? asWords([message]);
    field.current?.set(prependParts(back, typed));
    if (draft) files.restore(draft.attachmentIds);
    setEmpty(isEmpty({ parts: back, attachmentIds: draft?.attachmentIds ?? [] }));
    field.current?.focus();
  });

  /** To the worker alone, as the user's own message: steered, into its turn; else Rust gives it now or holds it in this
   * session's queue, "To ‹name›", until that worker's turn is over; an edited one goes back to its slot. Taken, the To:
   * goes and the worker opens; refused, the message and its To: come back [D3006, D3013, D3050]. */
  const sendTo = (worker: string, parts: Draft["parts"], tiles: string[], other: boolean) => {
    if (toSending) return;
    const [cid, message, draft] = [newId(), plainText(parts), payload(parts, tiles)];
    const steer = sendMode(true, other, (view.rows?.find((each) => each.id === worker) as ComposerRow | undefined)?.steer === true) === "steer";
    const pulled = take();
    const back = pulled?.to === worker ? pulled : null;
    if (pulled && !back) act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot, shell: pulled.shell }, ["restore"]);
    files.sent();
    files.restore([...pickedFiles(chips)]);
    setToSending(true);
    setError(null);
    // An edited one goes in its slot only while Rust holds it, then steered as its row's button does: sent from another
    // client meanwhile, it isn't sent again; changed, its words come back.
    const args = back ? [...toArgs(id, worker, message, back, false, draft), "--edited"] : toArgs(id, worker, message, { qid: cid }, steer, draft);
    const added = run(args);
    // Its push is in line as it's clicked, after its add, so a later one never goes first.
    if (steer && back) act({ kind: "remove", qid: back.qid }, ["steer", back.qid, "--stops", String(row?.queue?.stops ?? 0)], undefined, undefined, added);
    void added.then((reply) => {
      setToSending(false);
      if (back && reply.gone) return changedFrom(back, parts, tiles) ? takeBack(run, id, { cid: back.qid, parts, attachmentIds: tiles }) : setTo((now) => (now === worker ? null : now));
      if (reply.ok || reply.result === "logged") {
        setTo((now) => (now === worker ? null : now));
        return openWorker(id, worker);
      }
      const since = field.current?.parts() ?? [];
      field.current?.set(isEmpty({ parts: since, attachmentIds: [] }) ? parts : [...parts, "\n\n", ...since]);
      files.restore(tiles);
      setEmpty(false);
      editing.current ??= back;
      setTo(worker);
      setError(failure(reply));
    });
  };
  const submit = (other: boolean) => {
    const parts = extras.chipped(field.current?.parts() ?? []);
    if (held || files.hold(parts)) return;
    const command = to || worker ? null : commandOf(parts);
    if (command !== null) return runCommand(command, parts);
    const rest = to || worker ? null : extras.typed(parts); // Brigadier's own, typed: never the CLI's text [D54].
    if (rest !== null) return void (take(), rest && (field.current?.set([rest]), setEmpty(false)));
    if (!to && !worker && isShell(parts)) return; // a command with nothing to run
    // A worker gets the words and files, not the chips: a pick's picture stays with its pick, here.
    const own = files.tiles().filter((each) => !pickedFiles(chips).has(each));
    if (to && !isEmpty({ parts, attachmentIds: own })) return sendTo(to, parts, own, other);
    if (inProject && parts.some(isNew)) return submitNew();
    const tiles = files.tiles();
    if (isEmpty({ parts, attachmentIds: tiles }) && chips.length === 0) {
      // ⌘⏎ with nothing typed steers the first queued message [D183].
      if (other && running && canSteer && items[0]?.state === "queued" && !items[0].shell) steerQueued(items[0].id);
      return;
    }
    // The chips go after the words, and leave once it's sent or queued; a failed send keeps them in its message.
    const message = withChips(plainText(parts), chips);
    if (!editing.current && chips.length === 0 && answerWith(run, id, { parts, attachmentIds: tiles }, (error) => givenRef.current({ parts, attachmentIds: tiles, error }))) return void (files.sent(parts), take()); // into a card with answers given, keeping them; refused, it comes back
    const mode = worker && row?.worker?.kind === "paused" ? "queue" : sendMode(turning || commands, other, canSteer && turning && !picksCommand(parts)); // Held till Resume [D3041]; a block only held open takes it now [D521].
    if (mode === "now" && paused && items.length > 0) {
      askingChips.current = chips;
      return setAsking(message);
    }
    const msg = (mode === "queue" && editing.current?.qid) || newId();
    const draft = body(parts, tiles, chips);
    going(chips, msg, (pulled, sub) => (mode === "queue" ? queue(message, msg, pulled, draft, sub) : sendNow(message, pulled, mode === "steer", msg, draft, sub)));
  };
  // An edited one sent at once or steered goes as any message does, its bubble in the thread: its row never comes back to the queue.
  const sendNow = (message: string, pulled: Pulled | null, steer: boolean, cid: string, parts: string | undefined, sub: Sub) => now(message, steer, cid, parts, sub, pulled);
  // Left empty while a queued message was pulled back to edit, it goes back to its place; emptied only to type it again,
  // it stays that edit, under its id: put back at once, the agent could take the old words before the new ones [D49].
  const putBack = useRef(() => {});
  putBack.current = () => {
    const pulled = editing.current;
    if (!pulled || !blank(typed.current)) return;
    editing.current = null;
    act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot, shell: pulled.shell }, ["restore"]);
  };
  useEffect(() => () => putBack.current(), []);
  const stuck = useStuck(row?.queue?.items);
  const stop = () => {
    setStopError(null);
    const shown = showStop(id);
    void run(["stop", id]).then((reply) => (shown(reply.ok === true), !reply.ok && setStopError(failure(reply))));
  };
  const resume = () => act({ kind: "resume", qid: "" }, ["resume"]);
  const resuming = live.some((op) => op.kind === "resume");
  /** `order`: the rows as the card shows them, a move before still on its way, which `to` counts in. */
  const move = (qid: string, to: number, order: readonly QueuedMessage[] = items) => {
    const args = moveArgs(order, live, qid, to, true);
    setOps((now) => movedOps(now, order, qid, to));
    return new Promise<void>((resolve, reject) => act({ kind: "move", qid, done: resolve }, args, reject));
  };

  // On the notice strip, never inside the composer [D83]; with rows queued, the queue card says it.
  useRefusal(id, "composer", stopError ?? (items.length === 0 ? error : null), () => (setStopError(null), setError(null)));
  const sendWaits = held ?? files.hold(typed.current) ?? (toSending ? `Send to ${toWorker?.name ?? "the worker"}` : undefined);

  return (
    <SharedComposer isolated={isolated} rail={
        <>
          <SessionWorkersStrip id={id} />
          {!worker && <OvernightStrip id={id} now={night} />}
          <SessionNotices id={id} offline={offline} source={source} run={run} onResume={worker || resuming || stopping ? undefined : resume} />
          <NamedQueue
            items={items}
            ids={[...new Set((row?.queue?.items ?? []).filter((each) => items.some((shown) => shown.id === each.id)).flatMap((each) => [each.to, each.origin?.startsWith("peer:") ? each.origin.slice(5) : undefined].filter((v): v is string => Boolean(v))))]}
            itemsWith={(rows) => queueWith(rows).items}
            paused={paused}
            resuming={resuming || stopping || offline}
            {...pushes(row, running, canSteer, commands)}
            canEdit={empty}
            error={(stuck ? stuckWords(String(stuck.error), Boolean(stuck.to), stuck.parts?.a2ui !== undefined) : null) ?? error}
            onResume={resume}
            onSteer={steerQueued}
            onRemove={(qid) => (lost(qid) ? discard(run, id, lost(qid)!) : act({ kind: "remove", qid }, ["remove", qid], undefined, forgetQueued(qid)))}
            onEdit={edit}
            onAddAgain={(qid) => void again(run, id, lost(qid)!)}
            onToSession={(qid) => queue(text(qid), qid, undefined, JSON.stringify(row?.queue?.items.find((each) => each.id === qid)?.parts))}
            onMove={move}
          />
          <SessionQuestions id={id} run={run} waiting={waiting} backend={row?.backend} images={takesImages(row?.backend, row?.model, modelScope(id, row))} night={night?.state === "asking"} />
        </>
      }
      above={<SessionApprovals id={id} run={run} waiting={waiting} />}
      // Kept while an approval has its place, so the draft and its caret stay.
      hidden={approval}
      shell={shell && !toWorker}
      onDragOver={files.onDragOver}
      onDrop={files.onDrop}
      tiles={
        <>
          {files.tilesRowWithout(pickedFiles(chips))}
          <ChipTiles id={id} chips={chips} files={files} />
        </>
      }
      plus={extras.plus}
      level={
        <>
          {!worker && <SessionLevel id={id} row={row} />}
          {!worker && <SessionOvernight id={id} now={night} />}
          {toWorker && <ToWorkerChip worker={toWorker} sending={toSending} onClear={() => setTo(null)} />}
        </>
      }
      model={model}
      voice={<VoiceInput empty={empty && chips.length === 0 && files.tileIds.length === 0} onText={(text) => field.current?.type(text)} onSend={sendWaits === undefined ? () => submit(false) : undefined} />}
      send={<SendButton shell={shell && !toWorker} empty={empty && chips.length === 0 && files.tileIds.length === 0} running={turning || sending || (commands && !empty)} canStop={(busy || waits) && !offline && !worker} canResume={resumable && !worker} to={toWorker?.name} blocked={sendWaits} onSend={() => submit(false)} onSendNew={inProject && !toWorker ? submitNew : undefined} onStop={stop} onResume={resuming || stopping ? undefined : resume} />}
      after={
        <PausedSendDialog
          waiting={asking === null ? null : items.length}
          onSendNow={() => {
            if (asking !== null) {
              const [text, msg, draft] = [asking, newId(), body(field.current?.parts() ?? [], files.tiles(), askingChips.current)];
              going(askingChips.current, msg, (pulled, sub) => sendNow(text, pulled, false, msg, draft, sub));
            }
            setAsking(null);
          }}
          onKeepPaused={() => {
            if (asking !== null) {
              const [text, msg, draft] = [asking, editing.current?.qid ?? newId(), body(field.current?.parts() ?? [], files.tiles(), askingChips.current)];
              going(askingChips.current, msg, (pulled, sub) => queue(text, msg, pulled, draft, sub));
            }
            setAsking(null);
          }}
          onClose={() => {
            if (asking === null) return;
            setAsking(null);
            field.current?.focus();
          }}
        />
      }
    >
      <ComposerField
        ref={field}
        initial={initial}
        placeholder={toWorker ? messageTo(toWorker.name) : (nightPlaceholder(night, busy, asked) ?? placeholder)}
        attachments={files.attachments}
        onAttach={files.attach}
        mentions={{ ...files.mentions, onDirect: setTo }}
        onChange={(parts) => {
          typed.current = parts;
          keepDraft(run, id, { parts, attachmentIds: files.tileIds });
          setShell(!worker && isShell(parts));
          setEmpty(blank(parts));
        }}
        onSubmit={submit} shell={!toWorker && !worker}
        onLeave={() => putBack.current()}
        onSubmitNew={inProject ? submitNew : undefined}
        commands={extras.commands}
        onOpen={extras.onOpen}
        onPullQueued={() => {
          // None is pulled into a composer whose next message goes to a worker.
          if (toWorker) return false;
          const last = items.findLast((each) => each.state === "queued");
          if (!last) return false;
          edit(last.id);
          return true;
        }}
      />
    </SharedComposer>
  );
}
