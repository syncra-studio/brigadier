// The composer under a session's thread, as the desktop's session/composer.tsx and composer/composer.tsx lay it out
// and wire it [D183, D188, D363, D2108]: the rail (the night, Before you go, the queue) tucked under one card, which holds
// the tiles, the field and the footer (+, the model, then status, the mic and Send; the level, Overnight and To ‹worker›
// in +'s sheet [D76]). Send,
// or while a turn runs Queue or Steer as the Mac is set (held, Send does the other, where the agent can steer); Stop and Resume; messages on their way with Try
// again and Discard, nothing sent again by itself; this phone's own draft kept on the Mac; `/`, `@` and +; `!` commands,
// Run in background, the level, Overnight and /new, each signed with no prompt [D57, phone-polish D20].
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { type HostInstance, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { type Draft, EMPTY_DRAFT, isEmpty, plainText } from "../../../app/shared/draft";
import { inThread, liveOps, pushes, queueShown } from "../../../app/shared/session/queued";
import { turnState } from "../../../app/shared/session/turn";
import { modelScope } from "../../../app/shared/session/model";
import { sends } from "../../../app/shared/session/sent";
import { COMPACTION } from "../../../app/shared/words";
import { COMPOSER_WORDS as W, forgetQueued, messageTo, nightPlaceholder, sendTo, stuckWords, useStuck } from "../../../app/shared/session/composer";
import { signed } from "../act/act";
import { shownStream } from "../link";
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
import * as Haptics from "expo-haptics";
import { Glass, useUnderSheet } from "../Glass";
import { type Command, Commands, Mentions, NEW_SESSION, OVERNIGHT, tools, useCommands } from "./Menus";
import { useOwn } from "./own";
import { PlusButton, PlusSheet } from "./Plus";
import { ModelPill } from "./Model";
import { QueueCard } from "./Queue";
import { useRail } from "./Rail";
import { ChipTile, type ComposerRow, Field, LostTo, type Named, named, NightSky, type Op, partsOf, type Pulled, st, Tile, tilesOf, type To, useKeptGone, useLatest } from "./parts";
import { spliceAt, useMic } from "./Mic";
import { sendActions } from "./send";
import { type Attachment, chipInto, forMac, pasteClipboard, type Picked, withWords, wordsInto } from "./state";
import { warmHome } from "../sheets/Files";
import { AttachmentSheet } from "../thread/Attachment";
import { withSheetHold } from "../sheets/Sheet";
export function Composer({ id, onHeight }: { id: string; onHeight?: (height: number) => void }) {
  const mac = forMac();
  const { run, unsaved, drafts, sends: sending, uncertain, chips: waitingChips, edits, files: fileStore } = mac;
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as ComposerRow | undefined;
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  // The Mac's thread settings, read again at each thread and sign-in, as the desktop reads them at each connect.
  useEffect(() => void (conn >= 0 && loadThreadSettings(run)), [id, conn]);
  // A sample screen draws as if connected: nothing it asks goes anywhere.
  const connected = conn >= 0 || composerSample !== null;
  const session = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session : null) ?? null);
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const panel = useSyncExternalStore(waitingChips.chips.subscribe, () => waitingChips.of(id));
  const files = useSyncExternalStore(fileStore.owners.subscribe, () => fileStore.of(id));
  /** The tiles as they are now, and those that can go: not a failed one, nor a page pick's picture, on its pick's card and sent with it from the Mac (send.ts). */
  const notPicked = (chips: typeof panel) => (each: string) => !chips.some((chip) => chip.kind === "pick" && chip.pick.attachment === each);
  const tilesNow = () => fileStore.of(id).tiles;
  const readyNow = () => tilesNow().filter((each) => notPicked(waitingChips.of(id))(each) && fileStore.of(id).all.get(each)?.state === "ready");
  const fileTiles = files.tiles.filter(notPicked(panel));

  // The field: its words, and the chips put in them, each shown as its label.
  const [initial] = useState(() => drafts.draftOf(id) ?? EMPTY_DRAFT);
  const [words, setWords] = useState(() => plainText(initial.parts));
  const named$ = useRef<Named[]>(initial.parts.filter(named));
  // Words the desktop escaped (`!` typed as text): a message, never a command, till the field is emptied.
  const escaped$ = useRef(isEscaped(initial.parts));
  const words$ = useRef(words);
  const cursor = useRef(words.length);
  const [menu, setMenu] = useState<{ kind: "/" | "@"; query: string; from: number } | null>(null);
  /** The menus opened, each asking for the commands again. */
  const [opened, setOpened] = useState(0);
  /** The To: the worker the next message goes to alone (@ › Message directly); leaving the session takes it away. */
  // Kept apart from its row: a worker gone from the list keeps its To:, and Send waits till the user changes it.
  const [to, setTo] = useState<To | null>(null);
  const [toSending, setToSending] = useState(false);
  /** Messages to workers whose reply was lost: they may have gone, so each is kept with its command, tried again as itself. */
  const toLost = useSyncExternalStore(mac.lostTo.store.subscribe, () => mac.lostTo.of(id));
  // One through the queue that's in Rust's queue now went: settled.
  useEffect(() => {
    for (const lost of toLost) if (lost.queued && row?.queue?.items.some((each) => each.id === lost.cid)) mac.lostTo.put(id, lost.cid, null);
  });
  const toRow = useSyncExternalStore(lists.subscribe, () => (to ? lists.get().rows.find((each) => each.id === to.id && each.worker?.parent === id) : undefined));
  const toWorker = to && { id: to.id, name: toRow?.title || to.name };
  const toGone = to !== null && !toRow;
  const worker = Boolean(row?.worker);
  // Escaped, the field keeps its empty first part, a chip in it too, so the saved draft stays a message.
  const fieldParts = (w: string) => (escaped$.current ? ["", ...partsOf(w, named$.current)] : partsOf(w, named$.current));
  const partsNow = () => fieldParts(words$.current);
  // A `!` first makes the field a shell command, shown without its `!` [D316]: never a worker's, nor with a To:.
  const shell = !worker && !toWorker && shellLine(fieldParts(words)) !== null;
  const empty = isEmpty({ parts: shell ? [words.slice(1)] : fieldParts(words), attachmentIds: fileTiles.filter((each) => files.all.get(each)?.state !== "failed") });
  /** Keeps what the field holds, its files' ids too, as this phone's draft on the Mac. */
  const keep = (parts: Draft["parts"]) => drafts.keepDraft(run, id, { parts, attachmentIds: [...tilesNow()] });
  /** Puts `parts` in the field; `save`, kept as the draft too, as a change typed is. */
  const setField = (parts: Draft["parts"], save = true) => {
    // One given back above an escaped draft keeps its escape: its empty part is still in there.
    escaped$.current = isEscaped(parts) || (escaped$.current && parts.includes(""));
    words$.current = plainText(parts);
    named$.current = parts.filter(named);
    cursor.current = words$.current.length;
    setWords(words$.current);
    setMenu(null);
    if (save) keep(parts);
  };

  const [ops, setOps] = useState<Op[]>([]);
  const [error, setError] = useState<string | null>(() => drafts.givenError(id));
  const [stopping, setStopping] = useState(false);
  // One power at a time, as its sheet was: a second tap before the Mac answers isn't a second command.
  const signing = useRef(false);
  const sign = ({ args, then }: Signing) => {
    if (signing.current) return;
    signing.current = true;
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
  useEffect(() =>
    drafts.onGiven(id, (back) => {
      const typed = partsNow();
      const parts = isEmpty({ parts: typed, attachmentIds: [] }) ? back.parts : [...back.parts, "\n\n", ...typed];
      setField(parts, false);
      fileStore.restore(id, tilesOf(back));
      if (back.error) setError(back.error);
      // Kept escaped, its empty part first again.
      return { parts: escaped$.current ? partsNow() : parts, attachmentIds: [...new Set([...tilesOf(back), ...tilesNow()])] };
    }),
  );
  // Each connection: what waits above the field, read again; messages Rust may not hold handed to it, a Delete told instead (the desktop's sent.tsx `useHanding`).
  useEffect(() => {
    if (!connected) return;
    waitingChips.load(id);
    // The files are read again: one Rust's folder lost shows failed.
    fileStore.load(id, true);
    // A save or read refused while away goes now, stale if it missed a give-back.
    if (unsaved.delete(id)) drafts.resyncDraft(run, id);
  }, [conn]);
  useEffect(() => {
    if (connected) sending.handOver(run, id, going, conn);
  });
  // In the thread now: it leaves the messages on their way, and the queue [D30].
  const delivered = inThread(session);
  useEffect(() => {
    for (const each of sends(going).filter((one) => delivered.has(one.cid))) uncertain.forget(id, each.cid);
  });

  // The turn as the thread shows it, Rust's row until the thread is this session's (the desktop's session/turn.ts).
  const turn = session?.after == null ? session?.turns.at(-1) : undefined;
  const onItsWay = sends(going).some((each) => each.stuck === undefined);
  const { running, busy, waits: resetWaits, resumable } = turnState(turn, row, onItsWay);
  // A Stop that ended a reset wait ends with the wait, as one that ended a turn does with the turn.
  useEffect(() => {
    if (!busy && !resetWaits) setStopping(false);
  }, [busy, resetWaits]);
  const canSteer = row?.steer === true;
  // A worker's own tab has no Stop or Resume, no level, Overnight, /new or `!` [D293].
  const canStop = (busy || resetWaits) && connected && !worker;
  const night = useNight(id, row);
  // Its turn's last questions are in the thread already, waiting or answered.
  const lastTurn = session?.turns.at(-1)?.id;
  const asked = lastTurn !== undefined && (session?.items.some((item) => item.kind === "question" && item.turnId === lastTurn) ?? false);
  const inProject = Boolean(row?.project) && !worker;
  const { listed, chats } = useCommands(id, running, opened);
  const own = useOwn(id, !worker, () => (setMenu(null), setPlusOpen(true)));
  const extra: Command[] = worker ? [] : [...own.rows, ...(inProject ? [NEW_SESSION] : []), OVERNIGHT];

  // Rust's queue, with this phone's actions on it shown at once and its adds Rust may not hold.
  const live = liveOps(ops, row, session);
  useEffect(() => {
    if (live.length === ops.length) return;
    ops.filter((op) => !live.includes(op)).forEach((op) => op.done?.());
    setOps(live);
  });
  const queueGoing = going.filter((each) => each.kind === "queue" && !each.removing);
  const lost = (qid: string) => queueGoing.find((each) => each.cid === qid);
  const { items, paused } = queueShown(row, lists.get().rows, delivered, live, queueGoing);
  const textOf = (qid: string) => row?.queue?.items.find((each) => each.id === qid)?.text ?? live.find((op) => op.qid === qid)?.text ?? "";
  const commands = (row?.queue?.running?.length ?? 0) > 0;
  const runningCommands = (row?.queue?.running ?? []).map((cmd) => {
    const ran = session?.items.find((each) => each.kind === "shell" && each.cmd === cmd);
    return { id: cmd, line: ran?.kind === "shell" ? ran.command : "" };
  });

  /** Why Send waits now, in the desktop's words; none when it can go. */
  const waitsFor = () => {
    const now = fileStore.of(id);
    const tiles = now.tiles.flatMap((each) => now.all.get(each) ?? []);
    if (tiles.some((each) => each.state === "uploading")) return W.uploading;
    // Kept in the draft, not read from Rust's folder yet.
    if (tiles.length < now.tiles.length) return "Files loading…";
    const target = (toRow as typeof row) ?? row;
    if (tiles.some((each) => each.state === "ready" && each.mime.startsWith("image/")) && !mac.models.takesImages(target?.backend, target?.model, modelScope(toRow?.id ?? id, target))) return W.noImages;
    return undefined;
  };
  const { act, steerQueued, edit, show, submit: submitAs, toAgain, toEdit, toDiscard, stop, resume, move, letGo } = sendActions({ id, mac, row, live, connected, worker, to, toWorker, toSending, toGone, inProject, running, canSteer, commands, paused, items, editing, lost, textOf, readyNow, tilesNow, partsNow, fieldParts, setField, waitsFor, words$, setOps, setError, setPowerError, sign, setToSending, setTo, setStopping });
  // Brigadier's own, typed and sent without picking it, runs its control: never the CLI's text [D54].
  const submit = (other: boolean) => void (shell || to || toWorker || !own.typed(partsNow(), setField) ? (own.chip(words$.current, [...tools(), ...(listed ?? []), ...extra], named$), submitAs(other)) : undefined);
  useKeptGone(id, row, letGo, show);
  const resuming = live.some((op) => op.kind === "resume");
  const stuck = useStuck(id, row?.queue?.items);
  /** Typed: kept as the draft. */
  const typed = (next: string) => {
    if (!next) escaped$.current = false;
    words$.current = next;
    setWords(next);
    const parts = partsNow();
    named$.current = parts.filter(named);
    keep(parts);
  };
  // Left empty while a queued message was pulled back to edit, it goes back to its place; emptied only to type it again,
  // it stays that edit, under its id: put back at once, the agent could take the old words before the new ones [D49].
  const putBack = useRef(() => {});
  putBack.current = () => {
    const pulled = editing.get();
    if (!pulled || !isEmpty({ parts: partsNow(), attachmentIds: [] })) return;
    editing.set(null);
    act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot }, ["restore"]);
  };
  useEffect(() => () => putBack.current(), []);
  // The caret moved to the end of what putAt put in, held till the field reports it there or 300 ms pass: one already there never reports [D175].
  const [placed, setPlaced] = useState<number>();
  useEffect(() => { if (placed === undefined) return; const done = setTimeout(() => setPlaced(undefined), 300); return () => clearTimeout(done); }, [placed]);
  // The `/` or `@` the caret is just after, at a word's start, and what's typed after it.
  const lookAt = (at: number) => {
    // A command's field shows it without its `!`, and has no menus.
    cursor.current = at + (shell ? 1 : 0);
    if (at === placed) setPlaced(undefined);
    if (shell) return setMenu(null);
    const hit = /(^|\s)([@/])([^\s@/]*)$/.exec(words$.current.slice(0, at));
    // A `/` menu opening asks for the commands again: Settings › Plugins may have changed since.
    if (hit?.[2] === "/" && menu?.kind !== "/") setOpened((times) => times + 1);
    setMenu(hit ? { kind: hit[2] as "/" | "@", query: hit[3], from: at - hit[3].length - 1 } : null);
  };
  /** The trigger and its query give way to `put` (a chip's label, and a space). */
  const replace = (put: string, chip?: Named) => {
    if (!menu) return;
    const now = words$.current;
    const next = now.slice(0, menu.from) + put + now.slice(cursor.current);
    if (chip) named$.current = [...named$.current, chip];
    if (!next) escaped$.current = false;
    words$.current = next;
    cursor.current = menu.from + put.length;
    setWords(next);
    setMenu(null);
    keep(partsNow());
  };
  const runCommand = (command: Command) => {
    replace("");
    void run(["command", id, command.label.slice(1)]).then((reply) => !reply.ok && setError(String(reply.error ?? `Couldn't run ${command.label}`)));
  };
  /** A `/` or + pick: /overnight turns it on or off, an instant command runs, any other goes in the text as its chip. */
  const pickCommand = (command: Command, put: (chip: Named) => void) => {
    if (command.id === OVERNIGHT.id) {
      replace("");
      return night.ask(night.now ? "off" : "on");
    }
    if (command.instant) return own.pick(command) ? replace("") : runCommand(command);
    put({ kind: "command", id: command.id, type: command.kind, label: command.label });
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
  const add = (picked: Picked[]) => picked.forEach((each) => fileStore.attach(id, each, row?.backend));
  const photos = () => {
    void withSheetHold(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible })).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.fileName || `Image.${each.mimeType?.split("/")[1] ?? "jpg"}`, mime: each.mimeType, size: each.fileSize }))), () => setError("Couldn't open your photos"));
  };
  const documents = () => {
    void withSheetHold(() => DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.name, mime: each.mimeType, size: each.size }))), () => setError("Couldn't open Files"));
  };

  // Nothing to send: no words, no files, and nothing waiting above the field but page picks, which only the Mac sends (send.ts).
  const blank = empty && panel.every((chip) => chip.kind === "pick");
  const state = canStop && blank && !shell ? "stop" : !running && blank && resumable && !worker && !shell ? "resume" : "send";
  /** The light tap Send, Queue and Steer give as they go. */
  const tap = () => void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const press = () => (state === "stop" ? (void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning), stop()) : state === "resume" ? resume() : (tap(), submit(false)));
  // Held, Send steers, into the running turn or a To: worker's; always set, so the release after a long press isn't
  // also a tap (a steer turns the button into Stop meanwhile).
  const steers = state === "send" && !shell && (toWorker !== null || (running && canSteer));
  const hold = () => (steers ? (tap(), submit(true)) : press());
  const verb = running && !blank ? W.queue : W.send;
  // Why Send waits, in the desktop's words: offline it says so, as it does, but for a message to this session, which is
  // kept and delivered in turn once its computer is back [D98].
  const held = connected || (!shell && !toWorker && !to) ? undefined : W.reconnecting;
  const gone = toGone ? `${to.name} is no longer on your computer` : undefined;
  const blocked = held ?? waits ?? gone ?? (toSending ? sendTo(toWorker?.name ?? "the worker") : undefined);
  const runs = state === "send" && shell;
  const tip = state === "stop" ? W.stop : state === "resume" ? W.resume : (blocked ?? (runs ? (running || commands ? W.runAfter : W.runNow) : toWorker ? sendTo(toWorker.name) : verb));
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
        error={(stuck ? stuckWords(String(stuck.error), Boolean(stuck.to), stuck.parts?.a2ui !== undefined) : null) ?? (items.length > 0 ? error : null)}
        onResume={worker ? undefined : resume}
        onBackground={(command) => sign({ args: backgroundArgs(id, command.id), then: (reply) => setPowerError(reply.ok ? null : refusal(reply)) })}
        onSteer={(qid) => (tap(), steerQueued(qid))}
        onRemove={(qid) => (lost(qid) ? sending.discard(run, id, lost(qid)!) : (forgetQueued(id, row?.queue?.items, qid), act({ kind: "remove", qid }, ["remove", qid])))}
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
  // The rail's items, in the desktop's order, each after the first ruled off from the one above; a question or an approval in the card's place.
  const { rail, cards, cap } = useRail({ id, session, night, connected, asked, queue, style: st.card });
  // The night's look, but not on a command [D316].
  const look = shell ? st.shell : night.now ? st.night : null;
  const level = useLevel(id, row);
  const [plusOpen, setPlusOpen] = useState(false);
  const shownError = useLatest([powerError, night.error, worker ? null : level.error, items.length === 0 ? error : null].map((each) => (each === NOT_CONNECTED ? null : each)));
  // Idle, as the Claude app's: one glass row, + · the field · mic (· Send); focused or holding anything, the card opens to tiles, the field, then its footer [D45].
  const [focused, setFocused] = useState(composerSample === "composer-model");
  const compact = !focused && !words && fileTiles.length === 0 && panel.length === 0 && !toWorker && !shownError && !row?.optimizing;
  // The + and its sheet: attachments, then the level, Overnight and the worker it goes to, then the `/` menu [D76].
  const plus = <PlusButton onPress={() => (setMenu(null), setOpened((times) => times + 1), warmHome(), setPlusOpen(true))} />;
  const plusSheet = plusOpen ? (
    <PlusSheet
      onClose={() => setPlusOpen(false)}
      onPhotos={photos}
      onPhoto={(picked) => add([picked])}
      onFiles={documents}
      onPaste={() => void pasteClipboard(id, row?.backend).then((text) => text && wordsInto.set({ id, put: text }))}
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
  const placeholder = shell ? W.shellPlaceholder : toWorker ? messageTo(toWorker.name) : (nightPlaceholder(night.now, busy, asked) ?? W.placeholder);
  const root = useRef<HostInstance>(null);
  useLayoutEffect(() => { const height = root.current?.offsetHeight; if (height) onHeight?.(height); });
  return (
    <View ref={root}>
      <SafeAreaView edges={{ bottom: "maximum" }} style={[st.column, cap]}>
        {toLost.map((lost) => <LostTo key={lost.cid} lost={lost} editable={empty} onEdit={toEdit} onAgain={toAgain} onDiscard={toDiscard} />)}
        {menu?.kind === "/" ? (
          <Commands listed={listed} extra={extra} query={menu.query} onPick={(command) => pickCommand(command, (chip) => replace(`${chip.label} `, chip))} />
        ) : menu?.kind === "@" ? (
          <Mentions
            id={id}
            query={menu.query}
            onPick={(item) => replace(`${item.label} `, { kind: "mention", id: item.id, type: item.type as Extract<Named, { kind: "mention" }>["type"], label: item.label })}
            onDirect={(target) => {
              // Message directly leaves no mention in the text: only the To: chip.
              replace("");
              setTo({ id: target.id, name: target.name ?? target.label });
            }}
          />
        ) : rail.length > 0 ? (
          <Glass style={st.rail}>{rail.map((item, at) => <View key={at} style={at > 0 && st.ruled}>{item}</View>)}</Glass>
        ) : null}
        {cards}
        {/* Kept, hidden, while a card has its place, so the draft stays. */}
        <Glass style={[st.card, compact && st.cardLine, look, cards ? { display: "none" } : null]}>
          {look === st.night ? <NightSky /> : null}
          {fileTiles.length > 0 ? (
            <View style={st.tiles}>
              {fileTiles.map((each) => {
                const file = files.all.get(each);
                return <Tile key={each} owner={id} file={file ?? { id: each, name: "Loading…", mime: "", state: "uploading" }} onOpen={() => setViewing(file ?? null)} onRemove={() => fileStore.remove(id, each)} />;
              })}
            </View>
          ) : null}
          {panel.length > 0 ? <View style={st.tiles}>{panel.map((chip) => <ChipTile key={chip.id} chip={chip} onRemove={() => waitingChips.drop(id, [chip.id])} />)}</View> : null}
          {/* The field keeps its place in the tree either way, so opening the card never takes its focus. */}
          <View style={compact ? st.line : undefined}>
            {compact ? plus : null}
            <View style={compact ? st.grow : undefined}>
              <Field words={words} chips={named$.current} shell={shell} placeholder={placeholder} night={night.now !== null} compact={compact} dim={voice.up} caret={placed} onChange={typed} onCursor={lookAt} onFocus={(on) => (setFocused(on), !on && putBack.current())} />
            </View>
            {compact ? <>{mic}{send}{voice.row}</> : null}
          </View>
          {compact ? null : (
            <View style={st.footer}>
              {shell ? (
                <Text style={st.shellWords} numberOfLines={1}>{W.shell}</Text>
              ) : (
                <>
                  {plus}
                  <ModelPill id={id} row={row} connected={connected} open={composerSample === "composer-model"} />
                </>
              )}
              {/* The end's parts wrap under the tools as one, short of room. */}
              <View style={st.end}>
                {row?.optimizing ? <Shimmer style={st.status}>{COMPACTION.running}</Shimmer> : shownError ? <Text style={[st.status, { color: color.destructive }]} numberOfLines={2}>{shownError}</Text> : null}
                {mic}
                {send}
              </View>
              {voice.row}
            </View>
          )}
        </Glass>
        {/* Why Send waits: the desktop's tip for it, which a phone can't hover. */}
        {(waits ?? gone) && (!blank || gone) ? <Text style={st.waits}>{waits ?? gone}</Text> : null}
        {voice.notice}
        {viewing ? <AttachmentSheet owner={id} file={viewing} onClose={() => setViewing(null)} /> : null}
        {plusSheet}
      </SafeAreaView>
    </View>
  );
}
