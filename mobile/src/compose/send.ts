// The composer's send and queue actions: Send, Queue and Steer, the queue's edits, a lost To:'s, /new, Stop and Resume.
import type { Dispatch, RefObject, SetStateAction } from "react";
import { Alert } from "react-native";
import type { Chip as PanelChip } from "../../../app/shared/chips";
import { body, type Draft, EMPTY_DRAFT, inlineFiles, isEmpty, payload, picksCommand, plainText, sentDraft } from "../../../app/shared/draft";
import { withChips } from "../../../app/shared/chips";
import { sessionId, sideArgs } from "../../../app/shared/session/side";
import { changedFrom, editedParts, goneReply, type Kept, pausesSeen, pulledOf, rowShown, moveArgs, movedOps, pullBack, pushOf, queueAct, queueAdd, type QueuedMessage, queueFailure, steerOp, toArgs, wordsBack } from "../../../app/shared/session/queued";
import { type SendKey, sendMode, sendWay } from "../../../app/shared/session/send";
import { prependParts } from "../../../app/shared/session/draft";
import { pausedWords } from "../../../app/shared/session/composer";
import { failure } from "../../../app/shared/session/run";
import { draftArgs, sendOp } from "../../../app/shared/session/sent";
import { flagOf, type Going } from "../../../app/shared/session/uncertain";
import { asGiven } from "../../../app/shared/cards-state";
import { answerWith, openCards } from "../cards/kept";
import { epoch, signed } from "../act/act";
import { linkOf } from "../link";
import { tellFocus } from "../mac/focus";
import { lists, thread } from "../mac/mac";
import type { Session } from "../../../app/shared/thread";
import { markStop } from "../../../app/shared/session/stopping";
import { answerFiles } from "../pair/pair";
import { refusal, shellArgs, type Signing } from "../powers/powers";
import { shellLine } from "../../../app/shared/shell";
import { modelSetSettled } from "../../../app/shared/session/start";
import { type ComposerRow, isNew, isWide, lostReply, type Op, type Pulled, type Sub, tilesOf, type To, unsigned, unsure } from "./parts";
import { type forMac, newId, sayProblem, sides, type ToLost } from "./state";

/** What the composer's actions read from its render, each render's own. */
type Scope = {
  id: string;
  mac: ReturnType<typeof forMac>;
  row: ComposerRow | undefined;
  live: readonly Op[];
  connected: boolean;
  worker: boolean;
  to: To | null;
  toWorker: To | null;
  toSending: boolean;
  toGone: boolean;
  inProject: boolean;
  running: boolean;
  /** A turn of the agent's runs now, not only a block workers hold open [D521]. */
  turning: boolean;
  /** A turn runs, or its carry-on at its limit's reset waits: what Stop ends in the chat itself. */
  stoppable: boolean;
  /** Its mockups are being drawn or built, which Stop ends too. */
  boardBusy: boolean;
  canSteer: boolean;
  commands: boolean;
  paused: boolean;
  items: QueuedMessage[];
  editing: { get: () => Pulled; set: (pulled: Pulled) => void };
  lost: (qid: string) => Going | undefined;
  textOf: (qid: string) => string;
  readyNow: () => string[];
  tilesNow: () => readonly string[];
  partsNow: () => Draft["parts"];
  /** The field as Send takes it: a listed command typed whole as its chip. */
  sentParts: () => Draft["parts"];
  /** Words as the field's parts, its escaped `!` kept. */
  fieldParts: (words: string) => Draft["parts"];
  setField: (parts: Draft["parts"], save?: boolean) => void;
  waitsFor: () => string | undefined;
  words$: RefObject<string>;
  setOps: Dispatch<SetStateAction<Op[]>>;
  sign: (signing: Signing) => void;
  setToSending: Dispatch<SetStateAction<boolean>>;
  setTo: Dispatch<SetStateAction<To | null>>;
  setStopping: Dispatch<SetStateAction<boolean>>;
};

/** A worker's To by its id, named as the list has it. */
export const toOf = (worker: string | undefined): To | null => {
  const row = worker ? lists.get().rows.find((each) => each.id === worker) : undefined;
  return worker ? { id: worker, name: row ? row.title || "New chat" : "a worker" } : null;
};

