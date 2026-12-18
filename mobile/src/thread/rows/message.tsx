// The messages, after the desktop's components/thread/message.tsx and peers/message.tsx.
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Alert, Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { PASTE_LABEL, PR_FIX } from "../../../../app/shared/chips";
import { UNKNOWN_SESSION, sentByCaption } from "../../../../app/shared/peers";
import { kindOf, waitingFor } from "../../../../app/shared/session/composer";
import type { Item, SentFile, Session } from "../../../../app/shared/thread";
import { datedAfter, datedWords, sentAt } from "../../../../app/shared/words";
import { type Draft, plainText } from "../../../../app/shared/draft";
import { type ComposerRow, inThread } from "../../../../app/shared/session/queued";
import { launching, type Line as ThreadLine, markSentDrawn, pendingSetup, threadActivity } from "../../../../app/shared/lines";
import { sends } from "../../../../app/shared/session/sent";
import { copiedReply, tidy } from "../../../../app/shared/markdown";
import { NOTE_WORDS } from "../../../../app/shared/notes";
import { failure } from "../../../../app/shared/session/run";
import { CopyButton, ToggleIconButton } from "../../Button";
import { haptic } from "../../haptics";
import { Card, Link, type Named, named, OnItsWay, st as cs } from "../../compose/parts";
import { retryWords } from "../../../../app/shared/rows";
import { SetupRow } from "./setup";
import { WorkHeader } from "./work";
import { again, discard, heldIn, type Starting as StartingNow, starts, textOf } from "../../start/starting";
import { forMac, newId } from "../../compose/state";
import { computers, lists, thread } from "../../mac/mac";
import { ReplyImages } from "../../powers/View";
import { sheet } from "../../sheets/open";
import { settings } from "../../settings/state";
import { color, radius, space, spacing, text } from "../../theme";
import { AttachmentSheet } from "../Attachment";
import { ThreadImage } from "../Image";
import { Markdown } from "../Markdown";
import { AnswerRefs } from "../Refs";
import { BranchAlt, Chat, ChevronRightAlt, Cursor, EditPencil, FileDocument, FileImage, Lightbulb, Paperclip, StickyNote } from "../../../../app/ui/src/icons";
import { Box, Line, Live, Opening, RowIcon, s, StepIcon, useKept, Words } from "./parts";
import { STARTING_CONVERSATION, STATUS_LINES, STILL_STARTING, workingWord } from "../../../../app/shared/session/turn";
import { BrigadierMark } from "../../../../app/ui/src/onboarding/mark";
import { useStill } from "../../Loader";

type Message = Extract<Item, { kind: "message" }>;

/** A user's message past this many lines folds with Show more. */
const FOLD_LINES = 20;

/**
 * Messages on their way, after the thread's last row, as the desktop's SentBubbles: in their row's gap, dated as it
 * will be, so the row takes a bubble's place without a shift [D30]. Rust's queue may show one instead: never both.
 */
