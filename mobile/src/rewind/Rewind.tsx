// The rewind dialog, as the desktop's session/rewind.tsx and components/thread/rewind.tsx (RewindForm on ConfirmForm)
// [D384, D481]: Rust's preview first, then the chat back to just before the message, its files kept or the agent's changes undone, and the
// message back in the composer; after an undo, Redo file changes puts them back.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowCurvedLeft, Chat, Pencil, Reload, Warning } from "../../../app/ui/src/icons";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Draft } from "../../../app/shared/draft";
import { plural, sentAt } from "../../../app/shared/words";
import type { ComposerRow } from "../../../app/shared/session/queued";
import { previewOf, redoneWords, rewindBlocked, rewindStays, REWIND_WORDS as W, type RewindPreview, rewoundWords, unreachable, why } from "../../../app/shared/session/rewind";
import { DialogButton } from "../Button";
import { forMac, newId } from "../compose/state";
import { store } from "../../../app/shared/store";
import { macNow } from "../link";
import { computers, lists, thread } from "../mac/mac";
import { color, space, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { Card, group, icon } from "../sheets/group";
import { Sheet, st } from "../sheets/Sheet";

/**
 * A rewind whose answer was lost, kept per Mac outside the dialog, so the menu offers Try again under its id after a
 * reconnect, its message gone from the thread or not.
 */
export type Lost = { mac: string; id: string; cid: string; op: string; restore: boolean; text: string; draft?: Draft | null };
export const lostRewinds = store<readonly Lost[]>([]);
const keepLost = (op: string, each: Lost | null) => lostRewinds.set([...lostRewinds.get().filter((one) => one.op !== op), ...(each ? [each] : [])]);

export function Rewind({ id, cid, text, draft, lost: was, onBack, onClose }: { id: string; cid: string; text: string; draft?: Draft | null; lost?: Lost; onBack?: () => void; onClose: () => void }) {
  const { run, drafts } = forMac();
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The preview couldn't reach the computer: a friendly line with Try again, not its error [D144 D150].
  const [away, setAway] = useState(false);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  // One id for all of this dialog's tries: a reply lost after the rewind landed is answered as already done.
  const [op] = useState(() => was?.op ?? newId());
  // A restore undoes every turn from here as they are when it runs: a turn starting or ending reads the preview again,
  // and a choice made on the old one is made again.
  const turns = useSyncExternalStore(thread.subscribe, () => {
    const session = thread.get()?.id === id ? thread.get()?.session : null;
    return (session?.turns ?? []).map((turn) => `${turn.id}:${turn.status}`).join(" ");
  });
  // One request at a time, taps before the spinner shows included; none once it's done.
  const going = useRef(false);
  const row = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((each) => each.id === id)) as ComposerRow | undefined;
  const blocked = rewindBlocked(row);
  // The agent works: its turn stops first, as the desktop's Edit does, unless the rewind waits anyway; the preview is
  // read once it has ended.
  const [stopping, setStopping] = useState(() => !!row?.running && !was && !blocked);
  useEffect(() => {
    if (stopping) void run(["stop", id]).then((reply) => !reply.ok && (setStopping(false), setError(why(reply))));
  }, []);
  const waiting = stopping && !!row?.running;
  // Moved on by a refused rewind: what it was shown may be stale, so it's read again before another try.
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (going.current || waiting) return;
    let live = true;
    setPreview(null);
    setRestore(false);
    setAway(false);
    void run(["rewind", id, cid, "--preview"]).then((reply) => live && (reply.ok ? setPreview(previewOf(reply)) : unreachable(reply) ? setAway(true) : setError(why(reply))));
    return () => void (live = false);
  }, [turns, tries, waiting]);
  // The choice of a try whose answer was lost: Try again sends it under the same id, preview or none, as Rust answers
  // a rewind already done as done.
  const [lost, setLost] = useState<boolean | null>(was?.restore ?? null);
  const go = (restore: boolean) => {
    if (going.current || (!preview && lost === null) || (lost === null && (row?.running || blocked))) return;
    going.current = true;
    setBusy(true);
    setError(null);
    // The Mac it goes to, kept under that one whatever is connected when its answer comes.
    const mac = macNow();
    void run(["rewind", id, cid, "--op", op, ...(restore ? ["--restore"] : [])]).then((reply) => {
      setBusy(false);
      if (!reply.ok) {
        going.current = false;
        // A try after a lost one stays unknown when refused ("queued" comes before Rust looks for it done): only an
        // answer that it went settles it.
        const unknown = lost !== null || ["closed", "disconnected", "uncertain", "unfinished"].includes(reply.error);
        setLost(unknown ? restore : null);
        keepLost(op, unknown ? { mac, id, cid, op, restore, text, draft } : null);
        if (!unknown) setTries((n) => n + 1);
        return setError(why(reply));
      }
      // The message back in the composer, above what's typed there, its files with it; a `!` command's report as the
      // command. Under the dialog's one id, so it comes back once.
      keepLost(op, null);
      drafts.takeBack(run, id, { cid: op, parts: draft?.shell ? [`!${draft.shell}`] : (draft?.parts ?? [text]), attachmentIds: draft?.shell ? [] : (draft?.attachmentIds ?? []) });
      // An undo done already (its first answer lost) says no count: Redo stays offered for it.
      setDone({ words: rewoundWords(reply, restore), redo: restore && (reply.restored > 0 || reply.already === true) });
    });
  };
  // Rewound: what came of it stays here, with Redo file changes after an undo (the desktop's toast).
  const [done, setDone] = useState<{ words: string; redo: boolean; retry?: boolean } | null>(null);
  if (done) {
    // Redo file changes, one deep [D1196, D1246]: what came back, and what stayed as edited since.
    const redo = () => {
      setDone({ words: W.puttingBack, redo: false });
      void run(["rewind", id, cid, "--op", op, "--undo"]).then((reply) => setDone({ words: redoneWords(reply), redo: !reply.ok, retry: !reply.ok }));
    };
    return <Sheet fit title={W.confirm} description={done.words} onBack={onBack} onClose={onClose} footer={done.redo ? <DialogButton title={done.retry ? "Try again" : W.redo} variant="secondary" size="lg" onPress={redo} /> : undefined} />;
  }
  const chosen = lost ?? restore;
  const { paths, can, cant, none, stays: lines } = rewindStays(preview);
  const sharer = preview?.sharer && lists.get().rows.find((row) => row.id === preview.sharer!.id)?.title;
  const stays = lines.map((line) => <Note key={line}>{line}</Note>);
  const { message, goes } = after(id, cid);
  const reread = () => (setError(null), setTries((n) => n + 1));
  return (
    <Sheet
      pin
      start="large"
      title={W.confirm}
      onBack={onBack}
      onClose={onClose}
      footer={
        lost !== null ? <DialogButton title="Try again" size="lg" busy={busy} onPress={() => go(lost)} />
          : !preview && error ? <DialogButton title="Try again" size="lg" onPress={reread} />
          : <DialogButton title={error ? "Try again" : W.confirm} Icon={away ? undefined : ArrowCurvedLeft} size="lg" busy={busy || (!preview && !error && !away) || (!error && !!row?.running)} disabled={away || !preview || preview.error !== undefined || !!row?.running || !!blocked} onPress={() => go(restore)} />
      }
    >
      <View style={{ gap: 8 }}>
        <View style={styles.quote}><Text style={st.lineText} numberOfLines={2}>{text}</Text></View>
        <View style={styles.meta}>{icon(Chat, color.quietForeground)}<Text style={styles.metaText}>{message?.sentAt ? `Your message · ${sentAt(message.sentAt)}` : "Your message"}</Text></View>
      </View>
      <Text style={group.heading}>What happens</Text>
      <Card>
        <Row Icon={ArrowCurvedLeft} title="The chat goes back to before this message" line={goes ? `Everything after it goes away: ${goes}` : undefined} />
        <Row Icon={Pencil} title="This message comes back to the composer" line="Change it if you like, then send it again" />
      </Card>
      {away ? (
        <Card>
          <View style={styles.row}>
            {icon(Warning, color.warning)}
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={st.lineText}>Can't reach {computers.get()[macNow()]?.name || "your computer"}</Text>
              <Text style={group.detail}>Open Brigadier on it, then try again.</Text>
            </View>
            <DialogButton title="Try again" variant="soft" Icon={Reload} onPress={reread} />
          </View>
        </Card>
      ) : null}
      {/* A try whose answer was lost shows its choice, fixed: Try again sends just that. */}
      {lost !== null && !can && <Note>{lost ? W.restore : W.keep}, as chosen before.</Note>}
      {can && (
        <>
          <Text style={group.heading}>Files</Text>
          <View accessibilityRole="radiogroup"><Card>
            <Choice on={!chosen} label={W.keep} onPress={() => lost === null && setRestore(false)}>
              <Note>{W.keepNote}</Note>
            </Choice>
            <Choice on={chosen} label={W.restore} onPress={() => lost === null && setRestore(true)}>
              <Note>{W.undoes(paths)}</Note>
              <Note>{W.yours}</Note>
              {stays}
              <Note>{W.ignored}</Note>
              {preview?.commits && <Note>{W.commits}</Note>}
            </Choice>
          </Card></View>
        </>
      )}
      {none && (
        <View style={{ gap: space(0.5) }}>
          {cant ? <Note>{cant}</Note> : <><Note>{W.nothingBack}</Note>{stays}</>}
        </View>
      )}
      {preview?.sharer && <Note>{W.sharer(sharer || undefined, preview.sharer.now)}</Note>}
      {(preview?.workers ?? []).length > 0 && <Note>{W.stops(preview?.workers ?? [])}</Note>}
      {(preview?.merges ?? []).length > 0 && <Note>{W.merges(preview?.merges ?? [], can && chosen, can)}</Note>}
      {blocked && lost === null ? <Note>{blocked}</Note> : null}
      <ErrorLine error={preview?.error ?? error} xs />
    </Sheet>
  );
}

