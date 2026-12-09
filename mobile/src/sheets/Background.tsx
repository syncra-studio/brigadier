// What a session runs in the background, as the desktop's card section and its history (panel/background.tsx,
// background-history.tsx) [D105, D200]: what its turns left running, each with its ports, how long it has run and Stop;
// its `!` commands still running, with their output; then everything that ran, on the history's timeline.
import { Skeleton } from "../Loader";
import { Timeline } from "../kit";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { type Job, jobName, jobPorts, startedAt } from "../../../app/shared/rows";
import { failure } from "../../../app/shared/session/run";
import { StopCircle, Terminal } from "../../../app/ui/src/icons";
import { duration, hhmm, ranWords, RUN_OUTCOME } from "../../../app/shared/words";
import { forMac } from "../compose/state";
import { lists, thread } from "../mac/mac";
import { color, mono, radius, space, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";
import { ShellOutput } from "./Shell";
import { Card, chevron, group, icon } from "./group";
import { Line, Sheet, st } from "./Sheet";

/** One run as `jobs <id> history` gives it; `owner`: the worker that left it. */
type Run = { owner?: string; label: string; startedAt: number; endedAt: number | null; status: keyof typeof RUN_OUTCOME };

export function Background({ id, onClose }: { id: string; onClose: () => void }) {
  const { run } = forMac();
  const jobs = useSyncExternalStore(lists.subscribe, () => lists.get().rows.find((row) => row.id === id)?.background) ?? [];
  const items = useSyncExternalStore(thread.subscribe, () => thread.get()?.session?.items);
  const shells = (items ?? []).flatMap((item) => (item.kind === "shell" && item.progress === "running" ? [item] : []));
  const [history, setHistory] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  // A command's output opens over this sheet, which stays under it.
  const [output, setOutput] = useState<{ cmd: string; command: string } | null>(null);
  const key = (job: Job) => `${job.pid}.${job.start_us}`;
  const now = jobs.map(key).join(" ");
  const tick = useSecond(jobs.length > 0 || (history ?? []).some((each) => each.status === "running"));
  // Read again as its jobs start and end.
  useEffect(() => {
    void run(["jobs", id, "history"]).then((reply) => (reply.ok ? setHistory(reply.history as Run[]) : setError(`Couldn't load background history: ${failure(reply)}`)));
  }, [id, now]);
  const stop = (job: Job) => {
    setStopping((was) => new Set(was).add(key(job)));
    void run(["jobs", id, "stop", String(job.pid), String(job.start_us)]).then((reply) => {
      if (reply.ok) return;
      setStopping((was) => new Set([...was].filter((each) => each !== key(job))));
      setError(failure(reply));
    });
  };
  return (
    <Sheet title="Background processes" onClose={onClose}>
      {jobs.length === 0 && shells.length === 0 && <Text style={st.muted}>Nothing runs in the background now.</Text>}
      {jobs.length + shells.length > 0 && (
        <Card>
          {jobs.map((job) => (
            <Line
              key={key(job)}
              icon={icon(Terminal)}
              end={
                <View style={styles.end}>
                  <Text style={styles.ran}>{duration(tick - startedAt(job))}</Text>
                  <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${jobName(job)}`} disabled={stopping.has(key(job))} onPress={() => stop(job)} style={styles.stop}>
                    <StopCircle width={20} height={20} color={stopping.has(key(job)) ? color.placeholder : color.mutedForeground} />
                  </Pressable>
                </View>
              }
            >
              <Text style={st.lineText} numberOfLines={2}>
                {jobName(job)}
                {job.ports.length > 0 ? <Text style={{ color: color.mutedForeground }}> · {jobPorts(job).join(", ")}</Text> : null}
              </Text>
            </Line>
          ))}
          {shells.map((item) => (
            <Line key={item.id} icon={icon(Terminal)} onPress={() => setOutput(item)} end={chevron} label={`${item.command ?? "Job"}, output`}>
              <Text style={[st.lineText, { fontFamily: mono }]} numberOfLines={2}>{item.command}</Text>
            </Line>
          ))}
        </Card>
      )}
      <ErrorLine error={error} />
      <Text style={group.heading}>Everything that ran this session{history ? ` · ${history.length}` : ""}</Text>
      {!history && !error && <Skeleton words="Loading background history…" />}
      {history?.length === 0 && <Text style={st.muted}>Background commands will appear here once one runs.</Text>}
      {history && history.length > 0 && (
        <Card><View style={styles.timeline}>
          <Timeline events={history.map(each => ({
            title: each.label, time: hhmm(each.startedAt), current: each.status === "running",
            detail: [each.owner, RUN_OUTCOME[each.status], ranWords(each, tick), new Date(each.startedAt).toLocaleDateString()].filter(Boolean).join(" · "),
          }))} />
        </View></Card>
      )}
      {output && <ShellOutput id={id} cmd={output.cmd} command={output.command} onClose={() => setOutput(null)} />}
    </Sheet>
  );
}

// The card rows and timeline inset at iOS sizes.
const styles = StyleSheet.create({
  end: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  ran: { fontSize: 15, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
  timeline: { padding: 16 },
  stop: { width: touch, height: touch, marginEnd: -space(2), alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
});
