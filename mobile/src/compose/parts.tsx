// The composer's types and helpers, its field, tiles and messages on their way, and its styles.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Animated, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import { agentChipWords, COMMENT_WORDS, type Chip as PanelChip, commentAt, designCommentAt, designCommentWords, designPins, pickChipLabel } from "../../../app/shared/chips";
import { type Chip, type Draft } from "../../../app/shared/draft";
import { Chat, Comment, FileDocument, FileImage, Paperclip, Sparkles, Terminal, Warning, X, XCircle } from "../../../app/ui/src/icons";
import { absolute } from "../../../app/shared/files";
import type { Going } from "../../../app/shared/session/uncertain";
import { type ComposerRow, type Kept, letsGo, type Pulled as Held, showing } from "../../../app/shared/session/queued";
import { baseName, COMPOSER_WORDS, failedWords, kindOf, waitingFor } from "../../../app/shared/session/composer";
import { quiet, quietOn } from "../link";
import { say } from "../lists/actions";
import { lostReply } from "../../../app/shared/session/uncertain";
import NativeLink from "../../modules/link";
import { computers, lists, type thread } from "../mac/mac";
import { color, spacing, radius, text, shadow, opacity, mono, touch } from "../theme";
import { usePulse } from "./motion";
import { chipTone, NEW_SESSION } from "./Menus";
import { ThreadImage } from "../thread/Image";
import { useThreadSession } from "../thread/session-context";
import { type Attachment, forMac, type ToLost } from "./state";

export type { ComposerRow, Op, Sub } from "../../../app/shared/session/queued";
export type Pulled = Held | null;
export { lostReply };

/** A chip in the text, which shows there as its label. */
export type Named = Extract<Chip, { label: string }>;
export const named = (part: Draft["parts"][number]): part is Named => typeof part !== "string" && "label" in part;
/** A draft's files: its tiles, and its image and paste chips as tiles too, since the field shows no chip without a label. */
export const tilesOf = (draft: Draft) => [...new Set([...draft.attachmentIds, ...draft.parts.flatMap((part) => (typeof part !== "string" && "attachmentId" in part ? [part.attachmentId] : []))])];

/** The field's text as a draft's parts: each chip still whole in it is a chip again, the rest words. The longest labels
 * first, so `@a` never takes its place inside `@ab`; a label twice is two chips, each at its own place. */
export function partsOf(words: string, chips: readonly Named[]): Draft["parts"] {
  const found: { chip: Named; at: number }[] = [];
  for (const chip of [...chips].sort((a, b) => b.label.length - a.label.length)) {
    const n = chip.label.length;
    const free: number[] = [];
    for (let at = words.indexOf(chip.label); n > 0 && at >= 0; at = words.indexOf(chip.label, at + 1)) {
      if (!found.some((each) => at < each.at + each.chip.label.length && each.at < at + n)) free.push(at);
    }
    // Where it stands as a whole word before any place it starts a longer one.
    const at = free.find((each) => !/\w/.test(words[each + n] ?? "")) ?? free[0];
    if (at !== undefined) found.push({ chip, at });
  }
  found.sort((a, b) => a.at - b.at);
  const parts: Draft["parts"] = [];
  let from = 0;
  for (const { chip, at } of found) {
    if (at > from) parts.push(words.slice(from, at));
    parts.push(chip);
    from = at + chip.label.length;
  }
  if (from < words.length) parts.push(words.slice(from));
  return parts;
}

/** `parts` as the field holds them: each chip its label, which `partsOf` finds again. */
export const fieldWords = (parts: Draft["parts"]) => parts.map((part) => (typeof part === "string" ? part : named(part) ? part.label : "")).join("");

/** `next`, typed over `was`: an edit that cuts into a quote takes all of it, as its label is only its start, and one
 * typed inside goes after it. */