/** The message, and what goes away after it in the thread as the phone has it: its replies and the messages after. */
function after(id: string, cid: string) {
  const items = (thread.get()?.id === id ? thread.get()?.session?.items : undefined) ?? [];
  const at = items.findIndex((item) => item.kind === "message" && item.cid === cid);
  const message = at < 0 ? undefined : (items[at] as Extract<(typeof items)[number], { kind: "message" }>);
  const later = at < 0 ? [] : items.slice(at + 1).filter((item) => item.kind === "message");
  const replies = new Set(later.filter((item) => item.kind === "message" && item.role === "assistant").map((item) => item.turnId)).size;
  const messages = later.filter((item) => item.kind === "message" && item.role === "user" && item.origin !== "system").length;
  const goes = [replies && plural(replies, "reply", "replies"), messages && plural(messages, "message", "messages")].filter(Boolean).join(", ");
  return { message, goes };
}

/** A "What happens" row: its icon, what, a grey line under; it wraps. */
const Row = ({ Icon, title, line }: { Icon: Parameters<typeof icon>[0]; title: string; line?: string }) => (
  <View style={styles.row}>
    {icon(Icon)}
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={st.lineText}>{title}</Text>
      {line ? <Text style={group.detail}>{line}</Text> : null}
    </View>
  </View>
);

