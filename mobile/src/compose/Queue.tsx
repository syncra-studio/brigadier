// The queue on the composer's rail, as the desktop's composer/queue.tsx: what waits for the running turn, one row each
// in sending order (its glyph, its words, Steer, Delete and ⋯ with Edit, and Move up and Move down in place of the
// drag), the list scrolling past 30% of the screen; over them, each `!` command they wait for, with Run in background.
import { choose } from "../ask";
import { type ComponentType, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { ArrowCurvedRight, DotsHorizontal, type IconProps, Play, QueueGlyph, Terminal, Trash } from "../../../app/ui/src/icons";
import type { Draft } from "../../../app/shared/draft";
import { preview, pushOf, type QueuedMessage } from "../../../app/shared/session/queued";
import { attached, QUEUE_WORDS } from "../../../app/shared/session/composer";
import { color, radius, opacity, mono, touch } from "../theme";
import { FadeIn, Shimmer } from "./motion";


/** A message with files, or a file or folder mention (a Mac path the phone may not send): not pulled back to edit here. */
const hasFiles = (draft: Draft) =>
  draft.attachmentIds.length > 0 || draft.parts.some((part) => typeof part !== "string" && (part.kind === "image" || part.kind === "paste" || (part.kind === "mention" && (part.type === "file" || part.type === "folder"))));

export function QueueCard({ items, running, paused, resuming, steer, now, canEdit, error, onResume, onBackground, onSteer, onRemove, onEdit, onAddAgain, onToSession, onMove, pulled }: {
  items: readonly QueuedMessage[];
  /** The `!` commands running now that what's queued waits for: their ids and lines. */
  running: readonly { id: string; line: string }[];
  paused: boolean;
  /** Resume was asked and hasn't settled: its button waits. */
  resuming: boolean;
  /** The agent can steer the running turn. */
  steer: boolean;
  /** Pushing starts a turn and no `!` command runs: a waiting row offers Send now, paused or not (`pushes`). */
  now: boolean;
  /** Edit pulls a message back into the field, so only into an empty one. */
  canEdit: boolean;
  error: string | null;
  /** None in a worker's own tab, whose Resume is the worker's [D293]. */
  onResume?: () => void;
  onBackground: (command: { id: string; line: string }) => void;
  onSteer: (id: string) => void;
  onRemove: (id: string) => void;
  onEdit: (id: string) => void;
  onAddAgain: (id: string) => void;
  /** A message for a worker that ended goes to the session instead [D96]. */
  onToSession: (id: string) => void;
  /** Settles when Rust has the move. */
  /** Moves it to `to` among the rows as shown (`shown`); settles when Rust has it. */
  onMove: (id: string, to: number, shown: readonly QueuedMessage[]) => Promise<void>;
  /** A message pulled back to edit that isn't this phone's: Put back returns it to its place. */
  pulled?: { text: string; onPutBack: () => void } | null;
}) {
  // The order the user made, held by id until every move has settled, so Rust's order never undoes one in flight.
  const [held, setHeld] = useState<{ order: readonly string[]; moving: number } | null>(null);
  const rank = new Map(held?.order.map((id, at) => [id, at]));
  const shown = held ? [...items].sort((a, b) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity)) : items;
  const move = (id: string, to: number) => {
    const order = shown.filter((each) => each.id !== id).map((each) => each.id);
    order.splice(to, 0, id);
    setHeld((now) => ({ order, moving: (now?.moving ?? 0) + 1 }));
    void onMove(id, to, shown)
      .catch(() => {}) // the failure comes back as `error`
      .finally(() => setHeld((now) => (now && now.moving > 1 ? { ...now, moving: now.moving - 1 } : null)));
  };
  const { height } = useWindowDimensions();
  if (items.length === 0 && running.length === 0 && !pulled) return null;
  return (
    <View accessibilityLabel={QUEUE_WORDS.label}>
      {paused ? (
        <View style={st.line}>
          <View style={st.dot} />
          <Text style={st.muted}>{QUEUE_WORDS.paused}</Text>
          {onResume ? <Small title="Resume" icon={Play} disabled={resuming} onPress={onResume} /> : null}
        </View>
      ) : null}
      {running.map((command) => (
        <View key={command.id} style={st.line}>
          <Text style={[st.words, { fontFamily: mono }]} numberOfLines={1}>
            <Text style={st.faded}>Running </Text>
            {command.line}
          </Text>
          <Small title="Run in background" disabled={resuming} onPress={() => onBackground(command)} />
        </View>
      ))}
      {pulled ? (
        <View style={st.line}>
          <Text style={st.words} numberOfLines={1}>{pulled.text.replace(/\s+/g, " ").trim()}</Text>
          <Text style={st.note} numberOfLines={1}>Being edited</Text>
          <Small title="Put back" disabled={resuming} onPress={pulled.onPutBack} />
        </View>
      ) : null}
      <ScrollView style={{ maxHeight: height * 0.3, flexGrow: 0 }} contentContainerStyle={{ padding: 4 }} keyboardShouldPersistTaps="handled" accessibilityLabel={QUEUE_WORDS.list}>
        {shown.map((item, index) => {
          const local = item.state === "local";
          const unadded = item.state === "unadded";
          const lost = unadded || item.state === "uncertain";
          const deciding = item.state === "deciding";
          const push = pushOf(item, steer, now, lost);
          const movable = items.length > 1 && !local && !lost;
          const editable = lost || (canEdit && !local && item.state !== "delivered" && !item.peer && !item.shell && !item.to && !hasFiles(item.draft));
          const more = () => {
            const actions = [
              { title: "Edit", go: () => onEdit(item.id), off: !editable },
              ...(item.to?.ended ? [{ title: "Send to the session instead", go: () => onToSession(item.id), off: false }] : []),
              ...(movable && index > 0 ? [{ title: "Move up", go: () => move(item.id, index - 1), off: false }] : []),
              ...(movable && index < shown.length - 1 ? [{ title: "Move down", go: () => move(item.id, index + 1), off: false }] : []),
            ];
            choose(undefined, actions.map((each) => each.title), { disabledButtonIndices: actions.flatMap((each, at) => (each.off ? [at] : [])) }).then((at) => at !== null && !actions[at]?.off && actions[at]?.go());
          };
          const words = preview(item.draft);
          const files = attached(item.draft);
          return (
            <FadeIn key={item.id}>
              <View style={st.row} accessibilityState={{ busy: deciding }}>
                <View style={st.glyph}>{deciding ? <ActivityIndicator size="small" color={color.queueGlyph} /> : item.shell ? <View accessible accessibilityLabel="Shell command"><Terminal width={15} height={15} color={color.queueGlyph} /></View> : <QueueGlyph width={15} height={15} color={color.queueGlyph} />}</View>
                <Text style={[st.words, item.shell && { fontFamily: mono, fontSize: 15 }]} numberOfLines={1}>
                  {words ? (
                    <>
                      {words}
                      {files ? <Text style={st.faded}> · {files}</Text> : null}
                    </>
                  ) : (
                    <Text style={st.faded}>{files}</Text>
                  )}
                </Text>
                {item.peer ? <Text style={st.note} numberOfLines={1}>From {item.peer.title ?? "another session"}</Text> : null}
                {lost ? (
                  <Text style={st.note} numberOfLines={1}>{unadded ? QUEUE_WORDS.notAdded : QUEUE_WORDS.maybeNotAdded}</Text>
                ) : deciding ? (
                  <Shimmer style={st.note}>{QUEUE_WORDS.deciding}</Shimmer>
                ) : item.waits ? (
                  <Text style={st.note} numberOfLines={1}>{item.waits}</Text>
                ) : item.to ? (
                  <Text style={st.note} numberOfLines={1}>To {item.to.name ?? "a worker"}</Text>
                ) : null}
                {lost ? <Small title={QUEUE_WORDS.addAgain} onPress={() => onAddAgain(item.id)} /> : null}
                {/* One for a worker steers into that worker's turn, while it has one. */}
                {push ? <Small title={push === "steer" ? QUEUE_WORDS.steer : QUEUE_WORDS.sendNow} icon={ArrowCurvedRight} accessibilityLabel={push === "steer" ? `${QUEUE_WORDS.steer}: ${QUEUE_WORDS.steerTip}` : QUEUE_WORDS.sendNowTip} disabled={local} onPress={() => onSteer(item.id)} /> : null}
                <Icon accessibilityLabel={item.shell ? QUEUE_WORDS.deleteCommand : QUEUE_WORDS.deleteMessage} disabled={local || (item.state === "delivered" && !item.refused)} onPress={() => onRemove(item.id)}>
                  <Trash width={17} height={17} color={color.mutedForeground} />
                </Icon>
                <Icon accessibilityLabel={QUEUE_WORDS.actions} onPress={more}>
                  <DotsHorizontal width={17} height={17} color={color.mutedForeground} />
                </Icon>
              </View>
            </FadeIn>
          );
        })}
      </ScrollView>
      {error ? <Text style={st.error}>{error}</Text> : null}
    </View>
  );
}