/** `session` is null before the thread's first rows come: what's sent meanwhile still shows. */
export function SentBubbles({ id, session, tail, onSent }: { id: string; session: Session | null; tail?: ThreadLine; onSent: () => void }) {
  const { uncertain } = forMac();
  const going = useSyncExternalStore(uncertain.subscribe, () => uncertain.goingOf(id));
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id));
  const queued = (row as ComposerRow | undefined)?.queue?.items;
  const delivered = inThread(session);
  const shown = sends(going).filter((each) => !delivered.has(each.cid) && !queued?.some((item) => item.id === each.cid));
  // A new one sent here is brought into view, as the desktop's follow.ts glides to a send.
  const count = useRef(shown.length);
  useEffect(() => {
    if (shown.length > count.current) onSent();
    count.current = shown.length;
  });
  let previous: { sentAt?: number } | undefined = session?.items.findLast((item) => item.kind === "message");
  const start = useSyncExternalStore(starts.subscribe, () => starts.get().get(id));
  const held = start && heldIn(start, session);
  if (start && !start.back && !held) markSentDrawn(start.entry.cid);
  const first = start && !start.back && !held ? (
    <View key={start.entry.cid} style={{ paddingTop: space(8) }}>
      <Bubble keep={start.entry.cid} text={textOf(start.entry.op) || plainText(start.entry.draft.parts)} time={start.entry.at} />
    </View>
  ) : null;
  // Keep the start under the message until its own turn takes over in this render.
  const blocked = start && !start.back && (start.error || start.entry.offline);
  const waiting = start && !start.back && !blocked && !session?.turns.some((turn) => turn.id === start.entry.cid) ? start : null;
  const told = session?.setup?.after === null ? session.setup : null;
  const setup = told ? (waiting ? launching(told, waiting.worktree?.cli ?? null) : told) : waiting?.worktree ? pendingSetup(waiting.worktree.base) : null;
  const last = session?.turns.at(-1);
  const line = threadActivity(tail, last, session?.after, row);
  const status = row?.state === "retrying" ? { words: retryWords(row.reason), live: true } : STATUS_LINES[row?.state ?? ""];
  let progress: ReactNode;
  if (setup) {
    progress = (
      <View style={{ gap: space(3) }}>
        {waiting && <WorkHeader turn={{ id: waiting.entry.cid, status: "running", startedAt: Infinity, endedAt: null }} work={undefined} open={null} onToggle={() => {}} />}
        <SetupRow keep={id + ":setup"} setup={setup} />
      </View>
    );
  } else if (status) progress = status.live ? <Live>{status.words}</Live> : <Text style={cs.muted}>{status.words}</Text>;
  else if (waiting) progress = <Live>{STARTING_CONVERSATION}</Live>;
  else if (line === "starting") progress = <Text style={cs.muted}>{STILL_STARTING}</Text>;
  else if (line) progress = <ThinkingLine turn={last?.id} />;
  const activity = (progress || blocked) && (
    <View key="progress" style={{ paddingTop: space(3), gap: space(3) }}>
      {progress}
      {blocked && <Starting start={start} />}
    </View>
  );
  const lastItem = session?.items.at(-1);
  const afterUser = lastItem?.kind === "message" && lastItem.role === "user";
  return [first, activity, ...shown.map((each, index) => {
    markSentDrawn(each.cid);
    const dated = datedAfter(previous, each.at);
    previous = { sentAt: each.at };
    const words = (each.op[0] === "send" ? each.op[2] : undefined) ?? plainText(each.draft.parts);
    // Match UserBubble's gap and Copy row height so the real row takes its place without shifting.
    const padTop = !dated && (index > 0 || afterUser) ? space(3) : space(8);
    const actions = each.stuck || each.offline ? <OnItsWay id={id} entry={each} /> : <CopyButton text={words} copied="Message copied" size="xs" tint={color.mutedForeground} />;
    return (
      <View key={each.cid} style={{ paddingTop: padTop }}>
        {dated && <Text style={[s.row, s.label, { textAlign: "center", paddingBottom: space(3) }]}>{datedWords(each.at!)}</Text>}
        <Bubble keep={each.cid} text={words} time={each.at} actions={actions} />
      </View>
    );
  })];
}

/** Under a start's message: waiting for its computer, or why it didn't go with Try again and Discard. */
function Starting({ start }: { start: StartingNow }) {
  if (start.error) {
    return (
      <View style={{ gap: 4, flexShrink: 1 }}>
        <Text style={cs.error}>{start.error}</Text>
        <View style={cs.actions}>
          {start.entry.left ? null : <Link title="Try again" disabled={start.asking || start.busy} onPress={() => again(start.id)} />}
          <Link title="Discard" disabled={start.asking || start.busy} onPress={() => discard(start.id)} />
        </View>
      </View>
    );
  }
  if (start.entry.offline && !start.asking) {
    return (
      <View style={{ gap: 4, flexShrink: 1 }}>
        <Text style={cs.muted}>{waitingFor(computers.get()[start.pk]?.name ?? "")}</Text>
        <View style={cs.actions}><Link title="Discard" disabled={start.busy} onPress={() => discard(start.id)} /></View>
      </View>
    );
  }
  return null;
}

