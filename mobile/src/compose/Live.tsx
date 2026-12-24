// Live work on the composer rail and a prolonged outage in the chat header.
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { failure, type Runner } from "../../../app/shared/session/run";
import type { Item } from "../../../app/shared/thread";
import { jobName, QUIT_WORDS } from "../../../app/shared/rows";
import { liveBackground, onHand, pauseResumeTargets, stripWords, subagentItems, subagentOf } from "../../../app/shared/workers";
import { ChevronRight, X } from "../../../app/ui/src/icons";
import { choose } from "../ask";
import { Terminal } from "../../../app/ui/src/icons/thread";
import { TeamGlyph } from "../../../app/ui/src/icons/worker-glyphs";
import { lists, thread } from "../mac/mac";
import { quiet, quietOn } from "../link";
import { say } from "../lists/actions";
import { sheet } from "../sheets/open";
import { color, space, touch } from "../theme";
import { Link } from "./parts";
import { sayProblem } from "./state";
import type { Mac } from "../../modules/link";
import { type Status, useStanding } from "../macs/Macs";
import { actOn, type How } from "../workers/act";
import { useWorkers, type Worker, WorkerLine } from "../workers/Workers";

type Agent = Extract<Item, { kind: "childAgent" }>;
type Job = ReturnType<typeof liveBackground>[number];
/** One thing at work in the strip: a worker or review, a running subagent, a background command or watch. */
export type Live = { kind: "worker"; worker: Worker } | { kind: "subagent"; agent: Agent } | { kind: "background"; job: Job };

/** Session `id`'s live work, as the desktop's strip: its workers and reviews on hand, its running subagents, its own background jobs; none, no strip. */
export function useLiveWork(id: string): Live[] {
  const workers = useWorkers(id);
  const rows = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  const items = useSyncExternalStore(thread.subscribe, () => {
    const session = thread.get()?.id === id ? thread.get()?.session : undefined;
    return session?.subagents ?? session?.items;
  });
  return useMemo(
    () => [
      ...workers.filter(onHand).map((worker) => ({ kind: "worker" as const, worker })),
      ...subagentItems(items, true).map((agent) => ({ kind: "subagent" as const, agent })),
      ...liveBackground(rows.find((row) => row.id === id)).map((job) => ({ kind: "background" as const, job })),
    ],
    [workers, items, rows, id],
  );
}

/**
 * Live work, as the desktop's strip: a lone worker, review, subagent or background job is its own row (a worker with
 * Pause or Resume and End, under review only End review); more are counted on one line. A tap opens the Workers
 * sheet, the phone's Workers tab, with Pause all and End all, or Background for jobs alone.
 */
export function LiveWork({ id, workers: live }: { id: string; workers: readonly Live[] }) {
  const [busy, setBusy] = useState(false);
  const act = (how: How, ids: readonly string[]) => {
    setBusy(true);
    void actOn(id, how, ids).then((reply) => {
      setBusy(false);
      if (!reply.ok && reply.error !== "closed") say(failure(reply));
    });
  };
  const { ordered, reviewOf } = pauseResumeTargets(live.flatMap((each) => (each.kind === "worker" ? [each.worker] : [])));
  const agents = live.flatMap((each) => (each.kind === "subagent" ? [each.agent] : []));
  const jobs = live.flatMap((each) => (each.kind === "background" ? [each.job] : []));
  const count = ordered.length + agents.length + jobs.length;
  const words = stripWords(ordered, agents.map(subagentOf), jobs);
  const worker = ordered[0];
  const agent = agents[0];
  const job = jobs[0];
  const background = () => sheet.set({ id, kind: "background" });
  const row = (label: string, glyph: React.ReactNode, onPress: () => void) => (
    <Pressable accessibilityRole="button" accessibilityLabel={`${label}, show`} onPress={onPress} style={({ pressed }) => [st.workersRow, pressed && { opacity: 0.7 }]}>
      {glyph}
      <Text style={st.workersWords} numberOfLines={1}>{label}</Text>
      <ChevronRight width={14} height={14} color={color.mutedForeground} />
    </Pressable>
  );
  return (
    <View accessibilityLabel="Live work">
      {count === 1 && worker ? (
        <WorkerLine compact worker={worker} review={reviewOf.get(worker.id)} busy={busy} onOpen={() => sheet.set({ id, kind: "workers", worker: worker.id })} onAct={(how, target) => act(how, [target])} />
      ) : count === 1 && agent ? (
        <WorkerLine compact worker={subagentOf(agent)} onOpen={() => sheet.set({ id, kind: "workers", agent: agent.id })} />
      ) : count === 1 && job ? (
        row(jobName(job) || (job.pid === 0 ? "Watching in background" : "Running in background"), <Terminal width={16} height={16} color={color.mutedForeground} />, background)
      ) : (
        row(words, <TeamGlyph className="size-4" />, ordered.length + agents.length > 0 ? () => sheet.set({ id, kind: "workers" }) : background)
      )}
    </View>
  );
}