/** A ghost button with words, its icon first where it has one. */
function Small({ title, icon: Glyph, accessibilityLabel, disabled, onPress }: { title: string; icon?: ComponentType<IconProps>; accessibilityLabel?: string; disabled?: boolean; onPress: () => void }) {
  // Accessibility type sizes leave no room beside the row's words: the glyph alone says it.
  const bare = useWindowDimensions().fontScale >= 1.6 && !!Glyph;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={10} style={({ pressed }) => [st.small, pressed && { backgroundColor: color.fill }, disabled && { opacity: opacity.disabled }]}>
      {Glyph ? <Glyph width={15} height={15} color={color.mutedForeground} /> : null}
      {bare ? null : <Text style={st.smallText}>{title}</Text>}
    </Pressable>
  );
}

/** A ghost icon button, 34 across with a finger's reach. */
function Icon({ accessibilityLabel, disabled, onPress, children }: { accessibilityLabel: string; disabled?: boolean; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={8} style={({ pressed }) => [st.icon, pressed && { backgroundColor: color.fill }, disabled && { opacity: opacity.disabled }]}>
      {children}
    </Pressable>
  );
}

// iOS sizes: 15 pt words, 13 pt notes; rows and buttons a finger's reach.
const st = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch, paddingHorizontal: 12 },
  row: { flexDirection: "row", alignItems: "center", gap: 8, minHeight: touch, paddingLeft: 8, paddingRight: 4, borderRadius: radius.control },
  glyph: { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.warning },
  words: { fontSize: 15, color: color.foreground, flex: 1 },
  muted: { fontSize: 15, color: color.mutedForeground, flex: 1 },
  faded: { color: color.mutedForeground },
  note: { fontSize: 13, color: color.mutedForeground, flexShrink: 1, maxWidth: 140 },
  small: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 30, paddingHorizontal: 8, borderRadius: 15 },
  smallText: { fontSize: 15, color: color.mutedForeground },
  icon: { width: 34, height: 34, alignItems: "center", justifyContent: "center", borderRadius: 17 },
  error: { fontSize: 13, color: color.destructive, paddingHorizontal: 12, paddingBottom: 4 },
});
