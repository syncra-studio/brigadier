// The messages, after the desktop's components/thread/message.tsx and peers/message.tsx.
import type { ReactNode } from "react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AccessibilityInfo, Alert, Animated, Easing, Pressable, StyleSheet, Text, View } from "react-native";
import { PASTE_LABEL, PR_FIX } from "../../../../app/shared/chips";
import { UNKNOWN_SESSION, sentByCaption } from "../../../../app/shared/peers";
import { kindOf } from "../../../../app/shared/session/composer";
import type { Item, SentFile, Turn } from "../../../../app/shared/thread";
import { thoughtTitle, userMessageText } from "../../../../app/shared/thread-rows";
import { sourcesWords } from "../../../../app/shared/session/sources";
import { sentAt } from "../../../../app/shared/words";
import type { Draft } from "../../../../app/shared/draft";
import { copiedReply, tidy } from "../../../../app/shared/markdown";
import { NOTE_WORDS } from "../../../../app/shared/notes";
import { failure } from "../../../../app/shared/session/run";
import { CopyButton, DialogButton, ToggleIconButton } from "../../Button";
import { haptic } from "../../haptics";
import { Card, type Named, named } from "../../compose/parts";
import { forMac, newId } from "../../compose/state";
import { Swap } from "../../lists/motion";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { ReplyImages } from "../../powers/View";
import { sheet } from "../../sheets/open";
import { settings } from "../../settings/state";
import { color, opacity, radius, space, spacing, text } from "../../theme";
import { AttachmentSheet } from "../Attachment";
import { ThreadImage } from "../Image";
import { Markdown } from "../Markdown";
import { AnswerRefs } from "../Refs";
import { BranchAlt, Chat, ChevronRightAlt, EditPencil, FileDocument, FileImage, Lightbulb, Paperclip, StickyNote } from "../../../../app/ui/src/icons";
import { MadeCard } from "./made";
import { Replies } from "./replies";
import { unmarked } from "../../../../app/shared/find";
import { useWash, washEach } from "../Find";
import { Glyph, Line, lineWash, Live, Opening, RowIcon, s, StepIcon, useKept, Words } from "./parts";
import { workingWord } from "../../../../app/shared/session/turn";
import { BrigadierMark } from "../../BrandMark";
import { useStill } from "../../Loader";

type Message = Extract<Item, { kind: "message" }>;

/** A user's message past this many lines folds with Show more. */
const FOLD_LINES = 20;

export { SentBubbles } from "./footer";

/** A message's commands and mentions as `chip:n` links its Markdown draws in place, as the desktop's UserBubble [D2107, D140]. */
export function chipsOf(parts: Draft["parts"] | undefined) {
  if (!parts?.some(named)) return null;
  const list: Named[] = [];
  return { list, markdown: parts.map((part) => (typeof part === "string" ? part : named(part) ? `[@](chip:${list.push(part) - 1})` : "")).join("") };
}

/** The user's message: its files over it, and over those "PR fix" when it asks to repair a PR [D171, D2107]. */
export function UserBubble({ item, under = false }: { item: Message; /** Another message right under it [D193], or sent into a running turn: the same space over and under it. */ under?: boolean }) {
  // Its commands and mentions drawn in place as the desktop's UserBubble draws them [D2107, D140].
  const chips = useMemo(() => chipsOf(item.draft?.parts), [item.draft]);
  const words = item.draft?.shell ? userMessageText(item).shown : (chips?.markdown ?? item.text);
  const files = item.files ?? [];
  // The desktop shows an image or paste chip in the text instead [D2107]; the phone draws those above.
  const fix = item.draft?.parts.some((part) => typeof part !== "string" && part.kind === "paste" && PR_FIX.test(part.preview ?? ""));
  const above = (files.length > 0 || fix) && (
    <>
      {files.length > 0 && <Files files={files} />}
      {fix && <Text style={st.time}>PR fix</Text>}
    </>
  );
  return <Bubble keep={item.id} text={words} chips={chips?.list} time={item.sentAt} files={above || undefined} actions={<UserActions item={item} />} under={under} />;
}

