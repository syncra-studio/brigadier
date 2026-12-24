// The composer under a session's thread: rail + card (tiles, field, footer) + sheets.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Keyboard, Pressable, Text, View } from "react-native";
import { pickCamera, pickDocuments, pickPhotos, useImagePaste } from "./image-prep";
import { SafeAreaView } from "react-native-safe-area-context";
import { type Draft, EMPTY_DRAFT, isEmpty, plainText } from "../../../app/shared/draft";
import { prependParts } from "../../../app/shared/session/draft";
import { heldKey, heldOf, liveOps, pushes, queueShown } from "../../../app/shared/session/queued";
import { turnState } from "../../../app/shared/session/turn";
import { modelScope } from "../../../app/shared/session/model";
import { sends } from "../../../app/shared/session/sent";
import { compactionWords } from "../../../app/shared/words";
import { COMPOSER_WORDS as W, forgetQueued, messageTo, nightPlaceholder, sendTo, stuckWords, useStuck } from "../../../app/shared/session/composer";
import { signed } from "../act/act";
import { sendOn, shownStream } from "../link";
import { lists, thread } from "../mac/mac";
import { loadThreadSettings } from "../settings/state";
import { color, spacing, opacity, touch } from "../theme";
import { useLevel } from "../powers/Level";
import { useNight } from "../powers/Overnight";
import { backgroundArgs, NOT_CONNECTED, refusal, type Signing } from "../powers/powers";
import { isEscaped, shellLine } from "../../../app/shared/shell";
import { composerSample } from "../mac/sample";
import { ArrowUp, PlayTriangle, Stop } from "../../../app/ui/src/icons";
import { Shimmer } from "./motion";
import { haptic } from "../haptics";
import { Glass, useUnderSheet } from "../Glass";
import { type Command, Commands, Mentions, NEW_SESSION, OVERNIGHT, tools, useCommands, useMenu, usePlaced } from "./Menus";
import { useOwn } from "./own";
import { PlusButton, PlusSheet } from "./Plus";
import { useModelPill } from "./Model";
import { QueueCard } from "./Queue";
import { RailCard, useRail } from "./Rail";
import { Chips, type ComposerRow, Field, LostTo, type Named, named, type Op, partsOf, type Pulled, st, Tile, tilesOf, type To, useKeptGone, useLatest } from "./parts";
import { spliceAt, useMic } from "./Mic";
import { sendActions, toOf } from "./send";
import { type Attachment, chipInto, forMac, pasteClipboard, type Picked, withWords, wordsInto } from "./state";
import { warmHome } from "../sheets/Files";
import { AttachmentSheet } from "../thread/Attachment";
import { Problem } from "../thread/CardParts";
export function Composer({ id, onHeight, source = thread, placeholder: hint = W.placeholder, bar }: { id: string; source?: Pick<typeof thread, "subscribe" | "get">; placeholder?: string; bar?: number; onHeight?: (height: number) => void }) {
  const mac = forMac();
  const { run, unsaved, drafts, sends: sending, uncertain, chips: waitingChips, edits, files: fileStore } = mac;
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as ComposerRow | undefined;
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  // The Mac's thread settings, read again at each thread and sign-in, as the desktop reads them at each connect.
  useEffect(() => void (conn >= 0 && loadThreadSettings(run)), [id, conn]);
  // A sample screen draws as if connected: nothing it asks goes anywhere.
  const connected = conn >= 0 || composerSample !== null;
  const turn = useSyncExternalStore(source.subscribe, () => {
    const s = source.get()?.id === id ? source.get()?.session : null;
    return s?.after == null ? s?.turns.at(-1) : undefined;
  });
  const asked = useSyncExternalStore(source.subscribe, () => {
    const s = source.get()?.id === id ? source.get()?.session : null;
    const lastTurn = s?.turns.at(-1)?.id;
    return lastTurn !== undefined && (s?.items.some((item) => item.kind === "question" && item.turnId === lastTurn) ?? false);
  });
  const approvals = useSyncExternalStore(source.subscribe, () => (source.get()?.id === id ? source.get()?.session?.approvals : undefined));
  const questions = useSyncExternalStore(source.subscribe, () => (source.get()?.id === id ? source.get()?.session?.questions : undefined));
  const compactKey = useSyncExternalStore(source.subscribe, () => { const h = source.get()?.id === id ? source.get()?.session?.items.findLast((i) => i.kind === "compaction" && (i.progress === "running" || i.progress === "pending")) : undefined; return h ? (h.turnId ? `${h.turnId}:${h.id}` : h.id) : undefined; });
  const shellCmdsKey = useSyncExternalStore(source.subscribe, () => {
    const runningIds = row?.queue?.running;
    if (!runningIds?.length) return "";
    const s = source.get()?.id === id ? source.get()?.session : null;
    return runningIds.map((cmd) => {
      const ran = s?.items.find((each) => each.kind === "shell" && each.cmd === cmd);
      return `${cmd}\t${ran?.kind === "shell" ? ran.command : ""}`;
    }).join("\n");
  });
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const panel = useSyncExternalStore(waitingChips.chips.subscribe, () => waitingChips.of(id));
  const files = useSyncExternalStore(fileStore.owners.subscribe, () => fileStore.of(id));
  /** The tiles as they are now, and those that can go: not a failed one, nor a page pick's picture, on its pick's card and sent with it from the Mac (send.ts). */
  const notPicked = (chips: typeof panel) => (each: string) => !chips.some((chip) => chip.kind === "pick" && chip.pick.attachment === each);
  const tilesNow = () => fileStore.of(id).tiles;
  const readyNow = () => tilesNow().filter((each) => notPicked(waitingChips.of(id))(each) && fileStore.of(id).all.get(each)?.state === "ready");
  const fileTiles = files.tiles.filter(notPicked(panel));

  const [initial] = useState(() => drafts.draftOf(id) ?? EMPTY_DRAFT);
  const [words, setWords] = useState(() => plainText(initial.parts));
  const named$ = useRef<Named[]>(initial.parts.filter(named));
  const escaped$ = useRef(isEscaped(initial.parts));
  const words$ = useRef(words);
  const cursor = useRef(words.length);
  const { menu, setMenu, opened, setOpened, look: menuAt, splice } = useMenu(words$);
  // A reopened edit's To comes back with it, as the desktop's [D3050].
  const [to, setTo] = useState<To | null>(() => toOf(edits.get(id)?.to));
  const [toSending, setToSending] = useState(false);
  const toLost = useSyncExternalStore(mac.lostTo.store.subscribe, () => mac.lostTo.of(id));
  useEffect(() => {
    for (const lost of toLost) if (lost.queued && row?.queue?.items.some((each) => each.id === lost.cid)) mac.lostTo.put(id, lost.cid, null);
  }, [toLost, row?.queue?.items, id, mac]);
  const toRow = useSyncExternalStore(lists.subscribe, () => (to ? lists.get().rows.find((each) => each.id === to.id && each.worker?.parent === id) : undefined));
  const toWorker = to && { id: to.id, name: toRow?.title || to.name };
  const toGone = to !== null && !toRow;
  const worker = Boolean(row?.worker);
  const fieldParts = (w: string, chips = named$.current) => (escaped$.current ? ["", ...partsOf(w, chips)] : partsOf(w, chips));
  const partsNow = () => fieldParts(words$.current);
  /** What Send takes: the field, a listed command typed whole as its chip, the field's own chips untouched. */
  const sentParts = () => fieldParts(words$.current, own.chip(words$.current, [...tools(), ...(listed ?? []), ...extra], named$.current));
  const shell = !worker && !toWorker && shellLine(fieldParts(words)) !== null;
  const empty = isEmpty({ parts: shell ? [words.slice(1)] : fieldParts(words), attachmentIds: fileTiles.filter((each) => files.all.get(each)?.state !== "failed") });
  const keep = (parts: Draft["parts"]) => drafts.keepDraft(run, id, { parts, attachmentIds: [...tilesNow()] });
  const setField = (parts: Draft["parts"], save = true) => {
    escaped$.current = isEscaped(parts) || (escaped$.current && parts.includes(""));
    words$.current = plainText(parts);
    named$.current = parts.filter(named);
    cursor.current = words$.current.length;
    setWords(words$.current);
    setMenu(null);
    if (save) keep(parts);
  };

  const [ops, setOps] = useState<Op[]>([]);
  // Only whether a message or action of ours is in the thread now, its turns' and commands' too: a streaming delta never redraws the composer.
  const want = [...ops.map((op) => op.qid), ...(row?.queue?.items.map((each) => each.id) ?? []), ...going.map((each) => each.cid)];
  const deliveredKey = useSyncExternalStore(source.subscribe, () => heldKey(source.get()?.id === id ? (source.get()?.session ?? null) : null, want));
  const delivered = useMemo(() => heldOf(deliveredKey), [deliveredKey]);
  const [error, setError] = useState<string | null>(() => drafts.givenError(id));
  const [stopAsked, setStopping] = useState(false);
  // One power at a time, as its sheet was: a second tap before the Mac answers isn't a second command.
  const signing = useRef(false);
  const sign = ({ args, start, then }: Signing) => {
    if (signing.current) return;
    signing.current = true;
    start?.();
    void signed(args).then((reply) => {
      signing.current = false;
      then(reply);
    });
  };
  /** A power's refusal, shown on its own line: the queue's errors don't hide it. */
  const [powerError, setPowerError] = useState<string | null>(null);
  /** A file tile opened (an image's opens in its own viewer). */
  const [viewing, setViewing] = useState<Attachment | null>(null);
  const editing = { get: () => edits.get(id) ?? null, set: (pulled: Pulled) => void (pulled ? edits.set(id, pulled) : edits.delete(id)) };

  // A message pulled back to edit that this phone can't prove is its own (another device's, or from before a relaunch)
  // is never claimed: the queue card offers Put back instead.
  const kept = row?.queue?.editing;
  const foreign = kept && edits.get(id)?.qid !== kept.id ? kept : null;
  // After a restart the draft is Rust's alone: it comes back unless something was typed first. One given back while
  // the session was closed brings its tiles; its files' names are read from Rust's folder.
  useEffect(() => {
    fileStore.restore(id, tilesOf(initial));
    fileStore.load(id);
    void drafts.loadDraft(run, id).then((saved) => {
      if (!saved || !isEmpty({ parts: partsNow(), attachmentIds: [] })) return;
      setField(saved.parts, false);
      fileStore.restore(id, tilesOf(saved));
    });
  }, []);
  // The tiles changed: the draft keeps them.
  const shownTiles = useRef(files.tiles);
  useEffect(() => {
    if (shownTiles.current === files.tiles) return;
    shownTiles.current = files.tiles;
    keep(partsNow());
  }, [files.tiles]);
  // A message Rust gave back goes above what's typed since, never over it [D363].
  const givenRef = useRef({ partsNow, setField, tilesNow, fileStore });
  givenRef.current = { partsNow, setField, tilesNow, fileStore };
  useEffect(
    () =>
      drafts.onGiven(id, (back) => {
        const cur = givenRef.current;
        const typed = cur.partsNow();
        const parts = prependParts(back.parts, typed);
        cur.setField(parts, false);
        cur.fileStore.restore(id, tilesOf(back));
        if (back.error) setError(back.error);
        return { parts: escaped$.current ? cur.partsNow() : parts, attachmentIds: [...new Set([...tilesOf(back), ...cur.tilesNow()])] };
      }),
    [drafts, id],
  );
  useEffect(() => {
    if (!connected) return;
    waitingChips.load(id);
    fileStore.load(id, true);
    if (unsaved.delete(id)) drafts.resyncDraft(run, id);
  }, [conn]);
  useEffect(() => {
    if (connected) sending.handOver(run, id, going, conn);
  }, [connected, sending, run, id, going, conn]);
  useEffect(() => {
    for (const each of sends(going).filter((one) => delivered.has(one.cid))) uncertain.forget(id, each.cid);
  }, [going, delivered, uncertain, id]);

  const onItsWay = sends(going).some((each) => each.stuck === undefined);
  const { running, turning, busy, waits: resetWaits, resumable, stopping: stopShown } = turnState(turn, row, onItsWay);
  useEffect(() => {
    if (!busy && !resetWaits) setStopping(false);
  }, [busy, resetWaits]);
  const stopping = stopAsked || stopShown;
  const canSteer = row?.steer === true;
  const canStop = (busy || resetWaits) && connected && !worker;
  const night = useNight(id, row);
  const inProject = Boolean(row?.project) && !worker;
  const { listed, chats } = useCommands(id, running, opened);
  const own = useOwn(id, !worker, () => (setMenu(null), setPlusOpen(true)));
  const extra: Command[] = worker ? [] : [...own.rows, ...(inProject ? [NEW_SESSION] : []), OVERNIGHT];

  const liveSession = ops.length > 0 && source.get()?.id === id ? (source.get()?.session ?? null) : null;
  const live = liveOps(ops, row, liveSession);
  useEffect(() => {
    if (live.length === ops.length) return;
    ops.filter((op) => !live.includes(op)).forEach((op) => op.done?.());
    setOps(live);
  }, [live, ops]);
  const queueGoing = going.filter((each) => each.kind === "queue" && !each.removing);
  const lost = (qid: string) => queueGoing.find((each) => each.cid === qid);
  const { items, paused } = queueShown(row, lists.get().rows, delivered, live, queueGoing);
  const textOf = (qid: string) => row?.queue?.items.find((each) => each.id === qid)?.text ?? live.find((op) => op.qid === qid)?.text ?? "";
  const commands = (row?.queue?.running?.length ?? 0) > 0;
  const runningCommands = useMemo(
    () => (shellCmdsKey ? shellCmdsKey.split("\n").map((line) => { const [cmd, ...rest] = line.split("\t"); return { id: cmd!, line: rest.join("\t") }; }) : []),
    [shellCmdsKey],
  );

  /** Why Send waits now, in the desktop's words; none when it can go. */
  const waitsFor = () => {
    const now = fileStore.of(id);
    const tiles = now.tiles.flatMap((each) => now.all.get(each) ?? []);
    if (tiles.some((each) => each.state === "uploading")) return W.uploading;
    // Kept in the draft, not read from Rust's folder yet.
    if (tiles.length < now.tiles.length) return "Files loading…";
    const target = (toRow as typeof row) ?? row;
    if (tiles.some((each) => each.state === "ready" && each.mime.startsWith("image/")) && !mac.models.takesImages(target?.picked?.backend ?? target?.backend, target?.picked?.model ?? target?.model, modelScope(toRow?.id ?? id, target))) return W.noImages;
    return undefined;
  };
  const scope = { id, mac, row, live, connected, worker, to, toWorker, toSending, toGone, inProject, running, turning, canSteer, commands, paused, items, editing, lost, textOf, readyNow, tilesNow, partsNow, sentParts, fieldParts, setField, waitsFor, words$, setOps, setError, setPowerError, sign, setToSending, setTo, setStopping };
  const { act, steerQueued, edit, show, submit: submitAs, toAgain, toEdit, toDiscard, stop, resume, move, letGo } = sendActions(scope);
  const submit = (other: boolean) => {
    const reached = sendOn(connected);
    // Brigadier's own, typed and sent without picking it, runs its control: never the CLI's text [D54].
    if (!shell && !to && !toWorker && own.typed(partsNow(), setField)) return;
    (reached === connected ? submitAs : sendActions({ ...scope, connected: false }).submit)(other);
  };
  useKeptGone(id, row, letGo, show);
  const resuming = live.some((op) => op.kind === "resume");
  const stuck = useStuck(row?.queue?.items);
  const typed = (next: string) => {
    if (!next) escaped$.current = false;
    // Advance expected caret immediately because iOS fires onChangeText before onSelectionChange.
    const delta = next.length - words$.current.length;
    const nextCursor = Math.max(0, Math.min(next.length, cursor.current + delta));
    words$.current = next;
    cursor.current = nextCursor;
    setWords(next);
    const parts = partsNow();
    named$.current = parts.filter(named);
    keep(parts);
    lookAt(Math.max(0, nextCursor - (shell ? 1 : 0)));
  };
  // Left empty while a queued message was pulled back to edit, it goes back to its place; emptied only to type it again,
  // it stays that edit, under its id: put back at once, the agent could take the old words before the new ones [D49].
  const putBack = useRef(() => {});
  putBack.current = () => {
    const pulled = editing.get();
    if (!pulled || !isEmpty({ parts: partsNow(), attachmentIds: [] })) return;
    editing.set(null);
    act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot, shell: pulled.shell }, ["restore"]);
  };
  useEffect(() => () => putBack.current(), []);
  // The caret moved to the end of what putAt put in, held till the field reports it there or 300 ms pass: one already there never reports [D175].
  const [placed, setPlaced] = usePlaced();
  // The `/` or `@` the caret is just after, at a word's start, and what's typed after it.
  const lookAt = (at: number) => {
    // A command's field shows it without its `!`, and has no menus.
    cursor.current = at + (shell ? 1 : 0);
    if (at === placed) setPlaced(undefined);
    if (shell) return setMenu(null);
    menuAt(at);
  };
  /** The trigger and its query give way to `put` (a chip's label, and a space). */
  const replace = (put: string, chip?: Named) => {
    const done = splice(put, cursor.current);
    if (!done) return;
    if (chip) named$.current = [...named$.current, chip];
    if (!done.next) escaped$.current = false;
    words$.current = done.next;
    cursor.current = done.at;
    setWords(done.next);
    keep(partsNow());
  };
  const runCommand = (command: Command) => {
    replace("");
    void run(["command", id, command.label.slice(1)]).then((reply) => !reply.ok && setError(String(reply.error ?? `Couldn't run ${command.label}`)));
  };
  /** A `/` or + pick: /overnight turns it on or off, an instant command runs, any other goes in the text as its chip. */
  const pickCommand = (command: Command, put = (chip: Named) => replace(`${chip.label} `, chip)) => {
    if (command.id === OVERNIGHT.id) {
      replace("");
      return night.ask(night.now ? "off" : "on");
    }
    if (command.instant) return own.pick(command) ? replace("") : runCommand(command);
    put({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label });
  };
  /** A chip from the + menu where the caret last was, spaced off what's around it. */
  const insert = (chip: Named) => putAt(`${chip.label} `, chip);
  /** Words where the caret last was, a space before them where they'd touch a word; dictated ones too [D163]. */
  const putAt = (text: string, chip?: Named) => {
    const { next, caret } = spliceAt(words$.current, Math.min(cursor.current, words$.current.length), text);
    if (chip) named$.current = [...named$.current, chip];
    words$.current = next;
    cursor.current = caret;
    setPlaced(caret - (shell ? 1 : 0));
    setWords(words$.current);
    keep(partsNow());
  };

  // A chip the Mac browser picked for this composer.
  const into = useSyncExternalStore(chipInto.subscribe, chipInto.get);
  useEffect(() => {
    if (into?.id !== id) return;
    chipInto.set(null);
    insert(into.chip);
  }, [into]);

  // Words a card put in or took out: put above what's typed, taken out only where they still are.
  const given = useSyncExternalStore(wordsInto.subscribe, wordsInto.get);
  useEffect(() => {
    if (given?.id !== id) return;
    wordsInto.set(null);
    const next = withWords(partsNow(), given);
    if (next) setField(next);
  }, [given]);

  const waits = waitsFor();
  const add = (picked: Picked[]) => picked.forEach((each) => fileStore.attach(id, each, row?.picked?.backend ?? row?.backend));
  const camera = () => void pickCamera().then((got) => got && add(got), () => setError("Couldn't open the camera"));
  const photos = () => void pickPhotos().then((got) => got && add(got), () => setError("Couldn't open your photos"));
  const documents = () => void pickDocuments().then((got) => got && add(got), () => setError("Couldn't open Files"));

  const blank = empty && panel.every((chip) => chip.kind === "pick");
  const state = canStop && blank && !shell ? "stop" : !running && blank && resumable && !worker && !shell ? "resume" : "send";
  const tap = () => haptic.light();
  const press = () => (state === "stop" ? (haptic.warning(), stop()) : state === "resume" ? (haptic.light(), resume()) : (tap(), submit(false)));
  const steers = state === "send" && !shell && (toWorker !== null || (turning && canSteer));
  const hold = () => (steers ? (haptic.medium(), submit(true)) : press());
  // A block only held open takes a message as its next turn: Send, not Queue [D521].
  const verb = (turning || commands) && !blank ? W.queue : W.send;
  const held = connected || (!shell && !toWorker && !to) ? undefined : W.reconnecting;
  const gone = toGone ? `${to.name} is no longer on your computer` : undefined;
  const blocked = held ?? waits ?? gone ?? (toSending ? sendTo(toWorker?.name ?? "the worker") : undefined);
  const runs = state === "send" && shell;
  const tip = state === "stop" ? W.stop : state === "resume" ? W.resume : (blocked ?? (runs ? (turning || commands ? W.runAfter : W.runNow) : toWorker ? sendTo(toWorker.name) : verb));
  const off = (state === "send" && (blank || blocked !== undefined)) || (state === "stop" && stopping) || (state === "resume" && (resuming || !connected));
  const pulled = foreign && !live.some((op) => op.qid === foreign.id) ? { text: foreign.parts ? plainText(foreign.parts.parts) : foreign.text, onPutBack: () => act({ kind: "add", qid: foreign.id, text: foreign.text, slot: foreign.slot }, ["restore"]) } : null;
  const queue =
    items.length > 0 || runningCommands.length > 0 || pulled ? (
      <QueueCard
        key="queue"
        items={items}
        running={runningCommands}
        paused={paused}
        resuming={resuming || stopping || !connected}
        {...pushes(row, running, canSteer, commands)}
        canEdit={empty}
        error={(stuck ? stuckWords(String(stuck.error), Boolean(stuck.to), stuck.parts?.drawing !== undefined) : null) ?? (items.length > 0 ? error : null)}
        onResume={worker ? undefined : resume}
        onBackground={(command) => sign({ args: backgroundArgs(id, command.id), then: (reply) => setPowerError(reply.ok ? null : refusal(reply)) })}
        onSteer={(qid) => (tap(), steerQueued(qid))}
        onRemove={(qid) => (lost(qid) ? sending.discard(run, id, lost(qid)!) : act({ kind: "remove", qid }, ["remove", qid], undefined, forgetQueued(qid)))}
        onEdit={edit}
        onAddAgain={(qid) => void sending.again(run, id, lost(qid)!)}
        onToSession={(qid) => {
          const parts = row?.queue?.items.find((each) => each.id === qid)?.parts;
          act({ kind: "add", qid, text: textOf(qid) }, ["add", textOf(qid), "--qid", qid, ...(parts ? ["--parts", JSON.stringify(parts)] : [])]);
        }}
        onMove={move}
        pulled={pulled}
      />
    ) : null;
  const waitsObj = useMemo(() => (approvals || questions ? { approvals, questions } : null), [approvals, questions]);
  const { rail, cards, cap } = useRail({ id, session: waitsObj, night, connected, queue, bar });
  // A send given back while a card hides the field: why shows on the rail, first as the rail may scroll; its words wait under the card.
  const railed = cards && error && items.length === 0 ? [<Problem key="error" error={error} onDismiss={() => setError(null)} style={st.problem} />, ...rail] : rail;
  const look = shell ? st.shell : null;
  const level = useLevel(id, row);
  const [plusOpen, setPlusOpen] = useState(false);
  const shownError = useLatest([powerError, night.error, worker ? null : level.error, items.length === 0 ? error : null].map((each) => (each === NOT_CONNECTED ? null : each)));
  // Idle, as the Claude app's: one glass row, + · the field · mic (· Send); focused or holding anything, the card opens to tiles, the field, then its footer [D45].
  const [focused, setFocused] = useState(composerSample === "composer-model");
  const covered = !!cards && focused;
  useEffect(() => {
    if (covered) Keyboard.dismiss();
  }, [covered]);
  useImagePaste(focused, (picked) => add([picked]));
  const compact = !focused && !words && fileTiles.length === 0 && panel.length === 0 && !toWorker && !shownError && !row?.optimizing;
  // The + and its sheet: attachments, then the level, Overnight and the worker it goes to, then the `/` menu [D76].
  const plus = <PlusButton onPress={() => (setMenu(null), setOpened((times) => times + 1), warmHome(), setPlusOpen(true))} />;
  // Its sheet mounts outside the glass and the one-line look, so a blur never unmounts it mid-show.
  const model = useModelPill({ id, row, connected, open: composerSample === "composer-model" });
  const plusSheet = plusOpen ? (
    <PlusSheet
      onClose={() => setPlusOpen(false)}
      onCamera={camera}
      onPhotos={photos}
      onPhoto={(picked) => add([picked])}
      onFiles={documents}
      onPaste={() => void pasteClipboard(id, row?.picked?.backend ?? row?.backend).then((text) => text && wordsInto.set({ id, put: text }))}
      mac={id}
      level={worker ? null : level}
      night={worker ? null : { on: night.now !== null, disabled: !connected, toggle: () => night.ask(night.now ? "off" : "on") }}
      to={toWorker ? { id: toWorker.id, name: toWorker.name, busy: toSending, clear: () => setTo(null) } : null}
      listed={listed}
      chats={chats}
      onCommand={(command) => pickCommand(command, insert)}
      onChat={(chat) => insert({ kind: "mention", id: chat.id, type: "chat", label: chat.label })}
    />
  ) : worker ? null : (
    level.confirm
  );
  const voice = useMic({ run, onText: putAt, empty: blank, connected, onSend: blocked === undefined ? () => (tap(), submit(false)) : undefined, style: st.waits });
  const [mic, under] = [voice.mic, useUnderSheet()];
  // Nothing to send: the mic alone at the end, no greyed Send; Send comes with the words, the mic just left of it [D164].
  const send = state === "send" && blank ? null : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={tip}
      accessibilityHint={steers ? "Hold to steer it into the running turn" : undefined}
      accessibilityState={{ disabled: off }}
      disabled={off}
      onPress={press}
      onLongPress={hold}
      hitSlop={(touch - 36) / 2}
      style={({ pressed }) => [runs ? st.run : st.send, off ? { opacity: opacity.disabled } : pressed && { opacity: 0.8 }, under && { opacity: 0 }]}
    >
      {state === "stop" ? <Stop width={14} height={14} color={color.primaryFg} /> : state === "resume" ? <PlayTriangle width={14} height={14} color={color.primaryFg} /> : runs ? <Text style={st.runText}>{W.run}</Text> : <ArrowUp width={17} height={17} color={color.primaryFg} />}
    </Pressable>
  );
  const placeholder = shell ? W.shellPlaceholder : toWorker ? messageTo(toWorker.name) : (nightPlaceholder(night.now, busy, asked) ?? hint);
  return (
    <View onLayout={(e) => { const h = e.nativeEvent.layout.height; if (h) onHeight?.(h); }}>
      <SafeAreaView edges={{ bottom: "maximum" }} style={[st.column, cap]}>
        {/* Why Send waits: the desktop's tip for it, which a phone can't hover. */}
        {(waits ?? gone) && (!blank || gone) ? <Text style={st.waits}>{waits ?? gone}</Text> : null}
        {voice.notice}
        {toLost.map((lost) => <LostTo key={lost.cid} lost={lost} editable={empty} onEdit={toEdit} onAgain={toAgain} onDiscard={toDiscard} />)}
        {!cards && menu?.kind === "/" ? (
          <Commands key={menu.from} id={id} listed={listed} extra={extra} query={menu.query} onPick={pickCommand} onErase={() => (replace(menu.kind), setMenu({ ...menu, query: "" }))} />
        ) : !cards && menu?.kind === "@" ? (
          <Mentions
            key={menu.from} id={id} listed={listed}
            query={menu.query} onCommand={pickCommand} onErase={() => (replace(menu.kind), setMenu({ ...menu, query: "" }))}
            onPick={(item) => replace(`${item.label} `, { kind: "mention", id: item.id, type: item.type as Extract<Named, { kind: "mention" }>["type"], label: item.label })}
            onDirect={(target) => {
              // Message directly leaves no mention in the text: only the To: chip.
              replace("");
              setTo({ id: target.id, name: target.name ?? target.label });
            }}
          />
        ) : railed.length > 0 ? (
          <RailCard items={railed} cap={cap} />
        ) : null}
        {cards}
        {/* Kept, hidden, while a card has its place, so the draft stays. */}
        <Glass style={[st.card, compact && st.cardLine, look, cards ? { display: "none" } : null]}>
          {fileTiles.length > 0 ? (
            <View style={st.tiles}>
              {fileTiles.map((each) => {
                const file = files.all.get(each);
                return <Tile key={each} owner={id} file={file ?? { id: each, name: "Loading…", mime: "", state: "uploading" }} onOpen={() => setViewing(file ?? null)} onRemove={() => fileStore.remove(id, each)} />;
              })}
            </View>
          ) : null}
          {panel.length > 0 ? <Chips chips={panel} onRemove={(chip) => waitingChips.drop(id, [chip])} /> : null}
          {/* The field keeps its place in the tree either way, so opening the card never takes its focus. */}
          <View style={compact ? st.line : undefined}>
            {compact ? plus : null}
            <View style={compact ? st.grow : undefined}>
              <Field words={words} chips={named$.current} shell={shell} placeholder={placeholder} compact={compact} dim={voice.up} caret={placed} onChange={typed} onCursor={lookAt} onFocus={(on) => (setFocused(on), !on && putBack.current())} />
            </View>
            {compact ? <>{mic}{send}{voice.row}</> : null}
          </View>
          {compact ? null : (
            <>
              {/* What's going on, over the footer, so the footer stays one row. */}
              <View style={st.notes}>
                {shell ? null : model.notes}
                {row?.optimizing ? <Shimmer style={st.status}>{compactionWords("running", compactKey)}</Shimmer> : shownError ? <Text style={[st.status, { color: color.destructive }]} numberOfLines={2}>{shownError}</Text> : null}
              </View>
              <View style={st.footer}>
                {shell ? <Text style={st.shellWords} numberOfLines={1}>{W.shell}</Text> : <>{plus}{model.pill}</>}
                <View style={st.end}>{mic}{send}</View>
                {voice.row}
              </View>
            </>
          )}
        </Glass>
        {viewing ? <AttachmentSheet owner={id} file={viewing} onClose={() => setViewing(null)} /> : null}
        {plusSheet}
        {model.sheet}
      </SafeAreaView>
    </View>
  );
}