/** This computer's chats its quit stopped. */
const quitRows = () => lists.get().rows.filter((row) => row.quit && !row.archived);

/**
 * That Brigadier's quit stopped this chat (`shown`), as the desktop's notice: Resume carries it on, and Resume all every
 * chat the quit stopped, once its sheet says how many. ✕ hides it for this view.
 */
export function useQuit(id: string, shown: boolean, run: Runner, onResume: () => void): ReactNode {
  const [gone, setGone] = useState(false);
  const count = useSyncExternalStore(lists.subscribe, () => (shown ? quitRows().length : 0));
  if (!shown || gone) return null;
  const all = async () => {
    const asked = new Set(quitRows().map((row) => row.id));
    if ((await choose(QUIT_WORDS, [`Resume all ${asked.size}`], { message: `${asked.size} chats` })) !== 0) return;
    // Those still stopped: one resumed or stopped elsewhere while the sheet was up is left alone.
    const rows = quitRows().filter((row) => asked.has(row.id));
    if (rows.some((row) => row.id === id)) onResume();
    const replies = await Promise.all(rows.filter((row) => row.id !== id).map((row) => run(["queue", row.id, "resume"])));
    const refused = replies.find((reply) => !reply.ok);
    if (refused) sayProblem(failure(refused));
  };
  return (
    <View style={st.quit}>
      {/* Its words are never cut: larger type wraps them, its actions then under them. */}
      <View style={st.quitWords}>
        <Text style={st.quitText}>{QUIT_WORDS}</Text>
        <Link title="Resume" onPress={onResume} />
        {count > 1 ? <Link title={`Resume all ${count}`} onPress={() => void all()} /> : null}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="Dismiss" onPress={() => setGone(true)} style={st.close}>
        <X width={14} height={14} color={color.mutedForeground} />
      </Pressable>
    </View>
  );
}

/** The title stays put through a short break. Show the reason and Retry only once
 * the computer is known to be unavailable, and never for a different computer. */
export function useDown(_id: string, pk: string, paired: { macs: Mac[]; status: Record<string, Status> }, onConnect: (mac: Mac) => void) {
  const line = useStanding();
  const hushed = useSyncExternalStore(quiet.subscribe, () => quietOn(pk));
  const status = paired.status[pk];
  if (hushed || !status || status === "connected") return null;
  const mac = paired.macs.find((each) => each.pk === pk);
  if (!mac) return null;
  const trying = status === "connecting" || status === "lost";
  // App also retries unreachable, last-seen and paused computers in the background.
  const automatic = trying || status === "unreachable" || typeof status === "object";
  const words = trying ? "Reconnecting…" : line(status, mac);
  return (
    <View style={st.row}>
      {/* Two lines are what the bar has room for; a tap says the whole of it, at any type size. */}
      <Text accessibilityRole="header" style={st.words} numberOfLines={2} maxFontSizeMultiplier={1.2} onPress={() => say(words)}>{words}</Text>
      {!automatic && <Link title="Try again" onPress={() => onConnect(mac)} />}
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", flexShrink: 1, alignItems: "center", gap: space(2), minHeight: touch },
  words: { flexShrink: 1, fontSize: 15, color: color.mutedForeground },
  quit: { flexDirection: "row", alignItems: "center", paddingLeft: space(3) },
  quitWords: { flex: 1, flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: space(3), rowGap: space(2), paddingVertical: space(2) },
  quitText: { flexGrow: 1, flexShrink: 1, fontSize: 14, color: color.foreground },
  close: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
  workersRow: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(3), paddingVertical: space(1.5), minHeight: 38 },
  workersWords: { flex: 1, fontSize: 14, color: color.foreground },
});
