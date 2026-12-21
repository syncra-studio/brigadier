// Subagents and workers in the thread, after the desktop's workers/{subagents,sentence,live,chip}.tsx.
import { useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Row } from "../../../../app/shared/rows";
import type { Item } from "../../../../app/shared/thread";
import { type Part, subagentParts, teamParts } from "../../../../app/shared/team-words";
import { asWorker, batchSplit, finished, moreWords, nameJoin, stillRunning, subagentOf, teamStepVerb, UNKNOWN_WORKER, type Worker } from "../../../../app/shared/workers";
import { WorkerGlyph } from "../../../../app/ui/src/icons/worker-glyphs";
import { DialogButton } from "../../Button";
import { lists } from "../../mac/mac";
import { useThreadSession } from "../session-context";
import { sheet } from "../../sheets/open";
import { actOn } from "../../workers/act";
import { color, fontWeight, radius, space, text } from "../../theme";
import { Chat, PauseCircle, PlayCircle, StopCircle } from "../../../../app/ui/src/icons";
import { ErrorLine, Glyph, Line, Opening, RowIcon, s, Toggle, useKept } from "./parts";

type Agent = Extract<Item, { kind: "childAgent" }>;

/** The workers a row names, by their rows; one the phone no longer has reads "a worker", ended, as the desktop's useNamed. */
function useNamed(ids: readonly string[]): Worker[] {
  // As one word, so another row's tick, or theirs that moves none of it, draws nothing here.
  const word = useSyncExternalStore(lists.subscribe, () =>
    JSON.stringify(
      ids.map((id): Worker => {
        const row: Row | undefined = lists.get().rows.find((each) => each.id === id);
        if (!row?.worker) return { id, name: UNKNOWN_WORKER, kind: "stopped", word: "Ended", startedAt: 0 };
        const { name, kind, word, startedAt, lastAt } = asWorker({ ...row, worker: row.worker });
        return { id, name, kind, word, startedAt, lastAt: finished({ kind }) ? lastAt : undefined };
      }),
    ),
  );
  return useMemo(() => JSON.parse(word) as Worker[], [word]);
}

/** The glyphs of a sentence's workers, up front: one each, the first four, 2 apart [D103]. */
export const Glyphs = ({ workers }: { workers: readonly { id: string }[] }) => (
  <View style={st.glyphs} accessible={false}>
    {workers.slice(0, 4).map((worker) => <WorkerGlyph key={worker.id} id={worker.id} className="size-4" />)}
  </View>
);

const partWords = (parts: readonly Part[]) => parts.map(({ name, words, time }) => `${name} ${words}${time ? ` · ${time}` : ""}`).join(", ");

/** "Retry backoff finished · 7m 23s": each clause's time quieter. */
const Said = ({ parts }: { parts: readonly Part[] }) => (
  <Text style={[s.row, s.shrink]} numberOfLines={1}>
    {parts.map(({ name, words, time }, at) => (
      <Text key={at}>
        {at > 0 && ", "}
        {name} {words}
        {time ? <Text style={[s.object, st.time]}> · {time}</Text> : null}
      </Text>
    ))}
  </Text>
);

/** The desktop's AgentKindTag: they are Brigadier's workers, not the agent CLI's subagents. */
const Tag = () => <View style={st.tag}><Text style={st.tagWords}>Worker</Text></View>;

/**
 * Workers or subagents started together, one row per batch [D103]: their glyphs and "A and B started working", each
 * one's end in its place as it comes. Opened, a row each with how it went, each opening it as the desktop's tab does.
 * One worker is that one row, opening it. `tag`: they are Brigadier's workers.
 */
