// New chat in a project, as the desktop's home/start.ts starts one [D30, D161, C65]: this iPhone's own Home draft of
// the project (`@home:<project>`, kept by Rust), the project's last model, and the start signed with no prompt. The Mac
// picks the worktree and the project's level. Refused, Rust gives the words back into this draft; nothing is sent again
// by itself. Or a chat with no project in a Mac folder (`--cwd`, from Files' This Mac; D388): Home's own draft, the
// folder shown whole and signed as the Mac resolved it (power (e)), no branch. With neither, a chat of its own
// (`--scratch`), as the desktop's New chat [D26]. Sent, the chat's thread opens at once on its message (starting.ts).
import { pick as picker } from "../ask";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { Screens } from "../mac/MacScreens";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { useHeldKeyboard } from "../sheets/Sheet";
import Reanimated, { Extrapolation, interpolate, useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useLift } from "../thread/Thread";
import { type Chip, type Draft, EMPTY_DRAFT, payload, plainText } from "../../../app/shared/draft";
import { aheadBehind, baseBranches, carries, type RepoInfo } from "../../../app/shared/rows";
import { latestOf, type ModelRow } from "../../../app/shared/session/model";
import { failure } from "../../../app/shared/session/run";
import { UNCONFIRMED } from "../../../app/shared/session/uncertain";
import { HOME_DRAFT } from "../../../app/shared/session/draft";
import { sessionId } from "../../../app/shared/session/side";
import { signed } from "../act/act";
import { macNow, shownStream } from "../link";
import { ArrowUp, Bolt, Branch } from "../../../app/ui/src/icons";
import { ProjectBadge } from "../lists/rows";
import { Glass, useUnderSheet } from "../Glass";
import { haptic } from "../haptics";
import { BrigadierMark } from "../../../app/ui/src/onboarding/mark";
import { ProviderMark } from "../compose/KindIcons";
import { COMPOSER_WORDS, effortLabel, type PermissionLevel, waitingFor } from "../../../app/shared/session/composer";
import { PlusButton, PlusSheet } from "../compose/Plus";
import { useImagePaste } from "../compose/image-prep";
import { useLevel } from "../powers/Level";
import { NOT_CONNECTED } from "../powers/powers";
import { NoticeRow, useDown, useNotices } from "../compose/Live";
import type { Mac } from "../../modules/link";
import type { Status } from "../macs/Macs";
import { HOME_WORDS } from "../../../app/shared/words";
import { savedWorkIn, type WorkIn, WORK_IN_WORDS, workInPick } from "../../../app/shared/projects";
import { Field, Link, type Named, named, partsOf, st as cs, Tile } from "../compose/parts";
import { type Command, Commands, Mentions, OVERNIGHT, useCommands } from "../compose/Menus";
import { spliceAt, useMic } from "../compose/Mic";
import { filled, Pill } from "../compose/Pill";
import { canned, forMac, newId, pasteClipboard, type Picked } from "../compose/state";
import { computers, lists, showProject } from "../mac/mac";
import { activeSpace, INBOX_SPACE, pageTint } from "../lists/ground";
import { findSpaceFor } from "../lists/layout";
import { color, fontWeight, opacity, space, text, touch, tracking } from "../theme";
import { useStartAgent } from "./agent";
import { again, begin, discard, starts, textOf } from "./starting";
import { ModelSheet } from "../compose/ModelSheet";
import { Switch, TopFade } from "../kit";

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
  const { at, ride } = useHeldKeyboard(useLift());
  // Under the see-through header, as the thread's: the hero keeps below it.
  const top = useSafeAreaInsets().top;
  const head = top + 52;
  // The space over the composer and the hero's own height, so a squeezed hero shrinks, then fades, never under the header.
  const room = useSharedValue(0);
  const tall = useSharedValue(0);
  // It stays as the keyboard comes up, a little smaller, centred in the space left above the composer.
  const rise = useAnimatedStyle(() => {
    const { shift, progress } = at.value;
    const fits = tall.value > 0 ? (room.value + shift - head) / tall.value : 1;
    const scale = Math.max(0.6, Math.min(1 - 0.2 * progress, fits));
    return { opacity: interpolate(fits, [0.5, 0.75], [0, 1], Extrapolation.CLAMP), transform: [{ translateY: shift / 2 }, { scale }] };
  });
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
  // Its `/` and `@` picks, each a chip while its label is whole in the words, as the session composer's.
  const named$ = useRef<Named[]>((drafts.draftOf(key)?.parts ?? []).filter(named));
  const [menu, setMenu] = useState<{ kind: "/" | "@"; query: string; from: number } | null>(null);
  const [opened, setOpened] = useState(0);
  const files$ = useRef(files);
  const put = (next: string, kept = files$.current) => {
    words$.current = next;
    files$.current = kept;
    setWords(next);
    setFiles(kept);
  };
  const draftNow = (): Draft => ({ parts: [...partsOf(words$.current, named$.current), ...files$.current.chips], attachmentIds: readyNow() });
  // A start refused while New chat was closed says why once it opens.
  const [error, setError] = useState<string | null>(() => drafts.givenError(key));
  // Starts on their way or unsettled, kept per Mac under this draft's key as the desktop keeps them (uncertain.ts),
  // Rust's book's ones coming in with the draft's read: each with Try again (the same command, the same ids) and
  // Discard, the field free meanwhile [C65].
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(key));
  const live = useSyncExternalStore(starts.subscribe, starts.get);
  const held = going.filter((each) => each.kind === "start" && !each.removing && !live.get(each.op[1]!)?.asking);
  // Each held one's thread shows how it goes; Try again opens it, Discard stays here for its words.
  const keep = (entry: (typeof held)[number]) => begin(macNow(), key, { project, folder, name }, entry, false);

  useEffect(() => {
    fileStore.restore(HOME_DRAFT, files$.current.ids);
    fileStore.load(HOME_DRAFT);
    void drafts.loadDraft(run, key).then((saved) => saved && !words$.current.trim() && ((named$.current = saved.parts.filter(named)), put(plainText(saved.parts), filesOf(saved))));
  }, []);
  // A read or save refused while away goes now, as the session composer does.
  useEffect(() => {
    if (connected && unsaved.delete(key)) drafts.resyncDraft(run, key);
  }, [conn]);
  // A replaced screen stays mounted during its slide. It must not consume a refusal
  // or write final keyboard edits into the next draft after Send.
  const submitted = useRef(false);
  const releaseDraft = useRef<() => void>(() => {});
  useEffect(() => {
    const release = drafts.onGiven(key, (back) => {
      const typed = words$.current;
      const next = typed.trim() ? `${plainText(back.parts)}\n\n${typed}` : plainText(back.parts);
      const theirs = filesOf(back);
      named$.current = [...back.parts.filter(named), ...named$.current];
      put(next, { chips: [...theirs.chips, ...files$.current.chips], ids: [...new Set([...theirs.ids, ...files$.current.ids])] });
      fileStore.restore(HOME_DRAFT, theirs.ids);
      if (back.error) setError(back.error);
      return draftNow();
    });
    releaseDraft.current = release;
    return release;
  }, [drafts, key]);
  const typed = (next: string, kept = files$.current) => {
    if (submitted.current) return;
    named$.current = partsOf(next, named$.current).filter(named);
    put(next, kept);
    drafts.keepDraft(run, key, draftNow());
  };

  const projects = useSyncExternalStore(lists.subscribe, () => lists.get().projects);
  const allRows = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  const rows = allRows as ModelRow[];
  const record = projects.find((each) => each.id === project);
  const isFolderProject = record?.kind === "folder";
  const { groups, choice, model, agent, account, blocked: accountBlocked, accounts, pick: pickChoice, logins, login, on, canPick } =
    useStartAgent(run, connected, record, latestOf(rows, project ?? null));

  const [repo, setRepo] = useState<RepoInfo | null>(null);
  const [base, setBase] = useState<string | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [modelOpen, setModelOpen] = useState(false);
  useEffect(() => {
    if (connected && project && !isFolderProject) void run(["projects", "branches", project]).then((reply) => reply.ok && setRepo(reply.repo));
  }, [connected, project, isFolderProject]);
  const listed = repo ? baseBranches(repo) : [];
  const more = repo ? baseBranches(repo, "*").filter((each) => !listed.includes(each)) : [];
  const local = listed.filter((each) => repo?.branches.includes(each));
  const [carry, setCarry] = useState(false);
  const [picked, setPicked] = useState<{ workIn: WorkIn; worktree: string | null } | null>(null);
  const { workIn, worktree } = picked ?? savedWorkIn(record, repo?.worktrees);
  const localHolder = project && !isFolderProject && workIn === "local"
    ? allRows.find((r) => !r.archived && !r.worker && !r.noteChat && r.project === project && r.local)
    : undefined;
  // Existing worktree with none to work in waits for one, never saved without it; a save signed as Settings' are,
  // and refused, the saved one shows again.
  const savePlace = (next: WorkIn, path?: string) => {
    const pick = workInPick(record, repo?.worktrees, next, path);
    const mine = { workIn: next, worktree: pick?.worktree ?? null };
    setPicked(mine);
    if (!pick || !project) return;
    const pk = macNow();
    void signed(["projects", "set", project, "--work-in", pick.arg]).then((reply) => {
      if (reply.ok) return showProject(pk, project, { work_in: reply.project.work_in, work_in_worktree: reply.project.work_in_worktree });
      setPicked((now) => (now === mine ? null : now));
      setError(`Couldn't save where this project's chats work: ${failure(reply)}`);
    });
  };
  const PLACES = Object.keys(WORK_IN_WORDS) as WorkIn[];
  const WORK_IN = PLACES.map((each) => WORK_IN_WORDS[each]);
  const pickWorkIn = () =>
    picker({ title: "Work in", options: WORK_IN, selected: PLACES.indexOf(workIn) }).then((at) => at !== null && savePlace(PLACES[at]!));
  // Rust's list already leaves out the project's own checkout.
  const others = repo?.worktrees ?? [];
  const pickWorktree = () =>
    picker({ title: "Worktree", options: others.map((each) => each.branch ?? each.path.split("/").pop()!), selected: others.findIndex((each) => each.path === worktree), Icon: Branch }).then((at) => at !== null && others[at] && savePlace("existing", others[at].path));
  // The agent's levels for the model, the one a start there runs at, and held; a pick only goes when it differs.
  const levels = agent?.levels ? models.levelsOf(agent.levels, agent.provider, choice?.model, groups) : [];
  const [level, setLevel] = useState<PermissionLevel | null>(null);
  const usual = agent?.level && levels.includes(agent.level) ? agent.level : (levels[0] ?? "ask");
  const shownLevel = level && levels.includes(level) ? level : usual;
  const [overnight, setOvernight] = useState(false);
  // The + sheet: attachments, then the level and Overnight, kept on this page and sent with the start [D50 D76].
  const [plusOpen, setPlusOpen] = useState(false);
  const [greeting] = useState(() => HOME_WORDS.greeting(new Date().getHours()));
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  const [focused, setFocused] = useState(false);
  const navigation = useNavigation<NativeStackNavigationProp<Screens, "start">>();
  useEffect(() => navigation.addListener("transitionEnd", ({ data }) => {
    if (!data.closing) inputRef.current?.focus();
  }), [navigation]);
  const levelOf = useLevel("", undefined, { levels, level: shownLevel, held: agent?.held === true, set: setLevel });
  const add = (picked: Picked[]) => picked.forEach((each) => fileStore.attach(HOME_DRAFT, each, choice?.provider));
  useImagePaste(focused, (picked) => add([picked]));
  const photos = () => {
    void ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.fileName || `Image.${each.mimeType?.split("/")[1] ?? "jpg"}`, mime: each.mimeType, size: each.fileSize }))), () => setError("Couldn't open your photos"));
  };
  const documents = () => {
    void DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true }).then((got) => !got.canceled && add(got.assets.map((each) => ({ uri: each.uri, name: each.name, mime: each.mimeType, size: each.size }))), () => setError("Couldn't open Files"));
  };
  const byName = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  const showProjectPicker = Boolean(project || folder || byName.length);
  const pickProject = () =>
    picker({ title: "Project", options: [...byName.map((each) => each.name), "No project"], selected: project ? byName.findIndex((each) => each.id === project) : folder ? -1 : byName.length }).then((at) => {
      if (at === null) return;
      if (at < byName.length) byName[at]!.id !== project && onProject({ id: byName[at]!.id, name: byName[at]!.name });
      else if (at === byName.length && (project || folder)) onProject(null);
    });
  const switchBranch = () =>
    picker({ title: "Branch", options: local, selected: local.indexOf(switching ?? repo?.current ?? ""), Icon: Branch, note: "Your project's checkout switches to the one you pick." }).then((at) => {
      const next = at === null ? undefined : local[at];
      if (!next || !project || next === repo?.current) return;
      setSwitching(next);
      setError(null);
      void signed(["source", "--project", project, "switch", next]).then((reply) => {
        if (!reply.ok) return (setSwitching(null), setError(failure(reply)));
        void run(["projects", "branches", project]).then((fresh) => (fresh.ok && setRepo(fresh.repo), setSwitching(null)));
      });
    });
  const pickBase = () => {
    const all = [...listed, ...more];
    const lines = all.map((each) => (repo ? aheadBehind(repo, each) : undefined));
    void picker({ title: "Base branch", options: listed, more, lines, selected: all.indexOf(base ?? repo?.current ?? ""), Icon: Branch, note: "New work branches off the one you pick." }).then((at) => at !== null && all[at] && setBase(all[at]));
  };
  const carryShown = !!project && !isFolderProject && workIn === "worktree" && carries(repo, base);

  const start = () => {
    const message = words$.current.trim();
    const draft = draftNow();
    const withFiles = draft.attachmentIds.length > 0 || files$.current.chips.length > 0;
    const parts = payload(draft.parts, draft.attachmentIds);
    const sentFiles = readyNow();
    if (submitted.current || (!message && !withFiles) || !choice || accountBlocked || localHolder) return;
    // The Mac reads words that start with `--` as a flag, so it refuses them.
    if (message.startsWith("--")) return (haptic.warning(), setError("A message can't start with --"));
    submitted.current = true;
    releaseDraft.current();
    haptic.light();
    setError(null);
    const rev = drafts.revOf(key);
    const cid = newId();
    const op = ["start", sessionId(), ...place, "--cid", cid, "--draft", JSON.stringify(draft), "--draft-rev", String(rev), "--text", message, ...(parts ? ["--parts", parts] : []), "--backend", choice.provider, ...(account === undefined ? [] : ["--account", account]), "--model", choice.model, ...(choice.effort ? ["--effort", choice.effort] : []), ...(choice.fast ? ["--fast"] : []), ...(!project || isFolderProject ? [] : workIn === "local" ? ["--local"] : workIn === "existing" ? ["--local", "--cwd", worktree!] : [...(base ? ["--base", base] : []), ...(carryShown && carry ? ["--carry-changes"] : [])]), ...(agent && !agent.held && shownLevel !== agent.level ? ["--level", shownLevel] : []), ...(overnight ? ["--overnight"] : [])];
    // Kept before the field empties, so a give-back by any way takes this copy once, and nothing typed since.
    // With no connection it waits, kept, and goes in turn once the computer is back [D98].
    const entry = uncertain.keepGoing(key, { cid, kind: "start", op, draft, rev, at: Date.now(), ...(connected ? {} : { offline: true, reached: false }) });
    named$.current = [];
    setMenu(null);
    put("", NO_FILES);
    fileStore.sent(HOME_DRAFT, sentFiles);
    drafts.keepDraft(run, key, EMPTY_DRAFT);
    // Its thread opens now on the message; the start is signed and run behind it, as the desktop's.
    const from = project && !isFolderProject && workIn === "worktree" ? base ?? repo?.current : null;
    const started = begin(macNow(), key, { project, folder, name }, entry, connected, from ? { base: from, cli: agent?.label ?? null } : undefined);
    onStarted(started.id, started.title);
  };

  const blank = words.trim() === "" && files.ids.length + files.chips.length + home.tiles.length === 0;
  // Why Start waits, in the desktop's words for its Send.
  const uploading = home.tiles.some((each) => home.all.get(each)?.state !== "ready" && home.all.get(each)?.state !== "failed");
  // With no connection a chat starts from what the phone holds: a project's new or existing worktree needs the computer's branches.
  const waits = !connected && project && !isFolderProject && workIn !== "local" ? COMPOSER_WORDS.reconnecting : localHolder ? `${localHolder.title || "Another chat"} works in the local checkout.` : accountBlocked ?? (groups && !choice ? HOME_WORDS.pickModel : uploading ? COMPOSER_WORDS.uploading : project && !isFolderProject && workIn === "existing" && !worktree ? "Pick a worktree first" : undefined);
  const off = blank || !choice || waits !== undefined;
  const inside = others.find((each) => each.path === worktree);
  const branch = workIn === "local" ? (switching ?? repo?.current ?? "No branch") : workIn === "existing" ? (inside ? (inside.branch ?? inside.path.split("/").pop()!) : "Pick a worktree") : (base ?? repo?.current ?? HOME_WORDS.pickBranch);
  // Dictated words go in at the caret, spaced off what's around them [D163]; ↑ while dictating starts the chat with them.
  const putAt = (said: string, chip?: Named) => {
    const { next, caret: after } = spliceAt(words$.current, Math.min(caret.current, words$.current.length), said);
    if (chip) named$.current = [...named$.current, chip];
    caret.current = after;
    setPlaced(after);
    typed(next);
  };
  /** A chip from the + sheet where the caret last was, spaced off what's around it. */
  const insert = (chip: Named) => putAt(`${chip.label} `, chip);
  // The `/` or `@` the caret is just after, at a word's start, and what's typed after it, as the session composer's.
  const lookAt = (at: number) => {
    caret.current = at;
    if (at === placed) setPlaced(undefined);
    const hit = /(^|\s)([@/])([^\s@/]*)$/.exec(words$.current.slice(0, at));
    // A `/` menu opening asks for the commands again: Settings › Plugins may have changed since.
    if (hit?.[2] === "/" && menu?.kind !== "/") setOpened((times) => times + 1);
    setMenu(hit ? { kind: hit[2] as "/" | "@", query: hit[3]!, from: at - hit[3]!.length - 1 } : null);
  };
  // iOS tells the change before the caret's move: the caret moves with it.
  const edit = (next: string) => {
    const at = Math.max(0, Math.min(next.length, caret.current + next.length - words$.current.length));
    typed(next);
    lookAt(at);
  };
  /** The trigger and what's typed after it give way to `put` (a chip's label, and a space). */
  const replace = (put: string, chip?: Named) => {
    if (!menu) return;
    const now = words$.current;
    const next = now.slice(0, menu.from) + put + now.slice(caret.current);
    if (chip) named$.current = [...named$.current, chip];
    caret.current = menu.from + put.length;
    setPlaced(caret.current);
    setMenu(null);
    typed(next);
  };
  // Home's agent and project, as the desktop's New chat asks them: loading till the models are read, none with no model [D178].
  const { listed: commands, chats } = useCommands(HOME_DRAFT, project ?? folder, opened, { backend: groups ? (choice?.provider ?? null) : undefined, project });
  const extra = [OVERNIGHT];
  /** A `/` or + pick: /overnight turns the page's on or off; an instant one needs a chat, as the desktop's; any other goes in as its chip. */
  const pickCommand = (command: Command, put: (chip: Named) => void) => {
    if (command.id === OVERNIGHT.id) return (replace(""), setOvernight(!overnight));
    if (command.instant) return (replace(""), setError("Send a message before compacting."));
    put({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label });
  };
  const under = useUnderSheet();
  const spaceKey = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  const bg = useSyncExternalStore(computers.subscribe, () => {
    const pk = macNow();
    if (project) return pageTint(findSpaceFor(pk, project, null));
    if (spaceKey !== INBOX_SPACE) {
      const at = spaceKey.indexOf(":");
      if (at > 0) {
        const sp = computers.get()[spaceKey.slice(0, at)]?.spaces.find((s) => s.id === spaceKey.slice(at + 1));
        if (sp) return pageTint(sp);
      }
    }
    return pageTint(findSpaceFor(pk, null, null));
  });
  const voice = useMic({ run, onText: putAt, empty: blank, connected, onSend: choice && waits === undefined ? start : undefined, style: cs.waits });
  return (
    <View style={{ flex: 1, backgroundColor: bg }}>
      <View collapsable={false} style={{ height: 0 }} />
      {/* The composer at the bottom as the session's, the hero centred in the space above [D121]. */}
      {/* On the keyboard's own track as the session's [D48 D64]: the composer rides it, the hero half as far, staying centred above. */}
      {/* A tap on the space above puts the keyboard away, as the Claude app's. */}
      <Pressable style={{ flex: 1, paddingTop: head }} onPress={Keyboard.dismiss} accessible={false} onLayout={({ nativeEvent: { layout } }) => (room.value = layout.height)}>
        <Reanimated.View style={[st.hero, rise]}>
          <View style={st.heroBody} onLayout={({ nativeEvent: { layout } }) => (tall.value = layout.height)}>
            <BrigadierMark className="size-16 text-foreground" />
            <Text style={st.heroText}>{greeting}</Text>
          </View>
        </Reanimated.View>
      </Pressable>
      <TopFade top={top} head={head} bg={bg} />
      <Reanimated.View style={ride}>
      <SafeAreaView edges={{ bottom: "maximum" }} style={cs.column}>
        {/* Why Start waits: the desktop's tip for its Send, which a phone can't hover. */}
        {waits && !accountBlocked && waits !== COMPOSER_WORDS.reconnecting && !blank ? <Text style={cs.waits}>{waits}</Text> : null}
        {voice.notice}
        {held.map((entry) => (
          <View key={entry.cid} style={cs.going}>
            <Text style={cs.goingText} numberOfLines={2}>{textOf(entry.op) || plainText(entry.draft.parts)}</Text>
            {/* None held here is on its way: one kept with no answer (a relaunch mid-way) couldn't be confirmed. */}
            {entry.offline ? <Text style={cs.muted}>{waitingFor(computers.get()[macNow()]?.name ?? "")}</Text> : <Text style={cs.error}>{entry.stuck ?? UNCONFIRMED}</Text>}
            <View style={cs.actions}>
              {!entry.left && <Link title="Try again" disabled={live.get(entry.op[1]!)?.busy || !connected} onPress={() => { const started = keep(entry); again(started.id); onStarted(started.id, started.title); }} />}
              {/* One no computer has heard of comes back into the field from here. */}
              <Link title="Discard" disabled={live.get(entry.op[1]!)?.busy || (!connected && !entry.offline)} onPress={() => (entry.offline && !connected ? drafts.takeBack(run, key, { cid: entry.cid, ...entry.draft }) : discard(keep(entry).id))} />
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
        {accountBlocked ? (
          <View style={cs.going}>
            <Text style={cs.error} accessibilityLiveRegion="polite">{accountBlocked}</Text>
            {canPick ? <View style={cs.actions}><Link title="Choose agent" onPress={() => setModelOpen(true)} /></View> : null}
          </View>
        ) : null}
        {localHolder ? (
          <View style={cs.going}>
            <Text style={cs.error} accessibilityLiveRegion="polite">{`${localHolder.title || "Another chat"} works in the local checkout. Start this chat in a new worktree.`}</Text>
            <View style={cs.actions}><Link title="New worktree" onPress={() => savePlace("worktree")} /></View>
          </View>
        ) : null}
        {/* The project strip on the card's top edge, as the desktop's rail and the session's [D104 D157]; the branch pill held unseen in its place until the first read. */}
        {/* The `/` and `@` lists in the rail's place, as the session composer's. */}
        {menu?.kind === "/" ? (
          <Commands listed={commands} extra={extra} query={menu.query} onPick={(command) => pickCommand(command, (chip) => replace(`${chip.label} `, chip))} />
        ) : menu?.kind === "@" ? (
          <Mentions id={HOME_DRAFT} project={project} query={menu.query} onPick={(item) => replace(`${item.label} `, { kind: "mention", id: item.id, type: item.type as Extract<Named, { kind: "mention" }>["type"], label: item.label })} />
        ) : (showProjectPicker || notices.length > 0) && <Glass style={cs.rail}>
          {notices.map((notice) => <NoticeRow key={notice.id} notice={notice} />)}
          {showProjectPicker && <ScrollView horizontal keyboardShouldPersistTaps="handled" showsHorizontalScrollIndicator={false} style={notices.length > 0 && cs.ruled} contentContainerStyle={st.bar}>
            <Pill label={`Project: ${name || "No project"}`} onPress={pickProject} style={{ maxWidth: space(60) }}>
              <ProjectBadge project={record} />
              <Text style={st.pillText} numberOfLines={1}>{name || (folder ? folder.split("/").pop() : "No project")}</Text>
            </Pill>
            {project && !isFolderProject ? (
              <Pill label={`Work in: ${WORK_IN_WORDS[workIn]}`} onPress={pickWorkIn} style={{ maxWidth: space(60) }}>
                <Text style={st.pillText} numberOfLines={1}>{WORK_IN_WORDS[workIn]}</Text>
              </Pill>
            ) : null}
            <View style={!repo && { display: project && !isFolderProject ? "flex" : "none", opacity: 0 }} pointerEvents={repo && !isFolderProject ? "auto" : "none"}>
              <Pill label={`${workIn === "existing" ? "Worktree" : "Branch"}: ${branch}`} disabled={workIn === "existing" ? others.length === 0 : !!switching || (workIn === "local" && !connected) || listed.length === 0} onPress={workIn === "existing" ? pickWorktree : workIn === "local" ? switchBranch : pickBase} style={{ maxWidth: space(80) }}>
                <Branch className="size-icon-md text-foreground" />
                <Text style={st.pillText} numberOfLines={1}>{branch}</Text>
              </Pill>
            </View>
            {carryShown ? (
              <View style={st.carry}>
                <Switch label={HOME_WORDS.carry} on={carry} onChange={setCarry} />
                <Text style={st.effort} numberOfLines={1} onPress={() => setCarry(!carry)} accessible={false}>{HOME_WORDS.carry}</Text>
              </View>
            ) : null}
          </ScrollView>}
        </Glass>}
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
          <Field input={inputRef} words={words} chips={named$.current} shell={false} placeholder={overnight ? "What should be done by morning?" : COMPOSER_WORDS.placeholder} dim={voice.up} caret={placed} onChange={edit} onCursor={lookAt} onFocus={setFocused} />
          {/* Why there's no model, over the footer, so the footer stays one row. */}
          {!error && !accountBlocked && groups && !choice ? <Text style={cs.status} numberOfLines={2}>{HOME_WORDS.noModel}</Text> : null}
          <View style={cs.footer}>
            <PlusButton onPress={() => (setMenu(null), setOpened((times) => times + 1), setPlusOpen(true))} />
            {/* The model alone, as the session's: its login is in the sheet, never on the pill [D127]. */}
            {choice || canPick ? (
              <Pill label={`Model: ${model?.name ?? choice?.model ?? HOME_WORDS.pickModel}${choice?.fast ? ", Fast" : ""}${choice?.effort ? `, ${effortLabel(choice.effort)}` : ""}`} open={modelOpen} disabled={!canPick} onPress={() => setModelOpen(true)} style={filled}>
                <ProviderMark mark={agent?.mark} />
                <Text style={st.pillText} numberOfLines={1}>{model?.name ?? choice?.model ?? HOME_WORDS.pickModel}</Text>
                {choice?.fast ? <Bolt className="size-icon-xs text-glyph-5" /> : null}
                {choice?.effort ? <Text style={st.effort} numberOfLines={1}>{effortLabel(choice.effort)}</Text> : null}
              </Pill>
            ) : null}
            <View style={cs.end}>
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
            listed={commands}
            chats={chats}
            onCommand={(command) => pickCommand(command, insert)}
            onChat={(chat) => insert({ kind: "mention", id: chat.id, type: "chat", label: chat.label })}
          />
        ) : null}
        {modelOpen && groups ? <ModelSheet groups={groups} value={choice ?? { provider: agent?.provider ?? "", model: "", effort: null }} accounts={accounts} logins={logins} on={on} onLogin={login} onPick={pickChoice} onClose={() => setModelOpen(false)} /> : null}
      </SafeAreaView>
      </Reanimated.View>
    </View>
  );
}

const st = StyleSheet.create({
  // The hero: items-center gap-6 px-4; its words text-hero, normal, tracking-hero.
  hero: { flex: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: space(4) },
  heroBody: { alignItems: "center", gap: space(6) },
  heroName: { textDecorationLine: "underline", textDecorationStyle: "dotted", textDecorationColor: color.mutedForeground },
  heroText: { ...text.hero, fontWeight: fontWeight.normal, letterSpacing: tracking.hero * text.hero.fontSize, color: color.foreground, textAlign: "center" },
  // UtilityBar: px-1 py-1.25, its pills gap-2.
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(1), paddingVertical: space(1.25) },
  // A rail pill's bright words (RAIL_PILL), and the model pill's as compose/Model.tsx draws them.
  pillText: { ...text.sm, color: color.foreground, flexShrink: 1 },
  effort: { ...text.sm, color: color.mutedForeground, flexShrink: 0 },
  carry: { flexDirection: "row", alignItems: "center", gap: space(1.5), paddingHorizontal: space(1) },
});