export function quotesWhole(was: string, next: string, chips: readonly Named[]): string {
  if (!chips.some((chip) => chip.kind === "quote")) return next;
  const most = Math.min(was.length, next.length);
  let [start, end] = [0, 0];
  while (start < most && was[start] === next[start]) start++;
  while (end < most - start && was[was.length - 1 - end] === next[next.length - 1 - end]) end++;
  let [from, to, at] = [start, was.length - end, 0];
  for (const [part, chip] of segments(was, chips)) {
    const stop = at + part.length;
    if (chip?.kind === "quote" && from < stop && to > at) [from, to] = from === to ? [stop, stop] : [Math.min(from, at), Math.max(to, stop)];
    at = stop;
  }
  return was.slice(0, from) + next.slice(start, next.length - end) + was.slice(to);
}

/** Rust holds the message being edited no more: put back or sent from another device; `letGo` is told which. This
 * composer shows the session's Edit Rust answered (`show`), though asked before it reopened. */
export function useKeptGone(id: string, row: ComposerRow | undefined, editing: () => Pulled, letGo: (qid: string) => void, show: (kept: Kept) => void) {
  useEffect(() => showing(id, { row, show }));
  useEffect(() => () => showing(id, null), [id]);
  useEffect(() => {
    const was = editing();
    if (letsGo(was, row)) letGo(was.qid);
  }, [row?.touched, row?.queue?.editing?.id]);
}

/** `check` now and as the thread or the lists change, neither drawing the composer; answers one that runs it by hand. */
export function useWatched(source: Pick<typeof thread, "subscribe">, check: () => void) {
  const latest = useRef(check);
  latest.current = check;
  useEffect(() => {
    const go = () => latest.current();
    go();
    const offs = [source.subscribe(go), lists.subscribe(go)];
    return () => offs.forEach((off) => off());
  }, [source]);
  return () => latest.current();
}

/** Not a definite refusal: no answer, or one that says the worker's host may have it (`answered: false`, its I/O failing). */
export const unsure = (reply: Record<string, any>) => lostReply(reply) || reply.answered === false;
/** Stopped before the command ran: the Mac's signature gate turned it down, so what it asked wasn't done. */
export const unsigned = (reply: Record<string, any>) => ["Needs Face ID", "Turned off for this iPhone on your Mac", "Turned off for this iPhone on your computer", "no randomness"].includes(String(reply.error));
/** The worker a To: sends to, its name as it was picked. */
export type To = { id: string; name: string };
export const isNew = (part: Draft["parts"][number]) => typeof part !== "string" && part.kind === "command" && part.id === NEW_SESSION.id;
/** A file or folder named by its whole Mac path (the Mac browser's), not the checkout's: power (e), signed. */
export const isWide = (part: Draft["parts"][number]) => typeof part !== "string" && part.kind === "mention" && (part.type === "file" || part.type === "folder") && absolute(part.id);

const LINE = 22;

/**
 * The field, as the desktop's field.tsx: at least 44 tall, a quarter of the screen at most, then it scrolls and fades
 * at its top; each chip in its kind's colour. A command shows without its `!`, in mono after the Terminal icon;
 * Backspace in an empty one leaves the mode, as deleting the `!` would.
 */
