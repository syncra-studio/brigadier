// A reply's cards, as the desktop's thread/reply-cards.tsx draws them: a draft folded to one row that opens its full view,
// a message for someone else, words to paste [D477, D520, D563], each with Edit in Notes and Copy.
import { type ReactNode, useState, useSyncExternalStore } from "react";
import { Alert, Pressable, StyleSheet, Text, type TextStyle, View } from "react-native";
import { type Message, peek, wroteWords } from "../../../app/shared/markdown";
import { copyWords } from "../../../app/shared/code";
import { DRAW_WORDS as D } from "../../../app/shared/draw";
import { draftNote, NOTE_WORDS } from "../../../app/shared/notes";
import { failure } from "../../../app/shared/session/run";
import { CopyButton, ToggleIconButton } from "../Button";
import { forMac } from "../compose/state";
import { lists } from "../mac/mac";
import { sheet } from "../sheets/open";
import { color, fontWeight, leading, space, text } from "../theme";
import { Chat, Expand, StickyNote } from "../../../app/ui/src/icons";
import { Full } from "./Full";
import { RowIcon } from "./rows/parts";
import { useThreadSession } from "./session-context";

/** On a draft in a reply: opens it as a note, the same one each time, as it was left; the desktop's note/save.tsx. */
function EditInNotes({ text: words, onOpen }: { text: string; onOpen: () => void }) {
  const { id } = useThreadSession();
  const chat = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.noteChat);
  const [busy, setBusy] = useState(false);
  if (!id || chat) return null;
  const edit = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const note = draftNote(id, words);
      const { run } = forMac();
      // One never written reads as empty; what's in one that was is never written over.
      let reply = await run(["note", id, "read", note]);
      if (reply.ok && !reply.head && !reply.body) reply = await run(["note", id, "write", note, "", words, "--base", String(reply.revision)]);
      if (reply.ok) {
        onOpen();
        sheet.set({ id, kind: "notes", note });
      } else Alert.alert(failure(reply));
    } finally {
      setBusy(false);
    }
  };
  return (
    <ToggleIconButton label={NOTE_WORDS.edit} on={false} size="bar" disabled={busy} onPress={() => void edit()}>
      <RowIcon icon={StickyNote} tint={color.chatForeground} />
    </ToggleIconButton>
  );
}

/** A draft folded to one row: its kind and title, its first line; a press opens its full view, with Edit in Notes and Copy. */
export function Draft({ icon, title, text: words, live = false, children }: { icon?: ReactNode; title: string; text: string; live?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={st.frame}>
      <Pressable accessibilityRole="button" accessibilityHint={D.large} onPress={() => setOpen(true)} style={st.row}>
        {icon}
        <Text style={st.title} numberOfLines={1}>{title}</Text>
        <Text style={st.peek} numberOfLines={1}>{peek(words)}</Text>
        <RowIcon icon={Expand} />
      </Pressable>
      {open ? (
        <Full title={title} tools={live ? null : <><EditInNotes text={words} onOpen={() => setOpen(false)} /><CopyButton text={words} copied={copyWords(true)} size="bar" /></>} onClose={() => setOpen(false)}>
          <View style={[st.frame, { paddingTop: space(4) }]}>{children}</View>
        </Full>
      ) : null}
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
export const WritingCard = ({ title, text: words, base, live }: { title: string; text: string; base: TextStyle; live: boolean }) => (
  <Draft title={title} text={words} live={live}>
    <Said base={base}>{words}</Said>
  </Draft>
);

const ChatMark = () => <RowIcon icon={Chat} />;

/** A message for someone else: where it goes, their words it answers, the message. */
export const MessageCard = ({ to, text: words, quote, base }: Message & { base: TextStyle }) => (
  <Draft icon={<ChatMark />} title={to} text={words}>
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
  row: { flexDirection: "row", alignItems: "center", height: 44, gap: space(2), paddingHorizontal: space(4) },
  title: { fontSize: 15, maxWidth: "50%", flexShrink: 0, fontWeight: fontWeight.semibold, color: color.foreground },
  peek: { fontSize: 15, flex: 1, marginStart: space(1), color: color.mutedForeground },
  said: { paddingHorizontal: space(4), paddingBottom: space(4) },
  quote: { marginHorizontal: space(4), marginBottom: space(2), paddingStart: space(3), borderStartWidth: 2, borderStartColor: color.quoteEdge },
  quoteText: { fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  wrote: { fontSize: 13, fontWeight: fontWeight.medium },
});