/** Under the user's message, as the desktop's: Copy, and Edit, our rewind to it, where Rust says one can go back there [D86]. */
function UserActions({ item }: { item: Message }) {
  const { id, session } = useThreadSession();
  const can = Boolean(item.cid && session?.rewind?.includes(item.cid));
  return (
    <>
      <CopyButton text={userMessageText(item).copy} copied="Message copied" size="xs" tint={color.mutedForeground} />
      {id && can && item.cid ? (
        <ToggleIconButton label="Edit message" on={false} size="xs" onPress={() => sheet.set({ id, kind: "rewind", cid: item.cid!, text: item.text, draft: item.draft })}>
          <RowIcon icon={EditPencil} size={15} />
        </ToggleIconButton>
      ) : null}
    </>
  );
}

/** A message's files, over its bubble, as the desktop's SentAttachments: images as squares, others as cards; `start`, an answer's, under its words. */
export function Files({ files, start = false }: { files: readonly SentFile[]; start?: boolean }) {
  const stacked = useSyncExternalStore(settings.subscribe, () => settings.get()?.message_layout === "stacked");
  const owner = useThreadSession().id;
  const [open, setOpen] = useState<SentFile | null>(null);
  // The viewer goes between the message's images, as the desktop's gallery.
  const set = files.filter((file) => file.mime.startsWith("image/")).map((file) => ({ attachment: file.id, mime: file.mime, label: file.name }));
  return (
    <View style={[st.files, (start || stacked) && { justifyContent: "flex-start", alignSelf: "stretch" }]} accessibilityLabel="Attachments">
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
export function Bubble({ keep, text: words, chips, time, files, actions, under = false }: { keep: string; text: string; /** What its `chip:n` links draw. */ chips?: readonly Named[]; time?: number; files?: ReactNode; /** After its time: Copy, Edit. */ actions?: ReactNode; /** Its row shows on a tap: another message right under it, so the two stack [D193], or a steer. */ under?: boolean }) {
  const stacked = useSyncExternalStore(settings.subscribe, () => settings.get()?.message_layout === "stacked");
  const [shown, setShown] = useState(false);
  const [more, setMore] = useKept(`${keep}:more`);
  const lines = words.split("\n");
  const folds = lines.length > FOLD_LINES;
  const reader = useScreenReader();
  const bubble = words.trim() !== "" || !files;
  // Only a bubble can be tapped to show them: a message of only files, or one VoiceOver reads, keeps its row in view.
  const tucked = under && bubble && !reader;
  return (
    <View style={[st.user, stacked && st.stacked]}>
      <View style={[st.column, stacked && st.stacked]}>
        {files}
        {/* A message of only files (a paste, an image) has no bubble under them. */}
        {bubble && (
          <Pressable accessible={false} disabled={!tucked} onPress={() => setShown(!shown)} style={[st.bubble, stacked && { alignSelf: "stretch" }]}>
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

/** Another session's message, in the user's bubble, captioned with who sent it; never the user [D2034]. `waiting`: its agent hasn't got it yet. */
export function PeerBubble({ from: sender, text: words, at, waiting = false }: { from: string; text: string; at: number; waiting?: boolean }) {
  const { id } = useThreadSession();
  const from = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === sender));
  const worker = Boolean(from && from.worker?.parent === id);
  const title = from ? from.title || "New chat" : UNKNOWN_SESSION;
  const caption = (
    <View style={st.caption}>
      <RowIcon icon={Chat} size={13} />
      <Text style={[text.peerCaption, st.captionText]} numberOfLines={1}>{sentByCaption(title, worker)}</Text>
      {waiting ? <Text style={[text.peerCaption, st.captionText]}>· waiting</Text> : null}
    </View>
  );
  return (
    <View accessibilityLabel={`Message from ${title}${waiting ? ", waiting" : ""}:`} style={waiting && { opacity: opacity.rowDisabled }}>
      <Bubble keep={`peer:${at}`} text={words} time={at} files={caption} />
    </View>
  );
}

/** The agent's message, an image path in it shown when tapped, its files and folders as refs; under a turn's final answer, its marks. */
export function AssistantMessage({ item, turn, final }: { turn?: Turn; item: Pick<Message, "id" | "text" | "turnId"> & Partial<Pick<Message, "streaming" | "sentAt">>; final: boolean }) {
  const said = useMemo(() => tidy(item.text), [item.text]);
  return (
    <View style={{ gap: space(1.5) }}>
      <ReplyImages keep={item.id} streaming={item.streaming}>
        <AnswerRefs text={said} done={!item.streaming}>
          <Markdown text={said} keep={item.id} streaming={item.streaming} />
        </AnswerRefs>
      </ReplyImages>
      {final && <AnswerMarks time={item.sentAt} text={item.text} at={item.turnId} turn={turn} />}
    </View>
  );
}

/** Under a finished answer, as the desktop's: what its turn made, then its time, Copy, Fork from here (`at`, its turn), Save as note and its sources, then the replies its agent suggests. */
export function AnswerMarks({ time, text: words, at, turn }: { time?: number; text: string; at: string; turn?: Turn }) {
  const { id } = useThreadSession();
  const sources = turn?.sources ?? [];
  const marks = (
    <View style={st.marks}>
      {time !== undefined && <Text style={[st.time, st.stamp, { color: color.faintForeground }]}>{sentAt(time)}</Text>}
      <CopyButton text={copiedReply(words)} copied="Answer copied" size="xs" tint={color.mutedForeground} />
      {id ? (
        <ToggleIconButton label="Fork from here" on={false} size="xs" onPress={() => sheet.set({ id, kind: "fork", at })}>
          <RowIcon icon={BranchAlt} size={15} />
        </ToggleIconButton>
      ) : null}
      <SaveAsNote text={words} />
      {id && sources.length > 0 ? <DialogButton title={sourcesWords(sources.length)} variant="link-blue" size="inline" onPress={() => sheet.set({ id, kind: "sources", reply: sources })} /> : null}
    </View>
  );
  const made = turn && (turn.results?.length || turn.changes);
  if (!made && !turn?.replies) return marks;
  return (
    <View style={{ gap: space(1.5) }}>
      {made ? <MadeCard keep={turn.id} made={turn} /> : null}
      {marks}
      {turn?.replies && <Replies replies={turn.replies} />}
    </View>
  );
}

/** A new note of the project's with the reply's text, opened in the Notes sheet, as the desktop's note/save.tsx [D913 D921]. */
function SaveAsNote({ text: words }: { text: string }) {
  const { id } = useThreadSession();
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

/** Brigadier's colourful intro mark, animating in a step icon's box while the agent works [D187]. */
export function WorkingMark() {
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
    <Glyph>
      <Animated.View style={motion}>
        <BrigadierMark spinning={!still} spectrum width={15} height={15} />
      </Animated.View>
    </Glyph>
  );
}

/** The live line while the agent works: the thought's newest heading if there is one, else its turn's working word [D177]. */
export function ThinkingLine({ heading, turn }: { heading?: string | null; turn: string | undefined }) {
  const words = heading || workingWord(turn);
  return (
    <View accessibilityLiveRegion="polite" style={s.line}>
      <Swap name="mark" live><WorkingMark /></Swap>
      <Swap name={words} live style={s.shrink}><Live>{words}</Live></Swap>
    </View>
  );
}

/** A thought's line: its heading or first words, opening to the whole thought [D752]. */
export function ThoughtRow({ item }: { item: Extract<Item, { kind: "reasoning" }> }) {
  const words = thoughtTitle(item);
  const wash = useWash(item.id);
  // A thought the CLI sent without its words (Claude's) has nothing to open.
  if (!item.text.trim())
    return (
      <Line>
        <StepIcon icon={Lightbulb} />
        <Words verb={words} wash={wash} />
      </Line>
    );
  // Its Markdown marks these, the first for a match in the heading alone.
  const inside = wash && washEach([unmarked(item.text)], wash)[0];
  return (
    <Opening keep={item.id} label={words} wash={inside} detail={<View style={{ paddingLeft: space(6) }}><Markdown text={item.text} keep={item.id} style={{ fontSize: 15, lineHeight: 20, color: color.mutedForeground }} /></View>}>
      {(open) => (
        <>
          <StepIcon icon={Lightbulb} />
          <Words verb={words} wash={lineWash(wash, inside, open)} />
        </>
      )}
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