export function Field({ words, chips, shell, placeholder, compact, dim, caret, onChange, onCursor, onFocus, input }: { words: string; chips: readonly Named[]; shell: boolean; placeholder: string; compact?: boolean; /** Dictating: the words grey till the new ones are in. */ dim?: boolean; /** Where to put the caret after an insert, till the field says it's there. */ caret?: number; onChange: (next: string) => void; onCursor: (at: number) => void; onFocus?: (focused: boolean) => void; input?: React.Ref<React.ComponentRef<typeof TextInput>> }) {
  const { height, fontScale } = useWindowDimensions();
  const [scrolled, setScrolled] = useState(false);
  const shownText = shell ? words.slice(1) : words;
  // One line of it at the text size the app draws, capped in TextCap.swift; a change while open reports the uncapped one.
  const line = Math.ceil(LINE * Math.min(fontScale, 1.353));
  useEffect(() => {
    if (!shownText && scrolled) setScrolled(false);
  }, [shownText, scrolled]);
  const runs = shell ? [] : fieldRuns(words, chips);
  const styled = !shell && (chips.length > 0 || runs.some((run) => run.code));
  // A `!` typed fast can reach here before the field drops it for shell mode: don't add a second one.
  const strip = useRef(false);
  useEffect(() => {
    if (!shell) strip.current = false;
  }, [shell]);
  return (
    <View>
      {shell ? (
        <View style={st.terminal} pointerEvents="none">
          <Terminal width={17} height={17} color={color.link} />
        </View>
      ) : null}
      <TextInput
        ref={input}
        style={[st.input, { maxHeight: height * 0.25 }, shell && st.mono, compact && st.inputLine, !shownText && { height: compact ? Math.max(36, line + 16) : Math.max(spacing.composer, line + 20) }, dim && { opacity: opacity.disabled }]}
        onFocus={() => (NativeLink.setImagePasteEnabled?.(true), onFocus?.(true))}
        onBlur={() => (NativeLink.setImagePasteEnabled?.(false), onFocus?.(false))}
        multiline
        placeholder={placeholder}
        placeholderTextColor={color.placeholder}
        value={styled ? undefined : shownText}
        onChangeText={(next) => {
          if (!shell) {
            if (next.startsWith("!")) strip.current = true;
            return onChange(quotesWhole(words, next, chips));
          }
          const unstripped = strip.current && next.startsWith("!") && next !== words && (next.startsWith(words) || words.startsWith(next));
          if (!unstripped) strip.current = false;
          onChange(unstripped ? next : `!${next}`);
        }}
        onKeyPress={(event) => shell && words === "!" && event.nativeEvent.key === "Backspace" && onChange("")}
        selection={caret === undefined ? undefined : { start: caret, end: caret }}
        onSelectionChange={(event) => onCursor(event.nativeEvent.selection.end)}
        onScroll={(event) => setScrolled(event.nativeEvent.contentOffset.y > 0)}
        accessibilityLabel={shell ? "Shell command input" : "Message"}
      >
        {styled ? runs.map(({ part, chip, code }, at) => <Text key={at} style={chip ? { color: chipTone(chip) } : code && st.code}>{part}</Text>) : null}
      </TextInput>
      {scrolled ? <View pointerEvents="none" style={[st.fade, { experimental_backgroundImage: `linear-gradient(to bottom, ${color.composer}, transparent)` }]} /> : null}
    </View>
  );
}

/** A message to a worker whose reply was lost: it may have gone, so it's kept, to try again (or edit) or let go. */
export const LostTo = ({ lost, editable, onEdit, onAgain, onDiscard }: { lost: ToLost; editable: boolean; onEdit: (lost: ToLost) => void; onAgain: (lost: ToLost) => void; onDiscard: (lost: ToLost) => void }) => (
  <View style={st.going}>
    <Text style={st.goingText} numberOfLines={3}>{lost.text}</Text>
    <Text style={st.error}>{lost.refused ? `Not sent to ${lost.target.name}: ${lost.error}` : `May have been sent to ${lost.target.name} · ${lost.error}`}</Text>
    {lost.queued || lost.refused ? null : <Text style={st.muted}>If it went, it still reaches {lost.target.name}</Text>}
    <View style={st.actions}>
      {lost.refused ? <Link title="Edit" disabled={!editable} onPress={() => onEdit(lost)} /> : <Link title="Try again" disabled={lost.busy} onPress={() => onAgain(lost)} />}
      <Link title={lost.queued || lost.refused ? "Discard" : "Stop showing"} disabled={lost.busy} onPress={() => onDiscard(lost)} />
    </View>
  </View>
);

