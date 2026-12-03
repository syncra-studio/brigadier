// New chat in a project, as the desktop's home/start.ts starts one [D30, D161, C65]: this iPhone's own Home draft of
// the project (`@home:<project>`, kept by Rust), the project's last model, and the start signed with no prompt. The Mac
// picks the worktree and the project's level. Refused, Rust gives the words back into this draft; nothing is sent again
// by itself. Or a chat with no project in a Mac folder (`--cwd`, from Files' This Mac; D388): Home's own draft, the
// folder shown whole and signed as the Mac resolved it (power (e)), no branch. With neither, a chat of its own
// (`--scratch`), as the desktop's New chat [D26].
import { pick as picker } from "../ask";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { KeyboardStickyView, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Reanimated, { useAnimatedStyle } from "react-native-reanimated";
import { useLift } from "../thread/Thread";
import { type Chip, type Draft, EMPTY_DRAFT, plainText } from "../../../app/shared/draft";
import { baseBranches, type RepoInfo } from "../../../app/shared/rows";
import { asGroups, latestOf, type ModelChoice, type ModelGroup, type ModelRow, startModel } from "../../../app/shared/session/model";
import { failure } from "../../../app/shared/session/run";
import { flagOf, type Going, loggedWhy, startOutcome, UNCONFIRMED } from "../../../app/shared/session/uncertain";
import { HOME_DRAFT } from "../../../app/shared/session/draft";
import { sessionId } from "../../../app/shared/session/side";
import { signed } from "../act/act";
import { macNow, shownStream } from "../link";
import { ArrowUp, Bolt, Branch, Folder } from "../../../app/ui/src/icons";
import { Glass, useUnderSheet } from "../Glass";
import { BrigadierMark } from "../../../app/ui/src/onboarding/mark";
import { ProviderMark } from "../compose/KindIcons";
import { COMPOSER_WORDS, effortLabel, type PermissionLevel, waitingFor } from "../../../app/shared/session/composer";
import { PlusButton, PlusSheet } from "../compose/Plus";
import { useLevel } from "../powers/Level";
import { NOT_CONNECTED } from "../powers/powers";
import { NoticeRow, useDown, useNotices } from "../compose/Live";
import type { Mac } from "../../modules/link";
import type { Status } from "../macs/Macs";
import { HOME_WORDS } from "../../../app/shared/words";
import { Link, lostReply, st as cs, Tile } from "../compose/parts";
import { spliceAt, useMic } from "../compose/Mic";
import { filled, Pill } from "../compose/Pill";
import { canned, forMac, newId, pasteClipboard, type Picked, startDelivery } from "../compose/state";
import { computers, lists } from "../mac/mac";
import { color, fontWeight, opacity, space, spacing, text, touch, tracking } from "../theme";

/**
 * A kept start as the phone sends it: one the Mac's book brought back is its stored command (`--home` or `--slot` in
 * it, its draft not), so those go and its draft comes back; its session and command ids stay.
 */
function phoneOp({ op, draft, rev }: Going): string[] {
  const out = op.slice(0, 2);
  for (let i = 2; i < op.length; i++) {
    if (op[i] === "--text") out.push(op[i]!, op[++i] ?? "");
    else if (["--home", "--slot", "--draft", "--draft-rev"].includes(op[i]!)) i++;
    else out.push(op[i]!);
  }
  return [...out, "--draft", JSON.stringify({ parts: draft.parts, attachmentIds: draft.attachmentIds }), ...(typeof rev === "number" ? ["--draft-rev", String(rev)] : [])];
}

const textOf = (op: readonly string[]) => flagOf(op, "--text") ?? "";
const titleOf = (op: readonly string[]) => textOf(op).split("\n")[0]!.slice(0, 80);
type Landed = { id: string; title: string; error: string };
/** What a start's page shows of its reply, while it's open: else its session's row in the list says how it went. */
type Shown = { setError: (error: string | null) => void; setLanded: (landed: Landed) => void; onStarted: (id: string, title: string) => void };
const landers = new Map<string, Shown>();
/** A start's reply, read by its outcome as the desktop's `land`, never by the session merely existing; `key`, its draft's. */
function landStart(pk: string, key: string, { entry, fresh }: { entry: Going; fresh: boolean }, reply: Record<string, any> | null, shown?: Shown) {
  const { run, drafts, uncertain } = forMac(pk);
  const { cid, op } = entry;
  // Not sent (not signed), or refused before it ran (not from the phone, turned off).
  const ran = reply && (reply.ok || reply.given_back || reply.went || reply.result !== undefined || "logged" in reply || reply.unsettled || reply.session || reply.left || reply.error === "closed");
  if (!ran) {
    if (reply) shown?.setError(failure(reply));
    // Just from the field: its words go back there, above what's typed since.
    if (fresh) drafts.takeBack(run, key, { cid, ...entry.draft });
    else if (reply) uncertain.markGoing(key, cid, { stuck: failure(reply) });
    return;
  }
  shown?.setError(null);
  // The link closed before the Mac answered: the phone can't ask again by itself (each start is signed), so it says so.
  if (lostReply(reply)) return uncertain.markGoing(key, cid, { stuck: `The connection to your computer ended before it answered, so it may have started.`, booked: entry.booked || reply.unsettled === true || !!reply.session, reached: entry.reached, left: reply.left === true });
  switch (startOutcome(reply)) {
    case "back":
      // Its session is gone, Rust says: its words are this draft's again, above what's typed, once whichever way they come.
      if (reply.again || !Array.isArray(reply.parts)) {
        uncertain.forget(key, cid);
        drafts.resyncDraft(run, key);
      } else drafts.takeBack(run, key, { cid: reply.cid ?? cid, parts: reply.parts, attachmentIds: reply.attachmentIds ?? [], error: reply.ok ? undefined : failure(reply), typed: reply.typed });
      // A Discard's give-back is no refusal: nothing to say then.
      return shown?.setError(reply.message || reply.error ? failure(reply) : null);
    case "went":
    case "delivered":
      uncertain.forget(key, cid);
      return shown?.onStarted(op[1]!, titleOf(op));
    // In its session's log, its agent not confirming it: the session shows how it went.
    case "logged":
      uncertain.forget(key, cid);
      return shown?.setLanded({ id: op[1]!, title: titleOf(op), error: loggedWhy(reply) });
  }
  uncertain.markGoing(key, cid, { stuck: failure(reply), booked: entry.booked || reply.unsettled === true || !!reply.session, reached: reply.unsettled === true, left: reply.left === true });
}

// Home's new chats sent with no connection go as Try again sends one, signed on the computer in front: one for another
// waits for its turn there [D98].
startDelivery.start = async (pk, key, entry) => {
  if (pk !== macNow()) return;
  forMac(pk).uncertain.markGoing(key, entry.cid, { offline: undefined });
  landStart(pk, key, { entry, fresh: false }, await signed(phoneOp(entry)), landers.get(key));
};

/** A `models --project` group: the agent's levels, the one a new session there starts on, and whether it's held. */
type LevelGroup = ModelGroup & { levels?: PermissionLevel[]; level?: PermissionLevel | null; held?: boolean };
type Files = { chips: Extract<Chip, { attachmentId: string }>[]; ids: string[] };
const NO_FILES: Files = { chips: [], ids: [] };
const filesOf = (draft: Pick<Draft, "parts" | "attachmentIds"> | undefined): Files => ({
  chips: (draft?.parts ?? []).filter((part): part is Files["chips"][number] => typeof part !== "string" && "attachmentId" in part),
  ids: draft?.attachmentIds ?? [],
});


/** `onProject`: another project picked on the page, or none (a chat of its own), as the desktop's project pill [D47]. */
export function Start({ project, folder, name, onStarted, onProject, paired, onConnect }: { project?: string; folder?: string; name: string; onStarted: (id: string, title: string) => void; onProject: (picked: { id: string; name: string } | null) => void; paired: { macs: Mac[]; status: Record<string, Status> }; onConnect: (mac: Mac) => void }) {
  const { run, drafts, unsaved, uncertain, files: fileStore, models } = forMac();
  // Home's files are the device's for every project, kept under bare `@home` as the desktop's [D50].
  const home = useSyncExternalStore(fileStore.owners.subscribe, () => fileStore.of(HOME_DRAFT));
  const readyNow = () => fileStore.of(HOME_DRAFT).tiles.filter((each) => fileStore.of(HOME_DRAFT).all.get(each)?.state === "ready");
  const key = project ? `${HOME_DRAFT}:${project}` : HOME_DRAFT;
  const place = project ? ["--project", project] : folder ? ["--cwd", folder] : ["--scratch"];
  const lift = useLift();
  const keyboard = useReanimatedKeyboardAnimation();
  // It stays as the keyboard comes up, a little smaller, centred in the space left above the composer.
  const rise = useAnimatedStyle(() => ({ transform: [{ translateY: (keyboard.height.value + lift * keyboard.progress.value) / 2 }, { scale: 1 - 0.2 * keyboard.progress.value }] }));
  const { height } = useWindowDimensions();
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  // A sample screen's canned replies stand in for the Mac.
  const connected = conn >= 0 || !!canned.reply;
  useDown(key, macNow(), paired, onConnect);
  const notices = useNotices(key, connected);
  const [words, setWords] = useState(() => plainText(drafts.draftOf(key)?.parts ?? []));
  const words$ = useRef(words);
  // Where the caret last was, so dictated words go in there, as the session composer's [D163].
  const caret = useRef(words.length);
  // The caret moved to the end of dictated words, held till the field reports it there or 300 ms pass: one already there never reports [D175].
  const [placed, setPlaced] = useState<number>();
  useEffect(() => { if (placed === undefined) return; const done = setTimeout(() => setPlaced(undefined), 300); return () => clearTimeout(done); }, [placed]);
  // What the field holds beyond its words, kept through edits and sent with it (`--parts`): a draft's files and its
  // pasted or image chips. A mention reads as its words: the phone's start takes none of a file's.
  const [files, setFiles] = useState(() => filesOf(drafts.draftOf(key)));
  const files$ = useRef(files);
  const put = (next: string, kept = files$.current) => {
    words$.current = next;
    files$.current = kept;
    setWords(next);
    setFiles(kept);
  };
  const draftNow = (): Draft => ({ parts: [...(words$.current ? [words$.current] : []), ...files$.current.chips], attachmentIds: readyNow() });
  // A start refused while New chat was closed says why once it opens.
  const [error, setError] = useState<string | null>(() => drafts.givenError(key));
  // The start being signed, as it goes; `fresh`: from the field just now, so a cancel puts its words back there.
  /** The start being signed and sent, till its reply lands. */
  const [asking, setAsking] = useState<{ entry: Going; fresh: boolean } | null>(null);
  const go = (asked: { entry: Going; fresh: boolean }) => {
    // Landed on the computer it went to, whichever is in front by then.
    const pk = macNow();
    setAsking(asked);
    // Sent now, it's no longer the one waiting for its computer.
    uncertain.markGoing(key, asked.entry.cid, { offline: undefined });
    void signed(asked.entry.op).then((reply) => land(pk, asked, reply));
  };
  // Starts on their way or unsettled, kept per Mac under this draft's key as the desktop keeps them (uncertain.ts),
  // Rust's book's ones coming in with the draft's read: each with Try again (the same command, the same ids) and
  // Discard, the field free meanwhile [C65].
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(key));
  const held = going.filter((each) => each.kind === "start" && !each.removing && each.cid !== asking?.entry.cid);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // One in its session's log that its agent didn't confirm or refused: why, and Open the session.
  const [landed, setLanded] = useState<{ id: string; title: string; error: string } | null>(null);

  useEffect(() => {
    fileStore.restore(HOME_DRAFT, files$.current.ids);
    fileStore.load(HOME_DRAFT);
    void drafts.loadDraft(run, key).then((saved) => saved && !words$.current.trim() && put(plainText(saved.parts), filesOf(saved)));
  }, []);
  // A read or save refused while away goes now, as the session composer does.
  useEffect(() => {
    if (connected && unsaved.delete(key)) drafts.resyncDraft(run, key);
  }, [conn]);
  // Given back, its words go above what's typed since, never over it [D363].
  useEffect(() =>
    drafts.onGiven(key, (back) => {
      const typed = words$.current;
      const next = typed.trim() ? `${plainText(back.parts)}\n\n${typed}` : plainText(back.parts);
      const theirs = filesOf(back);
      put(next, { chips: [...theirs.chips, ...files$.current.chips], ids: [...new Set([...theirs.ids, ...files$.current.ids])] });
      fileStore.restore(HOME_DRAFT, theirs.ids);
      if (back.error) setError(back.error);
      return draftNow();
    }),
  );
  const typed = (next: string, kept = files$.current) => {
    put(next, kept);
    drafts.keepDraft(run, key, draftNow());
  };

  // The model: the one picked here, else the project's last session's, else the first an agent offers; only one the
  // list still has counts, once it's read [D129].
  const [groups, setGroups] = useState<ModelGroup[] | null>(null);
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  useEffect(() => {
    if (connected) void run(["models", ...(project ? ["--project", project] : [])]).then((reply) => reply.ok && setGroups(asGroups(reply.groups)));
  }, [connected]);
  const rows = useSyncExternalStore(lists.subscribe, () => lists.get().rows) as ModelRow[];
  // The link gives a project only the Mac's cached list (remote/allow.rs), so once here it counts as the fresh one.
  const choice = startModel(picked, latestOf(rows, project), groups, groups !== null);
  // Kept once worked out, as the desktop keeps it in Home's draft: another session's model doesn't move it meanwhile.
  useEffect(() => {
    if (choice !== picked) setPicked(choice);
  }, [choice, picked]);
  const offered = (groups ?? []).filter((group) => !group.unavailable).flatMap((group) => group.models.filter((model) => !model.legacy).map((model) => ({ group, model })));
  // Any available model, so a legacy default still shows its name.
  const found = (each: ModelChoice) =>
    (groups ?? []).filter((group) => !group.unavailable).flatMap((group) => group.models.map((model) => ({ group, model }))).find(({ group, model }) => group.provider === each.provider && model.id === each.model);
  // Its words for a screen reader, as the desktop's modelWords: "GPT-5.5, Fast, High".
  const shown = (each: ModelChoice) => [found(each)?.model.name ?? each.model, each.fast ? "Fast" : null, each.effort ? effortLabel(each.effort) : null].filter(Boolean).join(", ");
  const pick = () =>
    picker({ title: "Model", options: offered.map(({ group, model }) => `${group.short ?? group.label} · ${model.name}`), selected: offered.findIndex(({ group, model }) => group.provider === choice?.provider && model.id === choice?.model) }).then((at) => {
      if (at === null) return;
      const was = offered[at];
      if (was) setPicked({ provider: was.group.provider, model: was.model.id, effort: was.model.defaultEffort ?? null });
    });

  // The base branch, as the desktop's branch pill picks it: the project's branches, the checked-out one first; none
  // picked, the Mac starts from the checked-out one.
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [base, setBase] = useState<string | null>(null);
  useEffect(() => {
    if (connected && project) void run(["projects", "branches", project]).then((reply) => reply.ok && setRepo(reply.repo));
  }, [connected]);
  const listed = repo ? baseBranches(repo) : [];
  // Work in, as the desktop's pill: a new worktree off a base, the project's checkout, or one of its worktrees.
  const [workIn, setWorkIn] = useState<"worktree" | "local" | "existing">("worktree");
  const [worktree, setWorktree] = useState<string | null>(null);
  const WORK_IN = ["New worktree", "Local checkout", "Existing worktree"] as const;
  const pickWorkIn = () =>
    picker({ title: "Work in", options: WORK_IN, selected: ["worktree", "local", "existing"].indexOf(workIn) }).then((at) => at !== null && setWorkIn((["worktree", "local", "existing"] as const)[at]!));
  const others = (repo?.worktrees ?? []).filter((each) => each.path !== repo?.worktrees[0]?.path);
  const pickWorktree = () =>
    picker({ title: "Worktree", options: others.map((each) => each.branch ?? each.path.split("/").pop()!), selected: others.findIndex((each) => each.path === worktree), Icon: Branch }).then((at) => at !== null && others[at] && setWorktree(others[at].path));
  // The agent's levels for the model, the one a start there runs at, and held; a pick only goes when it differs.
  const agent = (groups as LevelGroup[] | null)?.find((group) => group.provider === choice?.provider);
  const levels = agent?.levels ? models.levelsOf(agent.levels, agent.provider, choice?.model, groups) : [];
  const [level, setLevel] = useState<PermissionLevel | null>(null);
  const usual = agent?.level && levels.includes(agent.level) ? agent.level : (levels[0] ?? "ask");
  const shownLevel = level && levels.includes(level) ? level : usual;
  const [overnight, setOvernight] = useState(false);
  // The + sheet: attachments, then the level and Overnight, kept on this page and sent with the start [D50 D76].
  const [plusOpen, setPlusOpen] = useState(false);
  const levelOf = useLevel("", undefined, { levels, level: shownLevel, held: agent?.held === true, set: setLevel });
  const add = (picked: Picked[]) => picked.forEach((each) => fileStore.attach(HOME_DRAFT, each, choice?.provider));
  const photos = () => {
    void ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.fileName || `Image.${each.mimeType?.split("/")[1] ?? "jpg"}`, mime: each.mimeType, size: each.fileSize }))), () => setError("Couldn't open your photos"));
  };
  const documents = () => {
    void DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.name, mime: each.mimeType, size: each.size }))), () => setError("Couldn't open Files"));
  };
  // The desktop's project pill: the projects by name, then "Don't work in a project".
  const projects = useSyncExternalStore(lists.subscribe, () => lists.get().projects);
  const byName = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const pickProject = () =>
    picker({ title: "Project", options: [...byName.map((each) => each.name), "Don't work in a project"], selected: project ? byName.findIndex((each) => each.id === project) : folder ? -1 : byName.length }).then((at) => {
      if (at === null) return;
      if (at < byName.length) byName[at]!.id !== project && onProject({ id: byName[at]!.id, name: byName[at]!.name });
      else if (at === byName.length && (project || folder)) onProject(null);
    });
  const pickBase = () =>
    picker({ title: "Base branch", options: listed, selected: listed.indexOf(base ?? repo?.current ?? ""), Icon: Branch, note: "New work branches off the one you pick." }).then((at) => at !== null && listed[at] && setBase(listed[at]));

  const start = () => {
    const message = words$.current.trim();
    const draft = draftNow();
    const withFiles = draft.attachmentIds.length > 0 || files$.current.chips.length > 0;
    const sentFiles = readyNow();
    if ((!message && !withFiles) || !choice) return;
    // The Mac reads words that start with `--` as a flag, so it refuses them.
    if (message.startsWith("--")) return setError("A message can't start with --");
    setError(null);
    const rev = drafts.revOf(key);
    const cid = newId();
    const op = ["start", sessionId(), ...place, "--cid", cid, "--draft", JSON.stringify(draft), "--draft-rev", String(rev), "--text", message, ...(withFiles ? ["--parts", JSON.stringify(draft)] : []), "--backend", choice.provider, "--model", choice.model, ...(choice.effort ? ["--effort", choice.effort] : []), ...(choice.fast ? ["--fast"] : []), ...(!project ? [] : workIn === "local" ? ["--local"] : workIn === "existing" ? ["--local", "--cwd", worktree!] : base ? ["--base", base] : []), ...(agent && !agent.held && shownLevel !== agent.level ? ["--level", shownLevel] : []), ...(overnight ? ["--overnight"] : [])];
    // Kept before the field empties, so a give-back by any way takes this copy once, and nothing typed since.
    // With no connection it waits, kept, and goes in turn once the computer is back [D98].
    const entry = uncertain.keepGoing(key, { cid, kind: "start", op, draft, rev, at: Date.now(), ...(connected ? {} : { offline: true, reached: false }) });
    put("", NO_FILES);
    fileStore.sent(HOME_DRAFT, sentFiles);
    drafts.keepDraft(run, key, EMPTY_DRAFT);
    if (connected) go({ entry, fresh: true });
  };
  const page: Shown = { setError, setLanded, onStarted };
  useEffect(() => {
    landers.set(key, page);
    return () => void landers.delete(key);
  });
  const land = (pk: string, asked: { entry: Going; fresh: boolean }, reply: Record<string, any> | null) => {
    setAsking(null);
    landStart(pk, key, asked, reply, page);
  };
  /** Discard: Rust takes the start back (`drop`), its words into this draft; one it never had comes back from here. */
  const discard = (entry: Going) => {
    const pk = macNow();
    setBusy((now) => new Set(now).add(entry.cid));
    void run(["draft", key, "drop", entry.cid]).then((reply) => {
      setBusy((now) => new Set([...now].filter((each) => each !== entry.cid)));
      if (reply.given_back || reply.went) return land(pk, { entry, fresh: false }, reply);
      // None to give back: its words come from here only if its session isn't on the Mac (it never landed); one that
      // is went, settled already.
      if (reply.ok && lists.get().rows.some((row) => row.id === entry.op[1])) return uncertain.forget(key, entry.cid);
      if (reply.ok) return drafts.takeBack(run, key, { cid: entry.cid, ...entry.draft });
      uncertain.markGoing(key, entry.cid, { stuck: `Couldn't discard it: ${failure(reply)}` });
    });
  };

  const blank = words.trim() === "" && files.ids.length + files.chips.length + home.tiles.length === 0;
  // Why Start waits, in the desktop's words for its Send.
  const uploading = home.tiles.some((each) => home.all.get(each)?.state !== "ready" && home.all.get(each)?.state !== "failed");
  // With no connection a chat starts from what the phone holds: a project's new or existing worktree needs the computer's branches.
  const waits = !connected && project && workIn !== "local" ? COMPOSER_WORDS.reconnecting : groups && !choice ? HOME_WORDS.pickModel : uploading ? COMPOSER_WORDS.uploading : project && workIn === "existing" && !worktree ? "Pick a worktree first" : undefined;
  const off = blank || !choice || waits !== undefined;
  const branch = workIn === "local" ? (repo?.current ?? "No branch") : workIn === "existing" ? (others.find((each) => each.path === worktree)?.branch ?? "Pick a worktree") : (base ?? repo?.current ?? HOME_WORDS.pickBranch);
  const model = choice && found(choice);
  // Dictated words go in at the caret, spaced off what's around them [D163]; ↑ while dictating starts the chat with them.
  const dictated = (said: string) => {
    const { next, caret: after } = spliceAt(words$.current, Math.min(caret.current, words$.current.length), said);
    caret.current = after;
    setPlaced(after);
    typed(next);
  };
  const under = useUnderSheet();
  const voice = useMic({ run, onText: dictated, empty: blank, connected, onSend: choice && waits === undefined ? start : undefined, style: cs.waits });
  return (
    <View style={{ flex: 1, backgroundColor: color.background }}>
      {/* The composer at the bottom as the session's, the hero centred in the space above [D121]. */}
      {/* On the keyboard's own track as the session's [D48 D64]: the composer rides it, the hero half as far, staying centred above. */}
      {/* A tap on the space above puts the keyboard away, as the Claude app's. */}
      <Pressable style={{ flex: 1 }} onPress={Keyboard.dismiss} accessible={false}>
        <Reanimated.View style={[st.hero, rise]}>
          <BrigadierMark className="size-16 text-foreground" />
          {/* The project's name opens the project picker, as the desktop hero's dotted name. */}
          <Text style={st.heroText}>{name ? <>{HOME_WORDS.buildIn} <Text accessibilityRole="button" accessibilityLabel={`Project: ${name}`} onPress={pickProject} style={st.heroName}>{name}</Text>?</> : HOME_WORDS.build}</Text>
        </Reanimated.View>
      </Pressable>
      <KeyboardStickyView offset={{ opened: lift }}>
      <SafeAreaView edges={{ bottom: "maximum" }} style={cs.column}>
        {landed && (
          <View style={cs.going}>
            <Text style={cs.goingText} numberOfLines={2}>{landed.title}</Text>
            <Text style={cs.error}>{landed.error}</Text>
            <View style={cs.actions}>
              <Link title="Try again" disabled={!connected || !!asking} onPress={() => { const was = landed; void signed(["recover", was.id]).then((reply) => reply.ok ? (setLanded(null), onStarted(was.id, was.title)) : setError(failure(reply))); }} />
              <Link title="Open the session" onPress={() => onStarted(landed.id, landed.title)} />
            </View>
          </View>
        )}
        {held.map((entry) => (
          <View key={entry.cid} style={cs.going}>
            <Text style={cs.goingText} numberOfLines={2}>{textOf(entry.op) || plainText(entry.draft.parts)}</Text>
            {/* None held here is on its way: one kept with no answer (a relaunch mid-way) couldn't be confirmed. */}
            {entry.offline ? <Text style={cs.muted}>{waitingFor(computers.get()[macNow()]?.name ?? "")}</Text> : <Text style={cs.error}>{entry.stuck ?? UNCONFIRMED}</Text>}
            <View style={cs.actions}>
              {!entry.left && <Link title="Try again" disabled={busy.has(entry.cid) || !connected || !!asking} onPress={() => go({ entry: { ...entry, op: phoneOp(entry) }, fresh: false })} />}
              {/* One no computer has heard of comes back into the field from here. */}
              <Link title="Discard" disabled={busy.has(entry.cid) || (!connected && !entry.offline) || !!asking} onPress={() => (entry.offline && !connected ? drafts.takeBack(run, key, { cid: entry.cid, ...entry.draft }) : discard(entry))} />
            </View>
          </View>
        ))}
        {files.chips.length > 0 && (
          <Text style={cs.muted}>
            {files.chips.length === 1 ? "1 pasted file goes with it · " : `${files.chips.length} pasted files go with it · `}
            <Text style={cs.link} accessibilityRole="button" onPress={() => typed(words$.current, NO_FILES)}>Remove</Text>
          </Text>
        )}
        {/* The desktop's NoticeRow over the composer: the whole refusal, never cut. */}
        {error && error !== NOT_CONNECTED ? <Text style={cs.error}>{`${HOME_WORDS.couldntStart} ${error}`}</Text> : null}
        {/* The project strip on the card's top edge, as the desktop's rail and the session's [D104 D157]; the branch pill held unseen in its place until the first read. */}
        <Glass style={cs.rail}>
          {notices.map((notice) => <NoticeRow key={notice.id} notice={notice} />)}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={notices.length > 0 && cs.ruled} contentContainerStyle={st.bar}>
            <Pill label={`Project: ${name || "None"}`} onPress={pickProject} style={{ maxWidth: space(60) }}>
              <Folder className="size-icon-md text-foreground" />
              <Text style={st.pillText} numberOfLines={1}>{name || (folder ? folder.split("/").pop() : "Choose project")}</Text>
            </Pill>
            {project ? (
              <Pill label={`Work in: ${WORK_IN[["worktree", "local", "existing"].indexOf(workIn)]}`} onPress={pickWorkIn} style={{ maxWidth: space(60) }}>
                <Text style={st.pillText} numberOfLines={1}>{WORK_IN[["worktree", "local", "existing"].indexOf(workIn)]}</Text>
              </Pill>
            ) : null}
            <View style={!repo && { display: project ? "flex" : "none", opacity: 0 }} pointerEvents={repo ? "auto" : "none"}>
              <Pill label={`${workIn === "existing" ? "Worktree" : "Branch"}: ${branch}`} disabled={workIn === "local" || (workIn === "existing" ? others.length === 0 : listed.length === 0)} onPress={workIn === "existing" ? pickWorktree : pickBase} style={{ maxWidth: space(80) }}>
                <Branch className="size-icon-md text-foreground" />
                <Text style={st.pillText} numberOfLines={1}>{branch}</Text>
              </Pill>
            </View>
          </ScrollView>
        </Glass>
        {/* The session's composer card, as the Claude app's [D45]: the field, then the model, the mic and Send. */}
        <Glass style={cs.card}>
          {home.tiles.length > 0 ? (
            <View style={cs.tiles}>
              {home.tiles.map((each) => {
                const file = home.all.get(each);
                return <Tile key={each} owner={HOME_DRAFT} file={file ?? { id: each, name: "Loading…", mime: "", state: "uploading" }} onOpen={() => {}} onRemove={() => fileStore.remove(HOME_DRAFT, each)} />;
              })}
            </View>
          ) : null}
          <TextInput style={[cs.input, { maxHeight: height * 0.25 }, voice.up && { opacity: opacity.disabled }]} multiline autoFocus value={words} onChangeText={typed} selection={placed === undefined ? undefined : { start: placed, end: placed }} onSelectionChange={({ nativeEvent: { selection } }) => ((caret.current = selection.end), selection.end === placed && setPlaced(undefined))} placeholder={overnight ? "What should be done by morning?" : COMPOSER_WORDS.placeholder} placeholderTextColor={color.placeholder} accessibilityLabel="Message" />
          <View style={cs.footer}>
            <PlusButton onPress={() => setPlusOpen(true)} />
            {choice && (
              <Pill label={`Model: ${shown(choice)}`} disabled={offered.length === 0} onPress={pick} style={filled}>
                <ProviderMark mark={model?.group.mark} />
                <Text style={st.pillText} numberOfLines={1}>{model?.model.name ?? choice.model}</Text>
                {choice.fast ? <Bolt className="size-icon-xs text-glyph-5" /> : null}
                {choice.effort ? <Text style={st.effort} numberOfLines={1}>{effortLabel(choice.effort)}</Text> : null}
              </Pill>
            )}
            <View style={cs.end}>
              {!error && groups && !choice ? <Text style={cs.status} numberOfLines={2}>{HOME_WORDS.noModel}</Text> : null}
              {voice.mic}
              {/* Nothing typed: the mic alone, as the session composer [D164]. */}
              {blank ? null : <Pressable accessibilityRole="button" accessibilityLabel={waits ?? "Start"} accessibilityState={{ disabled: off }} disabled={off} onPress={start} hitSlop={(touch - 36) / 2} style={({ pressed }) => [cs.send, off ? { opacity: opacity.disabled } : pressed && { opacity: 0.8 }, under && { opacity: 0 }]}>
                <ArrowUp className="size-icon-md text-primary-fg" />
              </Pressable>}
            </View>
            {voice.row}
          </View>
        </Glass>
        {plusOpen ? (
          <PlusSheet
            onClose={() => setPlusOpen(false)}
            onPhotos={photos}
            onPhoto={(picked) => add([picked])}
            onFiles={documents}
            onPaste={() => void pasteClipboard(HOME_DRAFT, choice?.provider).then((text) => text && put(words$.current + text))}
            level={agent && levels.length > 0 ? levelOf : null}
            night={{ on: overnight, disabled: !connected, toggle: () => setOvernight(!overnight) }}
          />
        ) : null}
        {/* Why Start waits: the desktop's tip for its Send, which a phone can't hover. */}
        {waits && waits !== COMPOSER_WORDS.reconnecting && !blank ? <Text style={cs.waits}>{waits}</Text> : null}
        {voice.notice}
      </SafeAreaView>
      </KeyboardStickyView>
    </View>
  );
}

const st = StyleSheet.create({
  // The hero: items-center gap-6 px-4; its words text-hero, normal, tracking-hero.
  hero: { flex: 1, justifyContent: "center", alignItems: "center", gap: space(6), paddingHorizontal: space(4) },
  heroName: { textDecorationLine: "underline", textDecorationStyle: "dotted", textDecorationColor: color.mutedForeground },
  heroText: { ...text.hero, fontWeight: fontWeight.normal, letterSpacing: tracking.hero * text.hero.fontSize, color: color.foreground, textAlign: "center" },
  // UtilityBar: px-1 py-1.25, its pills gap-2.
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(1), paddingVertical: space(1.25) },
  // A rail pill's bright words (RAIL_PILL), and the model pill's as compose/Model.tsx draws them.
  pillText: { ...text.sm, color: color.foreground, flexShrink: 1 },
  effort: { ...text.sm, color: color.mutedForeground, flexShrink: 0 },
});