/** The user's message: its files over it, and over those "PR fix" when it asks to repair a PR [D171, D2107]. */
export function UserBubble({ item, under = false }: { item: Message; /** Another message right under it [D193]. */ under?: boolean }) {
  // Its commands and mentions drawn in place as the desktop's UserBubble draws them [D2107, D140].
  const chips = useMemo(() => {
    const parts = item.draft?.parts;
    if (!parts?.some(named)) return null;
    const list: Named[] = [];
    return { list, markdown: parts.map((part) => (typeof part === "string" ? part : named(part) ? `[@](chip:${list.push(part) - 1})` : "")).join("") };
  }, [item.draft]);
  const words = item.draft?.shell ? "```sh\n" + item.draft.shell + "\n```" : (chips?.markdown ?? item.text);
  const files = item.files ?? [];
  // The desktop shows an image or paste chip in the text instead [D2107]; the phone draws those above.
  const fix = item.draft?.parts.some((part) => typeof part !== "string" && part.kind === "paste" && PR_FIX.test(part.preview ?? ""));
  const above = (files.length > 0 || fix) && (
    <>
      {files.length > 0 && <Files files={files} />}
      {fix && <Text style={st.time}>PR fix</Text>}
    </>
  );
  return <Bubble keep={item.id} text={words} chips={chips?.list} time={item.sentAt} files={above || undefined} action={item.draft?.a2ui} actions={<UserActions item={item} />} under={under} />;
}

/** Under the user's message, as the desktop's: Copy, and Edit, our rewind to it, where Rust says one can go back there [D86]. */
function UserActions({ item }: { item: Message }) {
  const id = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const can = useSyncExternalStore(thread.subscribe, () => Boolean(item.cid && thread.get()?.session?.rewind?.includes(item.cid)));
  return (
    <>
      <CopyButton text={item.draft?.shell ? `!${item.draft.shell}` : item.text} copied="Message copied" size="xs" tint={color.mutedForeground} />
      {id && can && item.cid ? (
        <ToggleIconButton label="Edit message" on={false} size="xs" onPress={() => sheet.set({ id, kind: "rewind", cid: item.cid!, text: item.text, draft: item.draft })}>
          <RowIcon icon={EditPencil} size={15} />
        </ToggleIconButton>
      ) : null}
    </>
  );
}

/** A message's files, over its bubble, as the desktop's SentAttachments: images as squares, others as cards. */
function Files({ files }: { files: readonly SentFile[] }) {
  const stacked = useSyncExternalStore(settings.subscribe, () => settings.get()?.message_layout === "stacked");
  const owner = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const [open, setOpen] = useState<SentFile | null>(null);
  // The viewer goes between the message's images, as the desktop's gallery.
  const set = files.filter((file) => file.mime.startsWith("image/")).map((file) => ({ attachment: file.id, mime: file.mime, label: file.name }));
  return (
    <View style={[st.files, stacked && { justifyContent: "flex-start", alignSelf: "stretch" }]} accessibilityLabel="Attachments">
      {open && owner ? <AttachmentSheet owner={owner} file={open} onClose={() => setOpen(null)} /> : null}
      {files.map((file) => {
        if (file.mime.startsWith("image/")) {
          return (
            <View key={file.id} style={st.image}>
              <ThreadImage attachment={file.id} mime={file.mime} label={file.name} set={set} style={StyleSheet.absoluteFill} />
              <View pointerEvents="none" style={st.ring} />
            </View>
          );
        }
        const kind = file.mime.startsWith("text/") || file.mime === "application/pdf" ? FileDocument : file.mime.startsWith("image/") ? FileImage : Paperclip;
        return <Card key={file.id} icon={<RowIcon icon={kind} size={17} tint={color.foreground} />} title={file.pasted ? PASTE_LABEL : file.name} detail={kindOf(file.name, file.mime)} onPress={() => setOpen(file)} />;
      })}
    </View>
  );
}

/**
 * The user's bubble on the right, its Markdown with every line break kept [D85]: `files` over it, its time under it,
 * folding past 20 lines with Show more.
 */