function BatchRow({ keep, workers, parts, own, tag = false, onOpen }: { keep: string; workers: readonly Worker[]; parts: readonly Part[]; own: (worker: Worker) => Part; tag?: boolean; onOpen: (worker: Worker) => void }) {
  const [open, setOpen] = useKept(keep);
  if (workers.length === 0) return null;
  const words = partWords(parts);
  if (workers.length === 1)
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={words} accessibilityHint="Opens it" onPress={() => onOpen(workers[0]!)}>
        <Line>
          <Glyphs workers={workers} />
          <Said parts={parts} />
          {tag && <Tag />}
        </Line>
      </Pressable>
    );
  return (
    <View>
      <Toggle open={open} label={words} onPress={() => setOpen(!open)}>
        <Glyphs workers={workers} />
        <Said parts={parts} />
        {tag && <Tag />}
      </Toggle>
      {open && (
        <View style={s.steps}>
          {workers.map((worker) => (
            <Pressable key={worker.id} accessibilityRole="button" accessibilityLabel={partWords([own(worker)])} accessibilityHint="Opens it" onPress={() => onOpen(worker)}>
              <Line>
                <Glyph><WorkerGlyph id={worker.id} className="size-4 shrink-0" /></Glyph>
                <Said parts={[own(worker)]} />
              </Line>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

/** A batch of the agent CLI's own subagents [D78, D115]: each opens in the session's Workers sheet. */
export function SubagentRow({ items }: { items: readonly Agent[] }) {
  const { id } = useThreadSession();
  const open = (worker: Worker) => {
    if (id) sheet.set({ kind: "workers", id, agent: worker.id });
  };
  const workers = items.map(subagentOf);
  return <BatchRow keep={items[0]!.id} workers={workers} {...subagentParts(workers)} onOpen={open} />;
}

/** Opens a worker's thread in the Workers sheet [mobile-fixes D7]; one gone opens nothing. */
function useOpenWorker() {
  const { id } = useThreadSession();
  return (worker: Worker) => {
    if (id && lists.get().rows.some((row) => row.id === worker.id)) sheet.set({ kind: "workers", id, worker: worker.id });
  };
}

/** "2 workers still running · Stop them", as the desktop's StillRows: Stop them ends those still at work. */
function StillRow({ workers }: { workers: readonly Worker[] }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const owner = useThreadSession().id;
  const stop = () => {
    if (!owner || stopping) return;
    setStopping(true);
    setError(null);
    void actOn(owner, "stop", workers.map((worker) => worker.id)).then((reply) => {
      setStopping(false);
      if (!reply.ok) setError(`Couldn't stop ${workers.length === 1 ? "the worker" : "the workers"}: ${String(reply.message ?? reply.error)}`);
    });
  };
  return (
    <View>
      <Line>
        <Glyphs workers={workers} />
        <Text style={[s.row, s.shrink]} numberOfLines={1}>{stillRunning(workers.length)}</Text>
        <DialogButton title="Stop them" variant="link-blue" size="inline" disabled={stopping} onPress={stop} />
      </Line>
      <ErrorLine error={error} />
    </View>
  );
}

/** A worker's name as the desktop's WorkerName draws it, its glyph before it where the sentence has none up front. */
function Names({ workers }: { workers: readonly Worker[] }) {
  const { named, more } = batchSplit(workers);
  const parts = [...named.map((worker) => ({ id: worker.id, name: worker.name })), ...(more > 0 ? [{ id: "", name: moreWords(more) }] : [])];
  return (
    <>
      {parts.map((part, index) => (
        <View key={part.id || "more"} style={st.part}>
          {index > 0 && <Text style={s.row}>{nameJoin(index, parts.length)}</Text>}
          <View style={st.name}>
            {part.id ? <WorkerGlyph id={part.id} className="size-icon-xs shrink-0" /> : null}
            <Text style={[s.row, s.shrink, part.id ? { color: color.stripForeground } : null]} numberOfLines={1}>{part.name}</Text>
          </View>
        </View>
      ))}
    </>
  );
}

type Team = Extract<Item, { kind: "team" | "team_step" | "team_still" }>;

const STEP_ICONS = { messaged: Chat, stopped: StopCircle, paused: PauseCircle, resumed: PlayCircle };

/**
 * The parent's rows of its workers [D3009, D3010]: a batch's start, settling in its place as each ends, each run's
 * result, what the lead did to them, and those Stop left running, with Stop them.
 */
export function TeamRow({ item }: { item: Team }) {
  const workers = useNamed(item.workers);
  const open = useOpenWorker();
  if (item.kind === "team") return <BatchRow keep={item.id} workers={workers} {...teamParts(item, workers)} tag onOpen={open} />;
  if (item.kind === "team_still") {
    const live = workers.filter((worker) => !finished(worker));
    if (live.length === 0) return null;
    return <StillRow workers={live} />;
  }
  const icon = STEP_ICONS[item.type];
  const head = (
    <>
      <Glyph><RowIcon icon={icon} /></Glyph>
      <View style={st.words}>
        <Text style={s.row}>{teamStepVerb(item)}</Text>
        <Names workers={item.type === "messaged" ? workers.slice(0, 1) : workers} />
      </View>
    </>
  );
  if (item.type !== "messaged" || !item.text) return <Line>{head}</Line>;
  return (
    <Opening keep={item.id} label={`${teamStepVerb(item)} ${workers[0]?.name ?? UNKNOWN_WORKER}`} detail={<View style={st.brief}><Text style={[text.sm, { color: color.toolBoxText }]} selectable>{item.text}</Text></View>}>
      {head}
    </Opening>
  );
}

const st = StyleSheet.create({
  glyphs: { flexDirection: "row", alignItems: "center", gap: space(0.5), minHeight: space(5.25) },
  time: { fontVariant: ["tabular-nums"] },
  tag: { alignSelf: "center", borderRadius: radius.badge, backgroundColor: color.fill, paddingHorizontal: space(1.5), paddingVertical: space(0.5) },
  tagWords: { ...text["2xs"], fontWeight: fontWeight.medium, color: color.mutedForeground },
  words: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 1, minWidth: 0 },
  part: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  name: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 1 },
  // What a worker was told, in a quiet box (the desktop's QuietBrief).
  brief: { borderRadius: radius.control, backgroundColor: color.codeSurface, paddingHorizontal: space(3), paddingVertical: space(2) },
});