export function sendActions({ id, mac, row, live, connected, worker, to, toWorker, toSending, toGone, inProject, running, turning, stoppable, boardBusy, canSteer, commands, paused, items, editing, lost, textOf, readyNow, tilesNow, partsNow, sentParts, fieldParts, setField, waitsFor, words$, setOps, sign, setToSending, setTo, setStopping }: Scope) {
  const { run, drafts, sends: sending, chips: waitingChips, files: fileStore } = mac;
  const computer = linkOf(mac.pk);
  /** A Mac from before a form it knows from the desktop alone. */
  const tooOld = (reply: Record<string, any>) => reply.error === "Not from the phone" && !epoch(computer);
  // shortcut: a Mac before 0.1.4 takes an edited message only without --edited, which would make one sent elsewhere again:
  // it's pulled back once more first, refused for one that went, so it's never sent twice. Drop with them.
  const olderAdd = (qid: string, args: string[]): Promise<Record<string, any>> =>
    run(["queue", id, "edit", qid]).then((held) => (goneReply(held) ? { ok: true, gone: true } : held.ok ? run(args.filter((each) => each !== "--edited")) : held));
  /** `old`: what a Mac before 0.1.4 takes instead, which refuses this one from the phone; run in its place in line. */
  const go = queueAct(id, run, waitingChips.written, setOps, (reply) => !reply.offline && !lostReply(reply) && sayProblem(queueFailure(reply)));
  const act = (op: Omit<Op, "key">, args: string[], fail?: (reply: Record<string, any>) => void, then?: (reply: Record<string, any>) => void, old?: () => Promise<Record<string, any>>, behind?: Promise<Record<string, any>>) =>
    go(op, args, fail, then, behind, (reply) => (old && tooOld(reply) ? old() : reply));
  /** With `sub`, the field's own message: kept first, it takes its chips as it goes, and Rust gives it back if it's refused. */
  /** An edited one (`pulled`) goes in its slot only while the Mac holds it: sent or deleted from another
   * device meanwhile, it isn't made again, and only changed words come back [D363]. */
  const queue = (message: string, qid: string, pulled: Pulled, parts: string | undefined, sub: Sub) => {
    const args = queueAdd(message, qid, pulled, parts, sub.chips);
    const entry = sending.keep(id, { cid: qid, kind: "queue", op: ["queue", id, ...args], draft: sub.draft, rev: sub.rev, chips: sub.chips, at: Date.now() });
    if (entry.offline) return Promise.resolve({ ok: false, offline: true });
    const answered = (reply: Record<string, any>) => {
      sending.answered(run, id, entry, reply);
      if (wordsBack(reply, pulled, sub.draft.parts, sub.draft.attachmentIds)) drafts.takeBack(run, id, { cid: qid, ...sub.draft, chips: sub.chips });
    };
    const all = [...args, ...draftArgs(sub.draft, sub.rev)];
    return act({ kind: "add", qid, text: message, slot: pulled?.slot }, all, pulled ? gave(pulled) : undefined, answered, pulled ? () => olderAdd(qid, ["queue", id, ...all]) : undefined);
  };
  /** Given back, an edited message's kept copy goes: its words come back as a new draft, never under the refused id. */
  const gave = (pulled: Pulled) => (reply: Record<string, any>) => reply.given_back && pulled && act({ kind: "remove", qid: pulled.qid }, ["remove", pulled.qid]);
  /** Rust holds `qid` as edited no more: put back or sent from another device, or put back by another Edit. The field's
   * copy isn't it now: it goes if it's as it came, else it stays as a new message's draft, so it's never sent twice. */
  const letGo = (qid: string) => {
    const pulled = editing.get();
    if (pulled?.qid !== qid) return;
    editing.set(null);
    if (changedFrom(pulled, partsNow(), tilesNow())) return;
    setField([]);
    fileStore.sent(id);
    // Emptied, its To goes with it: the next message isn't the worker's.
    if (pulled.to) setTo((now) => (now?.id === pulled.to ? null : now));
  };
  /** Empties the field for a message that's going, and answers the queued message it was edited from. */
  const take = () => {
    const pulled = editing.get();
    editing.set(null);
    setField([]);
    return pulled;
  };
  /** The field and the chips leave at once, the message kept first, so nothing is lost [D30, D363]. */
  const goes = (parts: Draft["parts"], sent: readonly PanelChip[], send: (pulled: Pulled, sub: Sub) => void) => {
    const sub: Sub = { draft: { parts, attachmentIds: readyNow() }, rev: drafts.revOf(id), chips: sent };
    send(editing.get(), sub);
    fileStore.sent(id);
    take();
    waitingChips.leave(id, sent);
  };
  // An edited one sent at once or steered goes as any message does, its bubble in the thread: the Mac drops its held copy as
  // it sends, so its row never comes back to the queue [D75 T2]; sent or deleted elsewhere meanwhile, only changed words come back [D363].
  const sendNow = (message: string, pulled: Pulled, steer: boolean, cid: string, parts: string | undefined, sub: Sub) => {
    // shortcut: a Mac before 0.1.5 refuses --edited from the phone: it goes as before, saved in its slot then pushed, its row
    // back in the queue meanwhile; the bubble goes as for a send Rust queued. Drop with them.
    const older = (pulled: NonNullable<Pulled>) => (steerQueued(pulled.qid, pulled.slot, queue(message, pulled.qid, pulled, parts, sub)), ({ ok: true, result: "queued" }) as Record<string, any>);
    const send = (args: string[]) =>
      Promise.all([waitingChips.written(id), modelSetSettled(id)]).then(() => run(args)).then((reply) => (pulled && tooOld(reply) ? older(pulled) : reply)).then((reply) => {
        if (wordsBack(reply, pulled, sub.draft.parts, sub.draft.attachmentIds)) drafts.takeBack(run, id, { cid, ...sub.draft, chips: sub.chips });
        return reply;
      });
    void sending.go(send, id, { cid, kind: "send", op: sendOp(id, message, cid, { parts, steer, chips: sub.chips, edited: pulled?.qid }), draft: sub.draft, chips: sub.chips, at: Date.now() }, sub.rev);
  };
  // One tapped before a Stop never goes, though it waits behind another steer till after it [D373]. An older Mac can't
  // tell: the row shown now stands in, gone if it isn't shown, paused since or stopped again, or paused and resumed.
  // shortcut: a Stop the phone's row doesn't show yet still lets it go; drop the fallback once 0.1.3 Macs are gone.
  const steerQueued = (qid: string, slot?: number, behind?: Promise<Record<string, any>>) => {
    const [stops, paused, seen] = [row?.queue?.stops ?? 0, row?.queue?.paused === true, pausesSeen(id)];
    const unstopped = () => {
      const now = rowShown(id)?.queue;
      return now && (now.stops ?? 0) === stops && (!now.paused || paused) && pausesSeen(id) === seen ? run(["queue", id, "steer", qid]) : Promise.resolve({ ok: false, error: "paused" });
    };
    void act(steerOp(items, qid, slot), ["steer", qid, "--stops", String(stops)], undefined, undefined, unstopped, behind);
  };
  const edit = (qid: string) => {
    // One Rust may not hold goes from there, its words above what's typed, as a new message [D363].
    const mine = lost(qid);
    if (mine) return sending.discard(run, id, mine, true);
    pullBack(id, qid, act);
  };
  /** What the Mac holds as edited for an Edit of this session's, in the field above what's typed since, never over it [D363]. */
  const show = (kept: Kept) => {
    if (editing.get()?.qid === kept.id) return;
    // The one being edited before is back in its slot in Rust's queue.
    const before = editing.get();
    if (before) letGo(before.qid);
    editing.set(pulledOf(kept, rowShown(id)?.touched));
    // One for a worker comes back with its To, and its files with it, as the desktop's [D3050].
    if (kept.to) setTo(toOf(kept.to));
    const [typed, parts] = [partsNow(), editedParts(kept, kept.text)];
    setField(prependParts(parts, typed));
    fileStore.restore(id, tilesOf(kept.parts ?? EMPTY_DRAFT));
  };
  /** Sends the field as it is now; `chosen`, the paused queue's answer, read again from the field when it comes. */
  const submit = (key: SendKey, chosen?: "now" | "queue"): void => {
    const parts = sentParts();
    tellFocus(id);
    // A page pick's picture is in the Mac's own draft, which a message from here can't carry: the pick waits for the Mac.
    const sent = waitingChips.of(id).filter((chip) => chip.kind !== "pick");
    const tiles = readyNow();
    // A `!` line runs on the Mac's shell, through the queue: signed, the field kept till the Mac has it.
    // A worker's is a message, as on the desktop.
    const line = worker || toWorker ? null : shellLine(parts);
    // With no connection only a message to this session goes, sent at once on delivery: Rust queues it if a turn runs [D98].
    if (!connected && (line !== null || toWorker || to || parts.some((part) => isWide(part) || isNew(part)))) return;
    if (line !== null) {
      if (!line) return;
      if (line.startsWith("--")) return sayProblem("A command can't start with --");
      // One whose reply was lost keeps its id when confirmed again: the Mac runs or queues an id once.
      const shellKey = `${id}\n${line}`;
      // An edit's id went with another line already (its reply lost): this line is a new command, not that edit.
      const spent = (qid: string) => mac.shells.all().some(([key, kept]) => kept === qid && key !== shellKey);
      if (editing.get() && spent(editing.get()!.qid)) editing.set(null);
      const pulled = editing.get();
      // The edit's own id first: another command with the same line is another message.
      const was = mac.shells.get(shellKey);
      const qid = pulled?.qid ?? was ?? `c-${newId()}`;
      const typed = words$.current;
      return sign({
        args: shellArgs(id, line, qid, pulled?.slot),
        // Kept before it goes: the app may close before the answer.
        start: () => mac.shells.set(shellKey, qid),
        then: (reply) => {
          // Taken, run or gone (the Mac says ok to its own line again): its id is spent. One whose reply was lost before is kept
          // through refusals too ("Turned off…"): only the Mac taking this id lets it go.
          if (reply.ok || (was === undefined && !lostReply(reply))) mac.shells.delete(shellKey);
          // shortcut: an older Mac refuses an edited command from the phone (--edited); drop with them.
          if (!reply.ok) return sayProblem(refusal(reply));
          if (editing.get()?.qid === qid) editing.set(null);
          // Run or deleted from another device meanwhile: nothing ran, and a changed line stays.
          if (reply.gone && pulled && typed !== `${pulled.shell ? "!" : ""}${pulled.text}`) return;
          // Only the command leaves the field: a message given back above it while the sheet was open stays.
          const now = words$.current;
          if (now === typed) setField([]);
          else if (now.endsWith(`\n\n${typed}`)) setField(fieldParts(now.slice(0, -typed.length - 2)));
        },
      });
    }
    if (waitsFor()) return;
    const filed = tiles.length > 0 || inlineFiles(parts).length > 0;
    // shortcut: an older Mac takes no files in an answer from here (its `hello` doesn't say so), so one with them goes as any message; drop with them.
    const card = openCards.has(id) && (!filed || answerFiles(mac.pk));
    const mode = chosen ?? sendWay({ card, editing: editing.get() !== null, command: picksCommand(parts), key, canSteer: canSteer && turning, queueKey: row?.queue_key, running: turning || commands, held: row?.worker?.kind === "paused", offline: !connected });
    // A file or folder named by its Mac path goes signed, to this session only.
    if (parts.some(isWide)) return toWorker || to || parts.some(isNew) ? sayProblem(`A file or folder from your computer goes only to this chat from iPhone, with no To: or /new`) : submitWide(parts, tiles, mode === "steer");
    if (toWorker && !isEmpty({ parts, attachmentIds: tiles })) return sendTo(toWorker, parts, tiles, key);
    // With a To:, nothing falls to this session's own send: what waits above the field is this session's.
    if (to) return void (sent.length > 0 && sayProblem("Clear the To: to send what waits to this chat"));
    if (inProject && parts.some(isNew)) return submitNew(parts, tiles);
    if (isEmpty({ parts, attachmentIds: tiles }) && sent.length === 0) {
      // Held with nothing typed, it steers the first queued message [D183].
      if (key !== "enter" && running && canSteer && !commands && items[0]?.state === "queued" && pushOf(items[0], true, false, false) === "steer") steerQueued(items[0].id);
      // Only a page pick waits: it goes with a message from the Mac, so say so rather than do nothing.
      else if (waitingChips.of(id).length > 0) sayProblem("A page pick goes only with a message sent from your computer");
      return;
    }
    // The chips go after the words, and leave once it's sent or queued; a failed send keeps them in its message.
    const message = withChips(plainText(parts), sent);
    // The Mac reads words that start with `--` as a flag, so it refuses them.
    if (message.startsWith("--")) return sayProblem("A message can't start with --");
    if (mode === "answer") {
      // The card closed first: it comes back to the field, what waited above it too. Refused, only that waits again.
      let closed = false;
      const back = () => ((closed = true), drafts.takeBack(run, id, { cid: newId(), parts, attachmentIds: tiles, chips: sent }));
      void answerWith(id, plainText(parts).trim(), tiles, asGiven(sentDraft(parts, tiles, sent)), back).then((taken) => {
        if (closed || sent.length === 0) return;
        if (taken) waitingChips.drop(id, sent.map((chip) => chip.id));
        else waitingChips.back(id, sent);
      });
      fileStore.sent(id);
      take();
      return waitingChips.leave(id, sent);
    }
    const draft = body(parts, tiles, sent);
    if (!chosen && mode === "now" && paused && items.length > 0) {
      const words = pausedWords(items.length);
      return Alert.alert(words.title, words.body, [
        { text: words.cancel, onPress: () => submit(key, "queue") },
        { text: words.confirm, style: "default", onPress: () => submit(key, "now") },
      ]);
    }
    const msg = (mode === "queue" && editing.get()?.qid) || newId();
    goes(parts, sent, (pulled, sub) => (mode === "queue" ? queue(message, msg, pulled, draft, sub) : sendNow(message, pulled, mode === "steer", msg, draft, sub)));
  };
  /**
   * To the worker alone, as the user's own message: steered into its turn where Send, or Send held, does that; else Rust gives it
   * now or holds it in this session's queue, "To ‹name›", till that worker's turn is over. Taken, the To: goes; refused,
   * the message and its To: come back [D3006, D3013, D3050].
   */
  const sendTo = (target: To, parts: Draft["parts"], tiles: string[], key: SendKey) => {
    if (toSending || toGone) return;
    const [cid, message, draft] = [newId(), plainText(parts), payload(parts, tiles)];
    if (message.startsWith("--")) return sayProblem("A message can't start with --");
    // A steer can't take files from here, nor another worker's mention, which the Mac reads as the target's [allow.rs
    // `send --from`]: with them it goes through the queue.
    const worker = lists.get().rows.find((each) => each.id === target.id) as ComposerRow | undefined;
    const steer = tiles.length === 0 && !parts.some((part) => typeof part !== "string" && part.kind === "mention" && part.type === "worker") && sendMode(worker?.running === true, key, worker?.steer === true && worker.worker?.kind !== "paused" && !picksCommand(parts), worker?.queue_key) === "steer";
    // A message pulled back to edit for this worker goes back to its slot; any other goes back to its place.
    const pulled = take();
    const back = pulled?.to === target.id ? pulled : null;
    if (pulled && !back) act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot, shell: pulled.shell }, ["restore"]);
    fileStore.sent(id);
    setToSending(true);
    // An edited one goes in its slot only while Rust holds it, then steered as its row's button does: sent from another
    // device meanwhile, it isn't sent again; changed, its words come back.
    const args = back ? toArgs(id, target.id, message, back, false, draft) : toArgs(id, target.id, message, { qid: cid }, steer, draft);
    const entry = { cid: back?.qid ?? cid, target, args, text: message, queued: !steer || back !== null };
    const added = run(entry.args).then((reply) => (back && tooOld(reply) ? olderAdd(back.qid, args) : reply));
    if (steer && back) act({ kind: "remove", qid: back.qid }, ["steer", back.qid, "--stops", String(row?.queue?.stops ?? 0)], undefined, undefined, undefined, added);
    void added.then((reply) => {
      setToSending(false);
      if (back && reply.gone) return wordsBack(reply, back, parts, tiles) ? drafts.takeBack(run, id, { cid: back.qid, parts, attachmentIds: tiles }) : setTo((now) => (now?.id === target.id ? null : now));
      const went = reply.ok || reply.result === "logged";
      if (went || unsure(reply)) setTo((now) => (now?.id === target.id ? null : now));
      if (went) return;
      // No answer, or one that can't say: it may have gone, so it waits under its own id for Try again or Discard.
      if (unsure(reply)) return mac.lostTo.put(id, cid, { ...entry, error: failure(reply) });
      // Refused: it waits on its own with Edit, never merged into a field that may be addressed elsewhere by now.
      mac.lostTo.put(id, cid, { ...entry, error: failure(reply), refused: { parts, tiles } });
    });
  };
  /** The message under `cid` as it's kept now; none once it went or was let go. */
  const keptLost = (cid: string) => mac.lostTo.of(id).find((each) => each.cid === cid);
  /** Settles `lost` from a reply to it, unless it was let go meanwhile. */
  const settleLost = (lost: ToLost, next: ToLost | null) => keptLost(lost.cid) && mac.lostTo.put(id, lost.cid, next);
  /** Try again: its own command, under its id; it stays kept unless the Mac took it, as a retry's refusal doesn't say the first never went. */
  const toAgain = (lost: ToLost) => {
    mac.lostTo.put(id, lost.cid, { ...lost, busy: true });
    void run(lost.args).then((reply) => settleLost(lost, reply.ok || reply.result === "logged" ? null : { ...lost, error: failure(reply) }));
  };
  /** Edit: a refused one's words and files back in an empty field, with its To:. */
  const toEdit = (lost: ToLost) => {
    if (!lost.refused || !isEmpty({ parts: partsNow(), attachmentIds: [...tilesNow()] })) return;
    mac.lostTo.put(id, lost.cid, null);
    setField(lost.refused.parts);
    fileStore.restore(id, lost.refused.tiles);
    setTo(lost.target);
  };
  /**
   * Discard: one through the queue is taken out of this session's queue, then the worker's, which it may have been handed
   * to meanwhile; it's let go only once both have taken it out. A steer can't be taken back, so it only stops showing here.
   */
  const toDiscard = (lost: ToLost) => {
    // A refused one never went anywhere.
    if (!lost.queued || lost.refused) return mac.lostTo.put(id, lost.cid, null);
    mac.lostTo.put(id, lost.cid, { ...lost, busy: true });
    void run(["queue", id, "remove", lost.cid])
      // A worker no longer listed has no queue left to hold it.
      .then((reply) => (reply.ok && lists.get().rows.some((each) => each.id === lost.target.id) ? run(["queue", lost.target.id, "remove", lost.cid]) : reply))
      .then((reply) => settleLost(lost, reply.ok ? null : { ...lost, error: failure(reply) }));
  };
  /**
   * Send as new, from a project's session (the /new chip): the message starts a new session there and the user stays.
   * Signed (`side`), the field kept till the Mac has it; a new session takes no files from here [allow.rs].
   */
  const submitNew = (parts: Draft["parts"], tiles: readonly string[]) => {
    const rest = parts.filter((part) => !isNew(part));
    if (tiles.length > 0) return sayProblem("Remove the files to send this as a new chat");
    // `side` can't take what waits above the field from here [allow.rs], and they'd wait on here too. A page pick waits
    // for the Mac's own send either way (`submit`), so it doesn't hold this one up.
    if (waitingChips.of(id).some((chip) => chip.kind !== "pick")) return sayProblem("What waits above the field can't go to a new chat from iPhone: send it here first");
    if (isEmpty({ parts: rest, attachmentIds: [] })) return;
    // One string, signed as it is.
    const message = plainText(rest).trim();
    if (message.startsWith("--")) return sayProblem("A message can't start with --");
    const pulled = editing.get();
    const draft = payload(rest, []);
    // One whose reply was lost is the same command confirmed again, its session's and message's ids kept, so Rust
    // carries on with it rather than making a second session.
    const key = `${id}\n${message}\n${draft ?? ""}`;
    const made = { id: sessionId(), cid: newId() };
    const args = mac.sides.get(key) ?? sideArgs({ source: id, ...made, text: message, qid: pulled?.qid, parts: draft });
    const was = words$.current;
    // Its line under the thread at once, titled once the Mac names it, as the desktop's [D30, D204].
    const line = args[2];
    sign({
      args,
      start: () => {
        mac.sides.set(key, args);
        sides.pending.set(new Map(sides.pending.get()).set(line, { source: id, id: line, cid: flagOf(args, "--cid") ?? made.cid, text: message, title: "", asking: true }));
        void run(["title", message]).then((reply) => reply.ok && sides.put(line, { title: reply.title }));
      },
      then: (reply) => {
        // Only the command's own answer settles it: one lost, or stopped at the signature, keeps its ids.
        if (!lostReply(reply) && !unsigned(reply)) mac.sides.delete(key);
        // With `session`, Rust logged it and this thread says how it went; without, nothing was made, the field kept to send again.
        sides.put(line, reply.ok && reply.session ? { asking: false, landed: true } : null);
        if (!reply.ok || !reply.session) return sayProblem(reply.ok ? String(reply.message ?? "Refused") : refusal(reply));
        if (pulled && editing.get()?.qid === pulled.qid) editing.set(null);
        // Only the message leaves the field: one given back above it while the sheet was open stays.
        const now = words$.current;
        if (now === was) setField([]);
        else if (now.endsWith(`\n\n${was}`)) setField(fieldParts(now.slice(0, -was.length - 2)));
      },
    });
  };
  /**
   * A message naming a file or folder by its Mac path (power (e)): signed with no prompt,
   * steered in where the send does that, else through the queue as a `!` command goes (at once between turns, else in its
   * turn); the field kept till the Mac has it.
   */
  // What waits above the field stays for the next message: its chips go only with a message's draft (`--draft`).
  const submitWide = (parts: Draft["parts"], tiles: string[], steer: boolean) => {
    const message = plainText(parts);
    if (message.startsWith("--")) return sayProblem("A message can't start with --");
    const draft = payload(parts, tiles);
    // One whose reply was lost keeps its id when confirmed again: the Mac queues an id once (kept as a `!` line's is).
    const key = `${id}\n${message}\n${draft}`;
    // An edit's id gone with other words already (its reply lost): these are a new message, not that edit.
    const spent = (qid: string) => mac.shells.all().some(([each, kept]) => kept === qid && each !== key);
    if (editing.get() && spent(editing.get()!.qid)) editing.set(null);
    const pulled = editing.get();
    const kept = mac.shells.get(key);
    const qid = kept ?? (steer ? undefined : pulled?.qid) ?? newId();
    const was = words$.current;
    sign({
      args: steer ? sendOp(id, message, qid, { parts: draft, steer, edited: pulled?.qid }) : ["queue", id, ...queueAdd(message, qid, pulled, draft)],
      start: () => mac.shells.set(key, qid),
      then: (reply) => {
        const went = reply.ok || reply.result === "logged";
        if (went || (kept === undefined && !unsure(reply))) mac.shells.delete(key);
        if (!went) return sayProblem(refusal(reply));
        if (pulled && editing.get()?.qid === pulled.qid) editing.set(null);
        if (wordsBack(reply, pulled, parts, tiles)) return;
        // Only the files it took: any given back meanwhile stay.
        fileStore.sent(id, tiles);
        const now = words$.current;
        if (now === was) setField([]);
        else if (now.endsWith(`\n\n${was}`)) setField(fieldParts(now.slice(0, -was.length - 2)));
      },
    });
  };
  const stop = () => {
    setStopping(true);
    // Every mockup at work in this chat stops with it, as from the desktop's Chat tab: `all`, never only the one in front there.
    if (boardBusy)
      void signed(["mockup", id, "stop", JSON.stringify({ all: true })], undefined, mac.pk).then((reply) => {
        if (reply.ok) return;
        setStopping(false);
        // One from before the phone could: the chat itself still stops, below.
        sayProblem(reply.error === "Not from the phone" ? "Update Brigadier on your computer to stop its mockups from iPhone" : refusal(reply));
      });
    if (!stoppable) return;
    // The thread shows its turn stopped at once, as the desktop's [D30, D693].
    const open = thread.get();
    const shown = markStop(id, open?.id === id ? open.session : null);
    void run(["stop", id]).then((reply) => {
      shown(reply.ok === true);
      if (reply.ok) return;
      setStopping(false);
      sayProblem(failure(reply));
    });
  };
  /** A queued message put in its place again as this chat's own (`args`, its add). */
  const again = (qid: string, args: string[]) => act({ kind: "add", qid, text: textOf(qid) }, args, undefined, undefined, () => olderAdd(qid, ["queue", id, ...args]));
  const resume = () => act({ kind: "resume", qid: "" }, ["resume"]);
  /** `order`: the rows as the card shows them, a move before still on its way, which `to` counts in. */
  const move = (qid: string, to: number, order: readonly QueuedMessage[] = items) => {
    // Named by the row it lands before, which holds its place though the turn's end took the first meanwhile.
    const [named, bySlot] = [moveArgs(order, live, qid, to, true), moveArgs(order, live, qid, to, false)];
    setOps((now) => movedOps(now, order, qid, to));
    return new Promise<void>((resolve, reject) => act({ kind: "move", qid, done: resolve }, named, reject, undefined, () => run(["queue", id, ...bySlot])));
  };
  /**
   * A `!` command, a message naming a Mac file or a /new the Mac shows, though its answer never came: its id is spent, so
   * the same words typed later are a new one, and those still in the field to be confirmed again leave it.
   */
  const settleAsked = (session: Session | null) => {
    const [shells, news] = [mac.shells.all(), mac.sides.all()].map((all) => all.filter(([key]) => key.startsWith(`${id}\n`))) as [[string, string][], [string, string[]][]];
    if (shells.length + news.length === 0) return;
    const [rows, parts] = [lists.get().rows, partsNow()];
    const queued = (rows.find((each) => each.id === id) as ComposerRow | undefined)?.queue?.items ?? [];
    for (const [key, qid] of shells) {
      // A message's key ends with its draft, one line of JSON (`submitWide`); one that went back to the queue goes as `<id>.<n>`.
      const [words, draft] = [key.slice(0, key.lastIndexOf("\n")), key.slice(key.lastIndexOf("\n") + 1)];
      const mine = (cmd: string | undefined, line: string, shell: boolean) => cmd?.replace(/\.\d+$/, "") === qid && `${id}\n${line}` === (shell ? key : words);
      if (!queued.some((each) => mine(each.id, each.text, Boolean(each.shell))) && !session?.items.some((each) => (each.kind === "shell" ? mine(each.cmd, each.command, true) : each.kind === "message" && mine(each.cid, each.text, false)))) continue;
      mac.shells.delete(key);
      if (editing.get()?.qid === qid) editing.set(null);
      if (`${id}\n${shellLine(parts)}` === key) setField([]);
      else if (parts.some(isWide) && `${id}\n${plainText(parts)}` === words) {
        fileStore.sent(id, (JSON.parse(draft) as Draft).attachmentIds);
        setField([]);
      }
    }
    for (const [key, args] of news) {
      // This thread's own line says how it went: the sidebar's row is there before the message is.
      const line = session?.items.find((each) => each.kind === "started" && each.session === args[2]);
      if (line?.kind !== "started" || line.state === "starting") continue;
      mac.sides.delete(key);
      // Failed, its words stay in the field to send again, as its reply leaves them.
      if (line.state === "failed") continue;
      if (editing.get() && editing.get()?.qid === flagOf(args, "--qid")) editing.set(null);
      const rest = parts.filter((part) => !isNew(part));
      if (rest.length < parts.length && `${id}\n${plainText(rest).trim()}\n${payload(rest, []) ?? ""}` === key) setField([]);
    }
  };
  return { act, again, settleAsked, steerQueued, edit, show, submit, toAgain, toEdit, toDiscard, stop, resume, move, letGo };
}