function Bubble({ keep, text: words, chips, time, files, action, actions, under = false }: { keep: string; text: string; /** What its `chip:n` links draw. */ chips?: readonly Named[]; time?: number; files?: ReactNode; action?: Draft["a2ui"]; /** After its time: Copy, Edit. */ actions?: ReactNode; /** Another message right under it: its row shows on a tap, so the two stack [D193]. */ under?: boolean }) {
  const stacked = useSyncExternalStore(settings.subscribe, () => settings.get()?.message_layout === "stacked");
  const [shown, setShown] = useState(false);
  const [more, setMore] = useKept(`${keep}:more`);
  const lines = words.split("\n");
  const folds = lines.length > FOLD_LINES;
  const reader = useScreenReader();
  const bubble = words.trim() !== "" || !files;
  // Only a bubble can be tapped to show them: a message of only files, or one VoiceOver reads, keeps its row in view.
  const tucked = under && bubble && !reader && !action;
  const bubbleStyle = [st.bubble, stacked && { alignSelf: "stretch" as const }];
  return (
    <View style={[st.user, stacked && st.stacked]}>
      <View style={[st.column, stacked && st.stacked]}>
        {files}
        {/* A message of only files (a paste, an image) has no bubble under them. */}
        {action ? (
          <View style={bubbleStyle}>
            <Opening keep={`${keep}:widget-response`} label={words} detail={<Box title="Submitted JSON"><Text selectable style={s.code}>{JSON.stringify(action, null, 2)}</Text></Box>}>
              <StepIcon icon={Cursor} />
              <Words verb={words} />
            </Opening>
          </View>
        ) : bubble && (
          <Pressable accessible={false} disabled={!tucked} onPress={() => setShown(!shown)} style={bubbleStyle}>
            {/* A fold cut through a fence leaves it open, so it offers no Copy of half its code (as a reply still streaming). */}
            <Markdown bubble chips={chips} keep={keep} streaming={folds && !more} text={folds && !more ? lines.slice(0, FOLD_LINES).join("\n") : words} />
            {folds && (
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={() => (haptic.soft(), setMore(!more))} hitSlop={6} style={st.more}>
                <Text style={st.time}>{more ? "Show less" : "Show more"}</Text>
                <View style={{ transform: [{ rotate: more ? "-90deg" : "90deg" }] }}><RowIcon icon={ChevronRightAlt} size={11} /></View>
              </Pressable>
            )}
          </Pressable>
        )}
        {/* In view: the phone has no hover to show them on; with a message right under it, on a tap [D193]. */}
        {(time !== undefined || actions) && (!tucked || shown) && (
          <View style={st.actions}>
            {time !== undefined && <Text style={[st.time, st.stamp]}>{sentAt(time)}</Text>}
            {actions}
          </View>
        )}
      </View>
    </View>
  );
}

/** Shared VoiceOver state across all message bubbles (one native bridge query + listener for the app lifetime). */
let screenReaderOn = false;
let screenReaderWatching = false;
const screenReaderListeners = new Set<() => void>();
function subscribeScreenReader(cb: () => void) {
  screenReaderListeners.add(cb);
  if (!screenReaderWatching) {
    screenReaderWatching = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((val) => {
      if (val !== screenReaderOn) {
        screenReaderOn = val;
        screenReaderListeners.forEach((fn) => fn());
      }
    });
    AccessibilityInfo.addEventListener("screenReaderChanged", (val) => {
      if (val !== screenReaderOn) {
        screenReaderOn = val;
        screenReaderListeners.forEach((fn) => fn());
      }
    });
  }
  return () => void screenReaderListeners.delete(cb);
}
function useScreenReader() {
  return useSyncExternalStore(subscribeScreenReader, () => screenReaderOn);
}

/** Another session's message, in the user's bubble, captioned with who sent it; never the user [D2034]. */
export function PeerBubble({ item }: { item: Message }) {
  const from = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === item.from));
  const worker = Boolean(from && from.worker?.parent === thread.get()?.id);
  const title = from ? from.title || "New chat" : UNKNOWN_SESSION;
  const caption = (
    <View style={st.caption}>
      <RowIcon icon={Chat} size={13} />
      <Text style={[text.peerCaption, st.captionText]} numberOfLines={1}>{sentByCaption(title, worker)}</Text>
    </View>
  );
  return (
    <View accessibilityLabel={`Message from ${title}:`}>
      <Bubble keep={`peer:${item.sentAt ?? 0}`} text={item.text} time={item.sentAt ?? 0} files={caption} />
    </View>
  );
}

/** The agent's message, an image path in it shown when tapped, its files and folders as refs; under a turn's final answer, its marks. */
export function AssistantMessage({ item, final }: { item: Pick<Message, "id" | "text" | "turnId"> & Partial<Pick<Message, "streaming" | "sentAt">>; final: boolean }) {
  const said = useMemo(() => tidy(item.text), [item.text]);
  return (
    <View style={{ gap: space(1.5) }}>
      <ReplyImages keep={item.id} streaming={item.streaming}>
        <AnswerRefs text={said} done={!item.streaming}>
          <Markdown text={said} keep={item.id} streaming={item.streaming} />
        </AnswerRefs>
      </ReplyImages>
      {final && <AnswerMarks time={item.sentAt} text={item.text} at={item.turnId} />}
    </View>
  );
}

