// The composer under a session's thread, as the desktop's session/composer.tsx and composer/composer.tsx lay it out
// and wire it [D183, D188, D363, D2108]: the rail (the night, Before you go, the queue) tucked under one card, which holds
// the tiles, the field and the footer (+, the level pill, Overnight, To ‹worker›, then status, the model and Send). Send,
// or while a turn runs Queue or Steer as the Mac is set (held, Send does the other, where the agent can steer); Stop and Resume; messages on their way with Try
// again and Discard, nothing sent again by itself; this phone's own draft kept on the Mac; `/`, `@` and +; `!` commands,
// Run in background, the level pill, Overnight and /new, each signed with Face ID [D57].
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { KeyboardAvoidingView, Pressable, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { useHeaderHeight } from "@react-navigation/elements";
import { type Draft, EMPTY_DRAFT, isEmpty, plainText, swapWords } from "../../../app/shared/draft";
import { inThread, JUDGED_HOLD_MS, judgedGone, liveOps, queueShown } from "../../../app/shared/session/queued";
import { turnState } from "../../../app/shared/session/turn";
import { sends } from "../../../app/shared/session/sent";
import type { Frame } from "../../../app/shared/client";
import { COMPACTION } from "../../../app/shared/words";
import { COMPOSER_WORDS as W, messageTo, NIGHT_WORDS, nightPlaceholder, sendTo, stuckWords } from "../../../app/shared/session/composer";
import { Confirm } from "../act/Confirm";
import { streamNow } from "../link";
import { lists, thread } from "../mac/mac";
import { followUp, loadFollowUp } from "../settings/state";
import { color, spacing, opacity, touch } from "../theme";
import { LevelPill } from "../powers/Level";
import { NightReady, OvernightPill, OvernightStrip, StartNight, useNight } from "../powers/Overnight";
import { backgroundPower, type Power, refusal } from "../powers/powers";
import { isEscaped, shellLine } from "../../../app/shared/shell";
import { ImageSigns } from "../powers/View";
import { composerSample } from "../mac/sample";
import { ArrowUp, PlayTriangle, Plus, Stop } from "../../../app/ui/src/icons";
import { WorkerGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { Shimmer } from "./motion";
import { type Command, Commands, Mentions, NEW_SESSION, OVERNIGHT, PlusMenu, useCommands } from "./Menus";
import { ModelPill } from "./Model";
import { Pill, PillDivider } from "./Pill";
import { QueueCard } from "./Queue";
import { ChipTile, type ComposerRow, Field, Link, type Named, named, NightSky, OnItsWay, type Op, partsOf, type Pulled, st, Tile, tilesOf, type To, useLatest, Viewer } from "./parts";
import { sendActions } from "./send";
import { type Attachment, chipInto, forMac, type Picked, wordsInto } from "./state";
import { sheet } from "../sheets/Sheets";
import { isMac } from "../pair/pair";
import { macWord } from "../../../app/shared/files";

export function Composer({ id }: { id: string }) {
  const mac = forMac();
  const header = useHeaderHeight();
  const { run, unsaved, drafts, sends: sending, uncertain, chips: waitingChips, edits, files: fileStore } = mac;
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as ComposerRow | undefined;
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? streamNow() : -1));
  const follow = useSyncExternalStore(followUp.subscribe, followUp.get);
  // The Mac's Queue or Steer, read again at each thread and sign-in, as the desktop reads it at each connect.
  useEffect(() => void (conn >= 0 && loadFollowUp(run)), [id, conn]);
  // A sample screen draws as if connected: nothing it asks goes anywhere.
  const connected = conn >= 0 || composerSample !== null;
  const session = useSyncExternalStore(thread.subscribe, () => (thread.get()?.id === id ? thread.get()?.session : null) ?? null);
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const panel = useSyncExternalStore(waitingChips.chips.subscribe, () => waitingChips.of(id));
  const files = useSyncExternalStore(fileStore.owners.subscribe, () => fileStore.of(id));
  /** The tiles as they are now, and the ones that can go (a failed one is left out). */
  const tilesNow = () => fileStore.of(id).tiles;
  const readyNow = () => tilesNow().filter((each) => fileStore.of(id).all.get(each)?.state === "ready");

  // The field: its words, and the chips put in them, each shown as its label.
  const [initial] = useState(() => drafts.draftOf(id) ?? EMPTY_DRAFT);
  const [words, setWords] = useState(() => plainText(initial.parts));
  const named$ = useRef<Named[]>(initial.parts.filter(named));
  // Words the desktop escaped (`!` typed as text): a message, never a command, till the field is emptied.
  const escaped$ = useRef(isEscaped(initial.parts));
  const words$ = useRef(words);
  const cursor = useRef(words.length);
  const [menu, setMenu] = useState<{ kind: "/" | "@"; query: string; from: number } | null>(null);
  /** The + menu is open; `opened` counts the menus opened, each asking for the commands again. */
  const [plus, setPlus] = useState(false);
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
  const empty = isEmpty({ parts: shell ? [words.slice(1)] : fieldParts(words), attachmentIds: files.tiles.filter((each) => files.all.get(each)?.state !== "failed") });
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
    setPlus(false);
    if (save) keep(parts);
  };

  const [ops, setOps] = useState<Op[]>([]);
  const [error, setError] = useState<string | null>(() => drafts.givenError(id));
  const [stopping, setStopping] = useState(false);
  /** The Face ID sheet for a `!` command or Run in background, and what its reply does. */
  const [power, setPower] = useState<(Power & { then: (reply: Frame) => void }) | null>(null);
  /** A power's refusal, shown on its own line: the queue's errors don't hide it. */
  const [powerError, setPowerError] = useState<string | null>(null);
  /** An image tile opened whole. */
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
  const { running, busy, resumable } = turnState(turn, row, onItsWay);
  useEffect(() => {
    if (!busy) setStopping(false);
  }, [busy]);
  const canSteer = row?.steer === true;
  // A worker's own tab has no Stop or Resume, no level, Overnight, /new or `!` [D293].
  const canStop = busy && connected && !worker;
  const night = useNight(id, row);
  // Its turn's last questions are in the thread already, waiting or answered.
  const lastTurn = session?.turns.at(-1)?.id;
  const asked = lastTurn !== undefined && (session?.items.some((item) => item.kind === "question" && item.turnId === lastTurn) ?? false);
  const inProject = Boolean(row?.project) && !worker;
  const { listed, chats } = useCommands(id, running, opened);
  const extra: Command[] = worker ? [] : [...(inProject ? [NEW_SESSION] : []), OVERNIGHT];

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
  // One the judge steered may leave Rust's queue before the thread has it: held in its place, before the paint.
  const shownLast = useRef(items);
  useLayoutEffect(() => {
    const gone = judgedGone(shownLast.current, row, session, live);
    shownLast.current = items;
    if (gone.length === 0) return;
    setOps((now) => [...now, ...gone]);
    // One that never reaches the thread was deleted from another client: its row isn't left for the turn.
    setTimeout(() => setOps((now) => now.filter((op) => !gone.some((each) => each.key === op.key))), JUDGED_HOLD_MS);
  });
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
    if (tiles.some((each) => each.state === "ready" && each.mime.startsWith("image/")) && !mac.models.takesImages(((toRow as typeof row) ?? row)?.backend, ((toRow as typeof row) ?? row)?.model)) return W.noImages;
    return undefined;
  };
  const { act, steerQueued, edit, submit, toAgain, toEdit, toDiscard, stop, resume, move } = sendActions({ id, mac, row, live, connected, worker, to, toWorker, toSending, toGone, inProject, running, canSteer, commands, paused, items, editing, lost, textOf, readyNow, tilesNow, partsNow, fieldParts, setField, waitsFor, words$, setOps, setError, setPowerError, setPower, setToSending, setTo, setStopping });
  const resuming = live.some((op) => op.kind === "resume");
  const stuck = row?.queue?.items.find((each) => each.error);

  /** Typed: kept as the draft; emptied while a queued message was pulled back, that message goes back to its place. */
  const typed = (next: string) => {
    if (!next) escaped$.current = false;
    words$.current = next;
    setWords(next);
    setPlus(false);
    const parts = partsNow();
    named$.current = parts.filter(named);
    keep(parts);
    const pulled = editing.get();
    if (pulled && isEmpty({ parts, attachmentIds: [] })) {
      editing.set(null);
      act({ kind: "add", qid: pulled.qid, text: pulled.text, slot: pulled.slot }, ["restore"]);
    }
  };
  // The `/` or `@` the caret is just after, at a word's start, and what's typed after it.
  const lookAt = (at: number) => {
    // A command's field shows it without its `!`, and has no menus.
    cursor.current = at + (shell ? 1 : 0);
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
    setPlus(false);
    void run(["command", id, command.label.slice(1)]).then((reply) => !reply.ok && setError(String(reply.error ?? `Couldn't run ${command.label}`)));
  };
  /** A `/` or + pick: /overnight turns it on or off, an instant command runs, any other goes in the text as its chip. */
  const pickCommand = (command: Command, put: (chip: Named) => void) => {
    if (command.id === OVERNIGHT.id) {
      replace("");
      setPlus(false);
      return night.ask(night.now ? "off" : "on");
    }
    if (command.instant) return runCommand(command);
    put({ kind: "command", id: command.id, type: command.kind, label: command.label });
  };
  /** A chip from the + menu where the caret last was, spaced off what's around it. */
  const insert = (chip: Named) => {
    const now = words$.current;
    const at = Math.min(cursor.current, now.length);
    const put = `${at > 0 && !/\s$/.test(now.slice(0, at)) ? " " : ""}${chip.label} `;
    named$.current = [...named$.current, chip];
    words$.current = now.slice(0, at) + put + now.slice(at);
    cursor.current = at + put.length;
    setWords(words$.current);
    setPlus(false);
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
    const typed = partsNow();
    if (given.take) {
      const swapped = swapWords(typed, given.take, "");
      if (swapped) setField(swapped);
    } else if (given.put) setField(isEmpty({ parts: typed, attachmentIds: [] }) ? [given.put] : [given.put, "\n\n", ...typed]);
  }, [given]);

  const waits = waitsFor();
  const add = (picked: Picked[]) => picked.forEach((each) => fileStore.attach(id, each, row?.backend));
  const photos = () => {
    setPlus(false);
    void ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.fileName || `Image.${each.mimeType?.split("/")[1] ?? "jpg"}`, mime: each.mimeType, size: each.fileSize }))), () => setError("Couldn't open your photos"));
  };
  const documents = () => {
    setPlus(false);
    void DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.name, mime: each.mimeType, size: each.size }))), () => setError("Couldn't open Files"));
  };

  // Nothing to send: no words, no files, and nothing waiting above the field.
  const blank = empty && panel.length === 0;
  const state = canStop && blank && !shell ? "stop" : !running && blank && resumable && !worker && !shell ? "resume" : "send";
  const press = () => (state === "stop" ? stop() : state === "resume" ? resume() : submit(false));
  // Held, Send steers, into the running turn or a To: worker's; always set, so the release after a long press isn't
  // also a tap (a steer turns the button into Stop meanwhile).
  const steers = state === "send" && !shell && (toWorker !== null || (running && canSteer));
  const hold = () => (steers ? submit(true) : press());
  const verb = running && !blank ? (follow === "steer" ? W.steer : W.queue) : W.send;
  // Why Send waits, in the desktop's words: offline it says so, as it does.
  const held = connected ? undefined : W.reconnecting;
  const gone = toGone ? `${to.name} is no longer on your ${macWord(isMac())}` : undefined;
  const blocked = held ?? waits ?? gone ?? (toSending ? sendTo(toWorker?.name ?? "the worker") : undefined);
  const runs = state === "send" && shell;
  const tip = state === "stop" ? W.stop : state === "resume" ? W.resume : (blocked ?? (runs ? (running || commands ? W.runAfter : W.runNow) : toWorker ? sendTo(toWorker.name) : verb));
  const off = (state === "send" && (blank || blocked !== undefined)) || (state === "stop" && stopping) || (state === "resume" && (resuming || !connected));
  // Rust's queue may show a send it queued instead before its answer comes: the queue's row, never both [D30].
  const shownSends = sends(going).filter((each) => !delivered.has(each.cid) && !row?.queue?.items.some((item) => item.id === each.cid));
  const pulled = foreign && !live.some((op) => op.qid === foreign.id) ? { text: foreign.parts ? plainText(foreign.parts.parts) : foreign.text, onPutBack: () => act({ kind: "add", qid: foreign.id, text: foreign.text, slot: foreign.slot }, ["restore"]) } : null;
  // The rail's items, in the desktop's order; each after the first ruled off from the one above.
  const rail = [
    night.now?.state === "night" ? <OvernightStrip key="night" night={night} connected={connected} /> : null,
    night.now?.state === "ready" ? <NightReady key="ready" night={night} connected={connected} /> : null,
    // Under the turn's last questions on the desktop; here they're in the thread, so it waits on the rail meanwhile.
    night.now?.state === "asking" && asked && session?.questions?.length ? <StartNight key="start" label={NIGHT_WORDS.startNow} night={night} connected={connected} /> : null,
    items.length > 0 || runningCommands.length > 0 || pulled ? (
      <QueueCard
        key="queue"
        items={items}
        running={runningCommands}
        paused={paused}
        resuming={resuming || stopping || !connected}
        steer={canSteer && running}
        canEdit={empty}
        error={(stuck ? stuckWords(String(stuck.error), Boolean(stuck.to)) : null) ?? (items.length > 0 ? error : null)}
        onResume={worker ? undefined : resume}
        onBackground={(command) => setPower({ ...backgroundPower(id, command.id, command.line), then: (reply) => setPowerError(reply.ok ? null : refusal(reply)) })}
        onSteer={steerQueued}
        onRemove={(qid) => (lost(qid) ? sending.discard(run, id, lost(qid)!) : act({ kind: "remove", qid }, ["remove", qid]))}
        onEdit={edit}
        onAddAgain={(qid) => void sending.again(run, id, lost(qid)!)}
        onToSession={(qid) => {
          const parts = row?.queue?.items.find((each) => each.id === qid)?.parts;
          act({ kind: "add", qid, text: textOf(qid) }, ["add", textOf(qid), "--qid", qid, ...(parts ? ["--parts", JSON.stringify(parts)] : [])]);
        }}
        onMove={move}
        pulled={pulled}
      />
    ) : null,
  ].filter(Boolean);
  // The night's look, but not on a command [D316].
  const look = shell ? st.shell : night.now ? st.night : null;
  const shownError = useLatest([powerError, night.error, items.length === 0 ? error : null]);
  const placeholder = shell ? W.shellPlaceholder : toWorker ? messageTo(toWorker.name) : (nightPlaceholder(night.now, busy, asked) ?? W.placeholder);
  return (
    <KeyboardAvoidingView behavior="padding" keyboardVerticalOffset={header}>
      <SafeAreaView edges={{ bottom: "maximum" }} style={st.column}>
        {shownSends.map((each) => <OnItsWay key={each.cid} entry={each} id={id} />)}
        {toLost.map((lost) => (
          <View key={lost.cid} style={st.going}>
            <Text style={st.goingText} numberOfLines={3}>{lost.text}</Text>
            <Text style={st.error}>{lost.refused ? `Not sent to ${lost.target.name}: ${lost.error}` : `May have been sent to ${lost.target.name} · ${lost.error}`}</Text>
            {lost.queued || lost.refused ? null : <Text style={st.muted}>If it went, it still reaches {lost.target.name}</Text>}
            <View style={st.actions}>
              {lost.refused ? <Link title="Edit" disabled={!empty} onPress={() => toEdit(lost)} /> : <Link title="Try again" disabled={lost.busy} onPress={() => toAgain(lost)} />}
              <Link title={lost.queued || lost.refused ? "Discard" : "Stop showing"} disabled={lost.busy} onPress={() => toDiscard(lost)} />
            </View>
          </View>
        ))}
        {/* A menu takes the rail's place, just over the card. */}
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
        ) : plus ? (
          <PlusMenu listed={listed} chats={chats} onPhotos={photos} onFiles={documents} onMac={() => (setPlus(false), sheet.set({ id, kind: "files", mac: "~" }))} onCommand={(command) => pickCommand(command, insert)} onChat={(chat) => insert({ kind: "mention", id: chat.id, type: "chat", label: chat.label })} />
        ) : rail.length > 0 ? (
          <View style={st.rail}>{rail.map((item, at) => <View key={at} style={at > 0 && st.ruled}>{item}</View>)}</View>
        ) : null}
        <View style={[st.card, look]}>
          {look === st.night ? <NightSky /> : null}
          {files.tiles.length > 0 ? (
            <View style={st.tiles}>
              {files.tiles.map((each) => {
                const file = files.all.get(each);
                return <Tile key={each} owner={id} file={file ?? { id: each, name: "Loading…", mime: "", state: "uploading" }} onOpen={() => setViewing(file ?? null)} onRemove={() => fileStore.remove(id, each)} />;
              })}
            </View>
          ) : null}
          {/* The chips' own row after the files', as the desktop's session/composer.tsx tiles. */}
          {panel.length > 0 ? <View style={st.tiles}>{panel.map((chip) => <ChipTile key={chip.id} chip={chip} onRemove={() => waitingChips.drop(id, [chip.id])} />)}</View> : null}
          <Field words={words} chips={named$.current} shell={shell} placeholder={placeholder} night={night.now !== null} onChange={typed} onCursor={lookAt} />
          <View style={st.footer}>
            {shell ? (
              <Text style={st.shellWords} numberOfLines={1}>{W.shell}</Text>
            ) : (
              <>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={W.add}
                  accessibilityState={{ expanded: plus }}
                  onPress={() => {
                    setMenu(null);
                    if (!plus) setOpened((times) => times + 1);
                    setPlus(!plus);
                  }}
                  hitSlop={(touch - spacing.controlSm) / 2}
                  style={({ pressed }) => [st.plus, (pressed || plus) && { backgroundColor: color.fill }]}
                >
                  <Plus className="size-icon-md text-primary" />
                </Pressable>
                {!worker ? <LevelPill id={id} row={row} connected={connected} /> : null}
                {!worker ? <OvernightPill night={night} connected={connected} /> : null}
                {toWorker ? (
                  <>
                    <PillDivider />
                    <Pill label={`To ${toWorker.name}: send to this session instead`} selected disabled={toSending} onPress={() => setTo(null)} style={{ maxWidth: 192 }}>
                      <WorkerGlyph id={toWorker.id} />
                      <Text style={st.pillText} numberOfLines={1}>To {toWorker.name}</Text>
                    </Pill>
                  </>
                ) : null}
              </>
            )}
            {/* The end's parts wrap under the tools as one, short of room. */}
            <View style={st.end}>
              {row?.optimizing ? <Shimmer style={st.status}>{COMPACTION.running}</Shimmer> : shownError ? <Text style={[st.status, { color: color.destructive }]} numberOfLines={2}>{shownError}</Text> : null}
              {!shell ? <ModelPill id={id} row={row} connected={connected} open={composerSample === "composer-model"} /> : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={tip}
                accessibilityHint={steers ? (follow === "steer" ? "Hold to queue it" : "Hold to steer it into the running turn") : undefined}
                accessibilityState={{ disabled: off }}
                disabled={off}
                onPress={press}
                onLongPress={hold}
                hitSlop={(touch - spacing.controlSm) / 2}
                style={({ pressed }) => [runs ? st.run : st.send, off ? { opacity: opacity.disabled } : pressed && { opacity: 0.8 }]}
              >
                {state === "stop" ? <Stop className="size-icon-sm text-primary-fg" /> : state === "resume" ? <PlayTriangle className="size-icon-md text-primary-fg" /> : runs ? <Text style={st.runText}>{W.run}</Text> : <ArrowUp className="size-icon-md text-primary-fg" />}
              </Pressable>
            </View>
          </View>
        </View>
        {/* Why Send waits: the desktop's tip for it, which a phone can't hover. */}
        {(held ?? waits ?? gone) && (!blank || held || gone) ? <Text style={st.waits}>{held ?? waits ?? gone}</Text> : null}
        <ImageSigns />
        {night.sheet}
        {power ? (
          <Confirm
            title={power.title}
            body={power.body}
            shown={power.shown}
            args={power.args}
            onDone={(reply) => {
              setPower(null);
              if (reply) power.then(reply);
            }}
          />
        ) : null}
        {viewing ? <Viewer owner={id} file={viewing} onClose={() => setViewing(null)} /> : null}
      </SafeAreaView>
    </KeyboardAvoidingView>
  );
}
