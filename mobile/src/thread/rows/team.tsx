// Subagents and workers in the thread, after the desktop's workers/{subagents,sentence,live,chip}.tsx.
import { useContext, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Row, WorkerStateKind } from "../../../../app/shared/rows";
import type { Item } from "../../../../app/shared/thread";
import { batchNames, batchSplit, batchWords, finished, moreWords, nameJoin, outcomeWords, resultIds, resultsNamed, resultWords, stillRunning, subagentOf, teamStepVerb, UNKNOWN_WORKER } from "../../../../app/shared/workers";
import { WorkerGlyph } from "../../../../app/ui/src/icons/worker-glyphs";
import { DialogButton } from "../../Button";
import { lists } from "../../mac/mac";
import { FindMarks, washed, washOf } from "../Find";
import { useThreadSession } from "../session-context";
import { sheet } from "../../sheets/open";
import { actOn } from "../../workers/act";
import { color, radius, space, text } from "../../theme";
import { Chat, PauseCircle, PlayCircle, StopCircle } from "../../../../app/ui/src/icons";
import { ErrorLine, Glyph, Line, Opening, RowIcon, s, Toggle, useKept } from "./parts";

type Agent = Extract<Item, { kind: "childAgent" }>;
type Worker = { id: string; name: string; kind: WorkerStateKind; word: string };

/** The workers a row names, by their rows; one the phone no longer has reads "a worker", ended, as the desktop's useNamed. */
function useNamed(ids: readonly string[]): Worker[] {
  // As one word, so another row's tick, or theirs that moves none of it, draws nothing here.
  const word = useSyncExternalStore(lists.subscribe, () =>
    JSON.stringify(
      ids.map((id): Worker => {
        const row: Row | undefined = lists.get().rows.find((each) => each.id === id);
        return row?.worker ? { id, name: row.title, kind: row.worker.kind, word: row.worker.word } : { id, name: UNKNOWN_WORKER, kind: "stopped", word: "Ended" };
      }),
    ),
  );
  return useMemo(() => JSON.parse(word) as Worker[], [word]);
}

/** The glyphs of a sentence's workers, up front: one each, the first four, 2 apart [D103]. */
const Glyphs = ({ workers }: { workers: readonly Worker[] }) => (
  <View style={st.glyphs} accessible={false}>
    {workers.slice(0, 4).map((worker) => <WorkerGlyph key={worker.id} id={worker.id} className="size-4" />)}
  </View>
);

/**
 * Workers or subagents started together, one row per batch [D103]: their glyphs and "A and B started working",
 * "… finished" once all are. Opened, a row each with how it went, each opening it as the desktop's tab does. One
 * worker is that one row, opening it.
 */
function BatchRow({ keep, workers, words = `${batchNames(workers)} ${batchWords(workers)}`, onOpen }: { keep: string; workers: readonly Worker[]; words?: string; onOpen: (worker: Worker) => void }) {
  const [open, setOpen] = useKept(keep);
  const marks = useContext(FindMarks);
  const washes = workers.flatMap((worker) => washOf(marks, worker.id) ?? []);
  const line = washed(words, washes.find((wash) => wash.back >= 0) ?? washes[0]);
  if (workers.length === 1)
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={words} accessibilityHint="Opens it" onPress={() => onOpen(workers[0]!)}>
        <Line>
          <Glyphs workers={workers} />
          <Text style={[s.row, s.shrink]} numberOfLines={1}>{line}</Text>
        </Line>
      </Pressable>
    );
  return (
    <View>
      <Toggle open={open} label={words} onPress={() => setOpen(!open)}>
        <Glyphs workers={workers} />
        <Text style={[s.row, s.shrink]} numberOfLines={1}>{line}</Text>
      </Toggle>
      {open && (
        <View style={s.steps}>
          {workers.map((worker) => (
            <Pressable key={worker.id} accessibilityRole="button" accessibilityHint="Opens it" onPress={() => onOpen(worker)}>
              <Line>
                <Glyph><WorkerGlyph id={worker.id} className="size-4 shrink-0" /></Glyph>
                <Text style={[s.row, s.shrink]} numberOfLines={1}>{washed(worker.name, washOf(marks, worker.id))} {outcomeWords(worker)}</Text>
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
  return <BatchRow keep={items[0]!.id} workers={items.map(subagentOf)} onOpen={open} />;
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
 * The parent's rows of its workers [D3009, D3010]: a batch's start, what the lead did to them, and those Stop left
 * running, with Stop them.
 */
export function TeamRow({ item, results = item.kind === "team" ? [item] : [] }: { item: Team; results?: Extract<Item, { kind: "team" }>[] }) {
  const workers = useNamed(item.kind === "team" ? resultIds(results) : item.workers);
  const open = useOpenWorker();
  if (item.kind === "team") {
    const named = resultsNamed(results, workers);
    return <BatchRow keep={item.id} workers={named} words={item.word === "started" ? `${batchNames(named)} ${batchWords(named, true)}` : resultWords(named)} onOpen={open} />;
  }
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
  words: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 1, minWidth: 0 },
  part: { flexDirection: "row", alignItems: "center", flexShrink: 1 },
  name: { flexDirection: "row", alignItems: "center", gap: space(1), flexShrink: 1 },
  // What a worker was told, in a quiet box (the desktop's QuietBrief).
  brief: { borderRadius: radius.control, backgroundColor: color.codeSurface, paddingHorizontal: space(3), paddingVertical: space(2) },
});
