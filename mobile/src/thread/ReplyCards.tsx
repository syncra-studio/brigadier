// A reply's cards, as the desktop's thread/reply-cards.tsx draws them: a draft folded to one row that opens in place,
// a message for someone else, words to paste [D477, D520, D563], each with Edit in Notes and Copy.
import { type ReactNode, useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, type TextStyle, View } from "react-native";
import { type Message, peek, wroteWords } from "../../../app/shared/markdown";
import { copyWords } from "../../../app/shared/code";
import { draftNote, NOTE_WORDS } from "../../../app/shared/notes";
import { failure } from "../../../app/shared/session/run";
import { CopyButton, ToggleIconButton } from "../Button";
import { forMac } from "../compose/state";
import { lists } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, fontWeight, leading, space, text } from "../theme";
import { Chat, ChevronDown, ChevronUp, StickyNote } from "../../../app/ui/src/icons";
import { RowIcon, useKept } from "./rows/parts";
import { useThreadSession } from "./session-context";

/** On a draft in a reply: opens it as a note, the same one each time, as it was left; the desktop's note/save.tsx. */
function EditInNotes({ text: words }: { text: string }) {
  const { id } = useThreadSession();
  const chat = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.noteChat);
  if (!id || chat) return null;
  const edit = async () => {
    const note = draftNote(id, words);
    const { run } = forMac();
    // One never written reads as empty; what's in one that was is never written over.
    let reply = await run(["note", id, "read", note]);
    if (reply.ok && !reply.head && !reply.body) reply = await run(["note", id, "write", note, "", words, "--base", String(reply.revision)]);
    if (reply.ok) sheet.set({ id, kind: "notes", note });
    else Alert.alert(failure(reply));
  };
  return (
    <ToggleIconButton label={NOTE_WORDS.edit} on={false} size="xs" onPress={() => void edit()}>
      <RowIcon icon={StickyNote} size={15} />
    </ToggleIconButton>
  );
}

/** A draft folded to one row: its kind and title, its first line, Edit in Notes, Copy, a chevron; a press opens it in place, `keep` keeping it. */
export function Draft({ keep, icon, title, text: words, live = false, children }: { keep: string; icon?: ReactNode; title: string; text: string; live?: boolean; children: ReactNode }) {
  const [open, setOpen] = useKept(keep);
  return (
    <View style={st.frame}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => setOpen(!open)} style={st.row}>
        {icon}
        <Text style={st.title} numberOfLines={1}>{title}</Text>
        {!open ? <Text style={st.peek} numberOfLines={1}>{peek(words)}</Text> : null}
        {/* Edit in Notes' and Copy's place, which sit over the row. */}
        <View style={st.copyPlace} />
        <RowIcon icon={open ? ChevronUp : ChevronDown} size={13} />
      </Pressable>
      {!live ? <View style={st.copy}><EditInNotes text={words} /><CopyButton text={words} copied={copyWords(true)} size="xs" /></View> : null}
      {open ? children : null}
    </View>
  );
}

/** The words as written, in the reply's own font (`base`). */
const Said = ({ base, children }: { base: TextStyle; children: string }) => (
  <Text style={[base, st.said, { lineHeight: (base.fontSize ?? text.chat.fontSize) * leading.relaxed }]} selectable>
    {children}
  </Text>
);

/** Words for a person to paste (a `text` fence): its title, the words as written [D520]. */
export const WritingCard = ({ title, text: words, base, keep, live }: { title: string; text: string; base: TextStyle; keep: string; live: boolean }) => (
  <Draft keep={keep} title={title} text={words} live={live}>
    <Said base={base}>{words}</Said>
  </Draft>
);

const ChatMark = () => <RowIcon icon={Chat} />;

/** A message for someone else: where it goes, their words it answers, the message. */
export const MessageCard = ({ to, text: words, quote, base, keep }: Message & { base: TextStyle; keep: string }) => (
  <Draft keep={keep} icon={<ChatMark />} title={to} text={words}>
    {quote ? (
      <View style={st.quote}>
        <Text style={[st.quoteText, st.wrote]}>{wroteWords(quote.from)}</Text>
        <Text style={st.quoteText} selectable>{quote.text}</Text>
      </View>
    ) : null}
    <Said base={base}>{words}</Said>
  </Draft>
);

/** A message card's frame while its JSON still arrives, so the JSON never shows raw [D520]. */
export const MessageFrame = () => (
  <View style={st.frame}>
    <View style={st.row}>
      <ChatMark />
    </View>
  </View>
);

const st = StyleSheet.create({
  // The code card's surface beside it in the reply.
  frame: { borderRadius: 14, backgroundColor: color.codeCard },
  row: { flexDirection: "row", alignItems: "center", height: 44, gap: space(2), paddingStart: space(4), paddingEnd: space(2) },
  title: { fontSize: 15, maxWidth: "50%", flexShrink: 0, fontWeight: fontWeight.semibold, color: color.foreground },
  peek: { fontSize: 15, flexShrink: 1, marginStart: space(1), color: color.mutedForeground },
  copyPlace: { width: space(15), marginStart: "auto" },
  copy: { position: "absolute", end: space(7), top: 0, height: 44, flexDirection: "row", alignItems: "center", gap: space(4) },
  said: { paddingHorizontal: space(4), paddingBottom: space(4) },
  quote: { marginHorizontal: space(4), marginBottom: space(2), paddingStart: space(3), borderStartWidth: 2, borderStartColor: color.quoteEdge },
  quoteText: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  wrote: { fontSize: 13, fontWeight: fontWeight.medium },
});
