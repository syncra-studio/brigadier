// What a session runs in the background, as the desktop's card section and its history (panel/background.tsx,
// background-history.tsx) [D105, D200]: what its turns left running, each with its ports, how long it has run and Stop;
// its `!` commands still running, with their output; then everything that ran, on the history's timeline.
import { DialogButton } from "../Button";
import { Skeleton } from "../Loader";
import { Timeline } from "../kit";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { BACKGROUND_WORDS, isActiveBackground, isQuietService, type Job, jobName, jobPorts, startedAt, stopArgs } from "../../../app/shared/rows";
import { familyOf, onHand } from "../../../app/shared/workers";
import { failure } from "../../../app/shared/session/run";
import { Eye, StopCircle, Terminal } from "../../../app/ui/src/icons";
import { duration, hhmm, ranWords, RUN_OUTCOME } from "../../../app/shared/words";
import { forMac } from "../compose/state";
import { lists, thread } from "../mac/mac";
import { color, mono, radius, space, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";
import { ShellOutput } from "./Shell";
import { Card, chevron, group, icon } from "./group";
import { Line, Sheet, st } from "./Sheet";

/** A job of the session or of one of its workers (`owner`, null for the session's own). */
type Proc = Job & { session: string; owner: string | null };

/** One run as `jobs <id> history` gives it; `owner`: the worker that left it. */
type Run = { owner?: string; label: string; startedAt: number; endedAt: number | null; status: keyof typeof RUN_OUTCOME };

const key = (job: Proc) => `${job.session}.${job.pid}.${job.start_us}.${job.task ?? ""}`;

export function Background({ id, onClose }: { id: string; onClose: () => void }) {
  const { run } = forMac();
  const rows = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  const { jobs, watches, now, ran } = useMemo(() => {
    const row = rows.find((each) => each.id === id);
    const family = [...(row ? [row] : []), ...familyOf(rows, id)];
    const live = family.filter((each) => each.id === id || !each.worker || onHand(each.worker));
    const jobs = live.flatMap((each): Proc[] =>
      (each.background ?? []).map((job) => ({ ...job, session: each.id, owner: each.id === id ? null : each.title })));
    const watches = live.flatMap((each) => (each.watches ?? []).map((watch) => ({ ...watch, session: each.id })));
    // A finished worker's jobs still update history as they end.
    const now = family.flatMap((each) => (each.background ?? []).map((job) => `${each.id}.${job.pid}.${job.start_us}`)).join(" ");
    return { jobs, watches, now, ran: family.filter((each) => each.background_ran).length };
  }, [rows, id]);
  // Narrow selector so streaming assistant text deltas never re-render the Background sheet.
  const shellsKey = useSyncExternalStore(thread.subscribe, () => {
    const items = thread.get()?.id === id ? thread.get()?.session?.items : undefined;
    if (!items) return "";
    return items.flatMap((item) => (item.kind === "shell" && item.progress === "running" ? [`${item.id}\t${item.cmd}\t${item.command}`] : [])).join("\n");
  });
  const shells = useMemo(
    () => (shellsKey ? shellsKey.split("\n").map((line) => { const [sid, cmd, ...rest] = line.split("\t"); return { id: sid!, cmd: cmd!, command: rest.join("\t") }; }) : []),
    [shellsKey],
  );
  const [history, setHistory] = useState<Run[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  // A command's output opens over this sheet, which stays under it.
  const [output, setOutput] = useState<{ cmd: string; command: string } | null>(null);
  // A stopped one goes at once, as the desktop's; a refused stop brings it back.
  const shown = jobs.filter((job) => !stopping.has(key(job)));
  const activeJobs = shown.filter(isActiveBackground);
  const quietJobs = shown.filter(isQuietService);
  // A `!` command sent to the background is one of its jobs: once, its output a tap away there.
  const own = shells.filter((item) => !jobs.some((job) => job.command === item.cmd));
  // One Rust no longer has is forgotten: started again under the same process, it shows again.
  const there = jobs.map(key).join("\n");
  useEffect(() => {
    const keys = new Set(there.split("\n"));
    setStopping((was) => ([...was].every((each) => keys.has(each)) ? was : new Set([...was].filter((each) => keys.has(each)))));
  }, [there]);
  const tick = useSecond(activeJobs.length + quietJobs.length + watches.length > 0 || (history ?? []).some((each) => each.status === "running"));
  // Read again as its jobs start and end.
  useEffect(() => {
    let live = true;
    void run(["jobs", id, "history"]).then((reply) => {
      if (!live) return;
      if (reply.ok) setHistory(reply.history as Run[]);
      setUnread(reply.ok ? null : `Couldn't load background history: ${failure(reply)}`);
    });
    return () => {
      live = false;
    };
  }, [id, now, ran, tries]);
  const stop = (job: Proc) => {
    setError(null);
    setStopping((was) => new Set(was).add(key(job)));
    void run(stopArgs(job.session, job)).then((reply) => {
      if (reply.ok) return;
      setStopping((was) => new Set([...was].filter((each) => each !== key(job))));
      setError(failure(reply));
    });
  };
  const renderJob = (job: Proc) => {
    const shell = shells.find((item) => item.cmd === job.command);
    return (
      <Line
        key={key(job)}
        onPress={shell && (() => setOutput(shell))}
        label={shell && `${jobName(job)}, output`}
        icon={icon(Terminal)}
        end={
          <View style={styles.end}>
            <Text style={styles.ran}>{duration(tick - startedAt(job))}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={`Stop ${jobName(job)}`} onPress={() => stop(job)} style={styles.stop}>
              <StopCircle width={20} height={20} color={color.mutedForeground} />
            </Pressable>
          </View>
        }
      >
        <Text style={st.lineText} numberOfLines={2}>
          {jobName(job)}
          {job.ports.length > 0 || job.owner ? <Text style={{ color: color.mutedForeground }}> · {[...jobPorts(job), job.owner].filter(Boolean).join(", ")}</Text> : null}
        </Text>
      </Line>
    );
  };
  return (
    <Sheet title={BACKGROUND_WORDS.title} onClose={onClose}>
      {activeJobs.length + quietJobs.length === 0 && watches.length === 0 && own.length === 0 && <Text style={st.muted}>Nothing runs in the background now.</Text>}
      {activeJobs.length + watches.length + own.length > 0 && (
        <Card>
          {activeJobs.map(renderJob)}
          {watches.map((watch) => (
            <Line
              key={`${watch.session}.${watch.task}`}
              icon={icon(Eye)}
              end={watch.started != null ? <Text style={styles.ran}>{duration(tick - watch.started)}</Text> : undefined}
            >
              <Text style={st.lineText} numberOfLines={2}>{watch.label}</Text>
            </Line>
          ))}
          {own.map((item) => (
            <Line key={item.id} icon={icon(Terminal)} onPress={() => setOutput(item)} end={chevron} label={`${item.command ?? "Job"}, output`}>
              <Text style={[st.lineText, { fontFamily: mono }]} numberOfLines={2}>{item.command}</Text>
            </Line>
          ))}
        </Card>
      )}
      {quietJobs.length > 0 && (
        <>
          <Text style={group.heading}>{BACKGROUND_WORDS.services}</Text>
          <Card>{quietJobs.map(renderJob)}</Card>
        </>
      )}
      <ErrorLine error={error} />
      <Text style={group.heading}>{BACKGROUND_WORDS.history}{history ? ` · ${history.length}` : ""}</Text>
      {unread && (
        <View style={styles.unread}>
          <ErrorLine error={unread} />
          <DialogButton title="Try again" variant="soft" size="sm" onPress={() => setTries(tries + 1)} />
        </View>
      )}
      {!history && !unread && <Skeleton words="Loading background history…" />}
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
  unread: { alignItems: "flex-start", gap: space(2) },
  stop: { width: touch, height: touch, marginEnd: -space(2), alignItems: "center", justifyContent: "center", borderRadius: radius.sm },
});