/** A finished answer's marks, as the desktop's: its time, Copy, Fork from here (`at`, its turn) and Save as note. */
export function AnswerMarks({ time, text: words, at }: { time?: number; text: string; at: string }) {
  const id = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  if (time === undefined) return null;
  return (
    <View style={st.marks}>
      <Text style={[st.time, st.stamp, { color: color.faintForeground }]}>{sentAt(time)}</Text>
      <CopyButton text={copiedReply(words)} copied="Answer copied" size="xs" tint={color.mutedForeground} />
      {id ? (
        <ToggleIconButton label="Fork from here" on={false} size="xs" onPress={() => sheet.set({ id, kind: "fork", at })}>
          <RowIcon icon={BranchAlt} size={15} />
        </ToggleIconButton>
      ) : null}
      <SaveAsNote text={words} />
    </View>
  );
}

/** A new note of the project's with the reply's text, opened in the Notes sheet, as the desktop's note/save.tsx [D913 D921]. */
function SaveAsNote({ text: words }: { text: string }) {
  const id = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  const chat = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.noteChat);
  // A note's own chat writes its note itself.
  if (!id || chat) return null;
  const save = () => {
    const note = newId();
    void forMac().run(["note", id, "write", note, "", copiedReply(words)]).then((reply) => (reply.ok ? sheet.set({ id, kind: "notes", note }) : Alert.alert(failure(reply))));
  };
  return (
    <ToggleIconButton label={NOTE_WORDS.save} on={false} size="xs" onPress={save}>
      <RowIcon icon={StickyNote} size={15} />
    </ToggleIconButton>
  );
}

/** The live line while the agent works: the thought's newest heading if there is one, else its turn's working word [D177]. */
export function ThinkingLine({ heading, turn }: { heading?: string | null; turn: string | undefined }) {
  const words = heading || workingWord(turn);
  const still = useStill();
  const pulse = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) return;
    pulse.setValue(0);
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 850, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0, duration: 850, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [still, pulse]);
  const motion = still ? undefined : { transform: [{ scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.94, 1.08] }) }], opacity: pulse.interpolate({ inputRange: [0, 1], outputRange: [0.82, 1] }) };
  return (
    <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      {/* Brigadier's colourful intro mark animating while the agent works [D187]. */}
      <Animated.View style={motion}>
        <BrigadierMark spinning={!still} spectrum width={15} height={15} />
      </Animated.View>
      <Live key={words} style={{ flexShrink: 1 }}>{words}</Live>
    </View>
  );
}

/** A thought's line: its heading or first words, opening to the whole thought [D752]. */
export function ThoughtRow({ item }: { item: Extract<Item, { kind: "reasoning" }> }) {
  const words = item.heading || item.text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim() || "Thought";
  // A thought the CLI sent without its words (Claude's) has nothing to open.
  if (!item.text.trim())
    return (
      <Line>
        <StepIcon icon={Lightbulb} />
        <Words verb={words} />
      </Line>
    );
  return (
    <Opening keep={item.id} label={words} detail={<View style={{ paddingLeft: space(6) }}><Markdown text={item.text} keep={item.id} style={{ fontSize: 15, lineHeight: 20, color: color.mutedForeground }} /></View>}>
      <StepIcon icon={Lightbulb} />
      <Words verb={words} />
    </Opening>
  );
}

const st = StyleSheet.create({
  user: { alignItems: "flex-end", gap: space(1) },
  column: { maxWidth: "70%", alignItems: "flex-end", gap: space(1) },
  stacked: { width: "100%", maxWidth: "100%", alignItems: "flex-start" },
  bubble: { maxWidth: "100%", borderRadius: 20, backgroundColor: color.bubble, paddingHorizontal: space(4), paddingVertical: space(2.5) },
  files: { flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "flex-end", gap: space(2) },
  image: { width: spacing.attachmentSent, height: spacing.attachmentSent, overflow: "hidden", borderRadius: radius.surface, backgroundColor: color.muted },
  ring: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.surface, borderWidth: 1, borderColor: color.border },
  more: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: space(0.5), paddingTop: space(1) },
  actions: { flexDirection: "row", alignItems: "center", gap: space(3), marginBottom: space(1) },
  time: { fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  stamp: { paddingRight: space(1.5) },
  marks: { flexDirection: "row", alignItems: "center", gap: space(3), marginLeft: -space(1), paddingLeft: space(1.5) },
  caption: { flexDirection: "row", alignItems: "center", gap: space(1), maxWidth: "100%" },
  captionText: { flexShrink: 1, color: color.mutedForeground },
});