/** The field's words cut at each chip, so a chip is drawn as one. */
export function segments(words: string, chips: readonly Named[]): [string, Named | null][] {
  return partsOf(words, chips).map((part) => (typeof part === "string" ? [part, null] : [(part as Named).label, part as Named]));
}

/** A fence, open or closed, else a code in single backticks on one line. */
const CODE = /`{3,}[\s\S]*?(?:`{3,}|$)|(?<![`\\])`([^`\n]+)`(?!`)/g;
/** The field's words cut at each chip and each inline code. The backticks stay outside the code's box: iOS types on in
 * the style of the letter before the caret, so words typed after a code start plain. */
function fieldRuns(words: string, chips: readonly Named[]) {
  const cut = segments(words, chips);
  // A chip's own backticks open no code.
  const bare = cut.map(([part, chip]) => (chip ? " ".repeat(part.length) : part)).join("");
  const codes = [...bare.matchAll(CODE)].flatMap((found) => (found[1] ? [[found.index + 1, found.index + 1 + found[1].length] as const] : []));
  const runs: { part: string; chip?: Named; code?: boolean }[] = [];
  let at = 0;
  for (const [part, chip] of cut) {
    const end = at + part.length;
    if (chip) runs.push({ part, chip });
    else {
      let from = at;
      for (const [start, stop] of codes) {
        if (stop <= at || start >= end) continue;
        const [open, close] = [Math.max(start, at), Math.min(stop, end)];
        if (open > from) runs.push({ part: words.slice(from, open) });
        runs.push({ part: words.slice(open, close), code: true });
        from = close;
      }
      if (from < end) runs.push({ part: words.slice(from, end) });
    }
    at = end;
  }
  return runs;
}

/**
 * A tile's ✕: a dark dot inside its corner. Its reach grows out to the corner, and on a card down and in too; on an
 * image it stops short of the middle, which opens the image.
 */
export const Remove = ({ label, onPress, image }: { label: string; onPress: () => void; image: boolean }) => (
  <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={image ? { top: 6, right: 6, left: 4, bottom: 4 } : 14} style={st.remove}>
    <X width={9} height={9} color={color.background} />
  </Pressable>
);

/** A card in the tiles row: an icon in its box, a title over a second line, and its ✕ where it has one. */
export function Card({ icon, title, detail, label = detail, invalid, wide, onPress, children }: { icon: React.ReactNode; title: string; detail: React.ReactNode; label?: React.ReactNode; invalid?: boolean; /** As wide as its words, up to a point. */ wide?: boolean; /** Opens it, as the desktop's attachment tab. */ onPress?: () => void; children?: React.ReactNode }) {
  return (
    // One element, but for a card with its ✕, a button of its own.
    <Pressable disabled={!onPress} onPress={onPress} accessibilityRole={onPress ? "button" : undefined} accessible={!children} accessibilityLabel={`${title}, ${label}`} style={[st.fileCard, wide && st.wideCard, invalid && { borderColor: color.invalid }]}>
      <View style={st.iconBox}>{icon}</View>
      <View style={wide ? { flexShrink: 1, minWidth: 0 } : { flex: 1, minWidth: 0 }}>
        <Text style={st.cardTitle} numberOfLines={1}>{title}</Text>
        <Text style={st.cardDetail} numberOfLines={1}>{detail}</Text>
      </View>
      {children}
    </Pressable>
  );
}

/**
 * A file over the field: an image as a rounded thumbnail, pulsing till Rust has it with a spinner over it; any other
 * as a card with its kind, red-edged on failure. A tap opens an image in the viewer, any other
 * file with `onOpen`.
 */
export function Tile({ owner, file, onOpen, onRemove }: { owner: string; file: Attachment; onOpen: () => void; onRemove: () => void }) {
  const name = baseName(file.name);
  const image = file.mime.startsWith("image/") && file.state !== "failed";
  const remove = <Remove label={`Remove ${name}`} onPress={onRemove} image={image} />;
  if (image) {
    return (
      <View style={st.thumb}>
        <ThreadImage owner={owner} attachment={file.id} mime={file.mime} label={`Preview ${file.name}`} style={[StyleSheet.absoluteFill, file.state === "uploading" && { opacity: 0.6 }]} />
        <View pointerEvents="none" style={st.ring} />
        {file.state === "uploading" ? (
          <View pointerEvents="none" style={[StyleSheet.absoluteFill, st.centred]}>
            <ActivityIndicator accessibilityLabel="Uploading" color={color.foreground} />
          </View>
        ) : null}
        {remove}
      </View>
    );
  }
  const failed = file.state === "failed";
  const Kind = file.mime.startsWith("image/") ? FileImage : file.mime.startsWith("text/") || file.mime === "application/pdf" ? FileDocument : Paperclip;
  const icon = failed ? <View accessible accessibilityLabel="Upload failed"><Warning width={20} height={20} color={color.destructive} /></View> : file.state === "uploading" ? <ActivityIndicator accessibilityLabel="Uploading" color={color.foreground} /> : <Kind width={20} height={20} color={color.foreground} />;
  return (
    <Card icon={icon} title={name} detail={kindOf(file.name, file.mime)} invalid={failed} onPress={failed ? () => say(file.error ?? COMPOSER_WORDS.couldntAttach) : file.state === "ready" ? onOpen : undefined}>
      {remove}
    </Card>
  );
}

/** An image's box till its bytes are in. */
export const Pulsing = () => <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.muted, opacity: usePulse() }]} />;

/**
 * What waits above the field for the agent, as the desktop's CommentChip, AgentChipTile and PickTile: a diff comment, a
 * Resolve or a Fix with agent, a page pick; its ✕ takes it away (a page pick has none: it is the Mac's).
 */
function ChipTile({ chip, pin, onRemove }: { chip: PanelChip; /** The number of its pin on the design. */ pin?: number; onRemove: () => void }) {
  if (chip.kind === "comment") {
    const at = commentAt(chip.comment);
    // The place, then the excerpt in mono, as the desktop's CommentChip.
    const detail = (
      <>
        {at}
        <Text style={{ fontFamily: mono }}>{`  ${chip.comment.excerpt}`}</Text>
      </>
    );
    return (
      <Card icon={<Comment width={20} height={20} color={color.foreground} />} title={chip.comment.text} detail={detail} label={`${at} ${chip.comment.excerpt}`}>
        <Remove label={COMMENT_WORDS.remove} onPress={onRemove} image={false} />
      </Card>
    );
  }
  if (chip.kind === "design")
    return (
      <Card wide icon={pin ? <View style={st.pin}><Text style={st.pinN} maxFontSizeMultiplier={1.2}>{pin}</Text></View> : <Comment width={20} height={20} color={color.foreground} />} title={chip.comment.text} detail={designCommentAt(chip.comment)} label={`${pin ? `Comment ${pin}, ` : ""}${designCommentWords(chip.comment)}`}>
        <Remove label={COMMENT_WORDS.remove} onPress={onRemove} image={false} />
      </Card>
    );
  if (chip.kind === "pick") {
    // A page pick from the Mac's browser: its note over its short name, as the desktop's PickTile. Its picture is in the
    // Mac's draft, which a device can't send or remove (attach.rs), so the pick is sent or removed there (send.ts).
    const title = pickChipLabel(chip.pick);
    return <Card icon={<FileImage width={20} height={20} color={color.foreground} />} title={title} detail={<Text><Text style={{ fontFamily: mono }}>{chip.pick.label}</Text> · on your computer</Text>} label={`${title} ${chip.pick.label}, on your computer`} />;
  }
  const words = agentChipWords(chip.chip);
  return (
    <Card icon={chip.chip.kind === "quote" ? <Chat width={20} height={20} color={color.foreground} /> : chip.chip.kind === "resolve" ? <Sparkles width={20} height={20} color={color.foreground} /> : <XCircle width={20} height={20} color={color.destructive} />} {...words}>
      <Remove label={`Remove ${chip.chip.kind === "quote" ? "quote" : words.title}`} onPress={onRemove} image={false} />
    </Card>
  );
}

/** They wait in one line, however many, the newest in sight, so they never push the thread off a small phone. */
export function Chips({ chips, onRemove }: { chips: readonly PanelChip[]; onRemove: (chip: string) => void }) {
  const row = useRef<ScrollViewInstance>(null);
  const board = useThreadSession().session?.board;
  const pinOf = (chip: PanelChip) => (board && chip.kind === "design" ? designPins(board, { ...chip.comment, url: "", shot: "" }, chips).pins.find((each) => each.chip === chip.id)?.n : undefined);
  return (
    <ScrollView ref={row} horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" onContentSizeChange={() => row.current?.scrollToEnd()} style={st.chips} contentContainerStyle={st.chipsIn}>
      {chips.map((chip) => <ChipTile key={chip.id} chip={chip} pin={pinOf(chip)} onRemove={() => onRemove(chip.id)} />)}
    </ScrollView>
  );
}

/** Under a message on its way (the thread's SentBubbles): nothing while it goes, as the desktop's; why not with Try again, Discard and Edit. */
export function OnItsWay({ id, entry }: { id: string; entry: Going }) {
  const { pk, run, sends: sending } = forMac();
  const hushed = useSyncExternalStore(quiet.subscribe, () => quietOn(pk));
  if (entry.offline && hushed) return null;
  const failed = entry.stuck;
  // One that may have reached its agent is only tried again, under its id [C75].
  const maybe = entry.reached !== false;
  // Only one refused, lost on the wire or waiting for its computer says so (sent.ts).
  if (!failed && !entry.offline) return null;
  return (
    <View style={{ gap: 4, flexShrink: 1 }}>
      {/* One sent with no connection waits for its computer, delivered by itself [D98]. */}
      <Text style={failed && !entry.offline ? st.error : st.muted}>{entry.offline ? waitingFor(computers.get()[pk]?.name ?? "") : failedWords(maybe, failed!)}</Text>
      {failed ? (
        <View style={st.actions}>
          {entry.op.length > 0 ? <Link title="Try again" onPress={() => void sending.again(run, id, entry)} /> : null}
          {!maybe ? <Link title="Edit" onPress={() => sending.discard(run, id, entry, true)} /> : null}
          {!maybe ? <Link title="Discard" onPress={() => sending.discard(run, id, entry)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

// A finger's height around the line of words.
const LINK_SLOP = { top: (touch - (text.sm.lineHeight ?? 0)) / 2, bottom: (touch - (text.sm.lineHeight ?? 0)) / 2, left: 8, right: 8 };
export const Link = ({ title, disabled, onPress }: { title: string; disabled?: boolean; onPress: () => void }) => (
  <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={LINK_SLOP} style={disabled && { opacity: opacity.disabled }}>
    <Text style={st.link}>{title}</Text>
  </Pressable>
);

export const st = StyleSheet.create({
  // 12 under the card (pb-3), or the home indicator's inset where that's more.
  column: { gap: 8, paddingHorizontal: 12, paddingBottom: 8 },
  // The gap above the card is taken back, and the tuck under its top edge.
  rail: { marginHorizontal: spacing.railInset, marginBottom: -spacing.railTuck - 8, paddingBottom: spacing.railTuck, borderTopLeftRadius: radius.overlay, borderTopRightRadius: radius.overlay, overflow: "hidden" },
  ruled: { borderTopWidth: 1, borderTopColor: color.border },
  card: { gap: 4, padding: 8, borderRadius: 28 },
  // Idle: one row, + · the field · mic · Send.
  cardLine: { padding: 6 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  grow: { flex: 1 },
  inputLine: { minHeight: 36, paddingTop: 8, paddingBottom: 8 },
  shell: { boxShadow: `${shadow.composer}, 0 0 0 1px ${color.link}` },
  input: { fontSize: 17, lineHeight: LINE, color: color.foreground, minHeight: spacing.composer, paddingHorizontal: 8, paddingTop: 10, paddingBottom: 10 },
  mono: { fontFamily: mono, paddingLeft: 36 },
  // The user bubble's code box (thread/Markdown.tsx), which this text becomes.
  code: { fontFamily: mono, fontSize: 15, backgroundColor: color.fillHover },
  terminal: { position: "absolute", left: 8, top: 14, zIndex: 1 },
  fade: { position: "absolute", left: 0, right: 0, top: 0, height: 16 },
  // + and the model 6 apart, as the mic and Send [D81].
  footer: { flexDirection: "row", alignItems: "center", gap: 6 },
  // Empty, it takes back the card's gap above it.
  shellWords: { ...text.sm, color: color.link, paddingHorizontal: 8, height: spacing.controlSm, lineHeight: spacing.controlSm, flexShrink: 1 },
  pillText: { ...text.sm, color: color.mutedForeground, flexShrink: 1 },
  // Mic and Send 6 apart, as in the idle row.
  end: { flexDirection: "row", alignItems: "center", gap: 6, marginLeft: "auto", flexShrink: 0 },
  send: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.primary, alignItems: "center", justifyContent: "center" },
  run: { height: spacing.controlSm, borderRadius: spacing.controlSm / 2, paddingHorizontal: 12, backgroundColor: color.primary, alignItems: "center", justifyContent: "center" },
  runText: { ...text.sm, fontWeight: "500", color: color.primaryFg },
  tiles: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", gap: 8, paddingHorizontal: 4, paddingTop: 4, paddingBottom: 6 },
  // To the card's edges, past its padding, where the row slides out of sight.
  chips: { flexGrow: 0, marginHorizontal: -8 },
  chipsIn: { gap: 8, paddingHorizontal: 12, paddingTop: 4, paddingBottom: 6 },
  thumb: { width: spacing.attachmentThumb, height: spacing.attachmentThumb, borderRadius: radius.surface, overflow: "hidden", backgroundColor: color.muted },
  ring: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: radius.surface, borderWidth: 1, borderColor: color.border },
  centred: { alignItems: "center", justifyContent: "center" },
  fileCard: { width: spacing.attachmentCard, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 8, padding: 6, paddingRight: 28, borderRadius: radius.surface, borderWidth: 1, borderColor: color.border },
  iconBox: { width: spacing.controlLg, height: spacing.controlLg, borderRadius: radius.iconButton, backgroundColor: color.background, alignItems: "center", justifyContent: "center" },
  // A waiting comment's pin, as it is on its design.
  pin: { width: 24, height: 24, alignItems: "center", justifyContent: "center", borderRadius: 12, borderBottomLeftRadius: 3, backgroundColor: color.popover, borderWidth: 2, borderColor: color.mockupPin },
  pinN: { ...text.xs, fontWeight: "600", color: color.foreground },
  wideCard: { width: "auto", minWidth: spacing.attachmentCard, maxWidth: 1.4 * spacing.attachmentCard },
  cardTitle: { fontSize: 15, color: color.foreground },
  cardDetail: { fontSize: 13, color: color.mutedForeground },
  remove: { position: "absolute", top: 6, right: 6, width: spacing.iconMd, height: spacing.iconMd, borderRadius: spacing.iconMd / 2, backgroundColor: color.foreground, alignItems: "center", justifyContent: "center", zIndex: 1 },
  going: { alignSelf: "flex-end", maxWidth: "85%", gap: 4, borderRadius: 16, backgroundColor: color.bubble, padding: 12 },
  goingText: { ...text.base, color: color.chatForeground },
  actions: { flexDirection: "row", gap: 16 },
  link: { ...text.sm, color: color.link },
  muted: { ...text.sm, color: color.mutedForeground },
  error: { ...text.sm, color: color.destructive },
});