const Note = ({ children }: { children: React.ReactNode }) => <Text style={group.detail}>{children}</Text>;

/** A choice, the desktop's Radio: a ring before its label and notes, filled when chosen. */
function Choice({ on, label, onPress, children }: { on: boolean; label: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable accessibilityRole="radio" accessibilityState={{ checked: on }} onPress={onPress} style={({ pressed }) => [styles.choice, pressed && { backgroundColor: color.fill }]}>
      <View style={[styles.ring, on && styles.ringOn]}>{on ? <View style={styles.dot} /> : null}</View>
      <View style={{ flex: 1, gap: space(0.5) }}>
        <Text style={st.lineText}>{label}</Text>
        {children}
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  choice: { flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: touch, paddingHorizontal: 14, paddingVertical: 11 },
  // On the label's first line.
  ring: { width: 22, height: 22, marginTop: 1, borderRadius: 11, borderWidth: 1.5, borderColor: color.mutedForeground, alignItems: "center", justifyContent: "center" },
  ringOn: { borderColor: color.foreground, backgroundColor: color.foreground },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: color.background },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: touch, paddingHorizontal: 16, paddingVertical: 12 },
  quote: { borderRadius: 20, backgroundColor: color.card, paddingHorizontal: 16, paddingVertical: 12 },
  meta: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 4 },
  metaText: { fontSize: 13, color: color.quietForeground },
});
