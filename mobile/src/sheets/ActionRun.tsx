// A workflow run's page, as the desktop's (landing/action-run.tsx) [D264]: its summary, annotations, then its jobs,
// each opening its steps and, once done, its log. A run still going is read again every few seconds.
import { type ComponentType, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Alert, StyleSheet, Text, View } from "react-native";
import { type Annotation, duration, FRESH_MS, going as isGoing, type Job, lasted, LIVE_MS, type LogLine, plural, rerunWords, type Run, RUN_WORDS, type RunRead, type RunState, span } from "../../../app/shared/actions";
import { ago } from "../../../app/shared/prs";
import { CheckCircle, Clock, type IconProps, InfoCircle, Spinner, StopCircle, Warning, XCircle } from "../../../app/ui/src/icons";
import { signed } from "../act/act";
import { confirm } from "../ask";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { haptic } from "../haptics";
import { Skeleton, Spinning } from "../Loader";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { color, colorOf, fontWeight, space } from "../theme";
import { Box, ErrorState, s, Toggle } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";
import { Card, group, ListRow } from "./group";
import { Sheet } from "./Sheet";

const STATES: Record<RunState, [ComponentType<IconProps>, string]> = {
  success: [CheckCircle, color.success],
  failure: [XCircle, color.destructive],
  cancelled: [StopCircle, color.mutedForeground],
  skipped: [StopCircle, color.mutedForeground],
  action_required: [Warning, color.warning],
  neutral: [CheckCircle, color.mutedForeground],
  running: [Spinner, colorOf("pr-yellow")],
  queued: [Clock, colorOf("pr-yellow")],
};
export function StateIcon({ state, size = 17 }: { state: RunState; size?: number }) {
  const [Icon, tint] = STATES[state];
  return <View accessible accessibilityLabel={RUN_WORDS[state]} style={{ height: 20, justifyContent: "center" }}><Icon width={size} height={size} color={tint} /></View>;
}

const LEVELS: Record<NonNullable<Annotation["level"]>, [ComponentType<IconProps>, string]> = {
  failure: [XCircle, color.destructive],
  warning: [Warning, color.warning],
  notice: [InfoCircle, color.mutedForeground],
};

/** `onRerun`: once GitHub took a re-run, for the list it came from. */
export function ActionRun({ id, first, onBack, onRerun, onClose }: { id: string; first: Run; onBack: () => void; onRerun: () => void; onClose: () => void }) {
  const { run: ask } = forMac();
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const [page, setPage] = useState<RunRead>({ run: first, jobs: [], annotations: [], okAt: null, error: null });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const { run } = page;
  const going = isGoing(run.state);
  const now = useSecond(going);
  const reading = useRef(false);
  const read = () => {
    if (reading.current) return;
    reading.current = true;
    setBusy(true);
    void ask(["host", id, "run", String(first.id)]).then((reply) => {
      reading.current = false;
      setBusy(false);
      if (reply.ok) (setPage(reply.run), setLoaded(true));
      setError(reply.ok ? null : refusal(reply));
    });
  };
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void ask(["host", id, "run", String(first.id), "kept"]).then((reply) => {
      if (!live) return;
      if (reply.ok && reply.run) (setPage(reply.run), setLoaded(true));
      if (Date.now() - (reply.run?.okAt ?? 0) > FRESH_MS) read();
    });
    return () => void (live = false);
  }, [id, first.id, ready]);
  useEffect(() => {
    if (!ready || !going) return;
    const every = setInterval(read, LIVE_MS);
    return () => clearInterval(every);
  }, [ready, going]);

  const rerun = async (failed: boolean) => {
    if (!(await confirm(rerunWords(run, failed)))) return;
    setAsked(true);
    const reply = await signed(["host", id, "rerun", String(run.id), failed ? "failed" : "all"]);
    setAsked(false);
    if (!reply.ok) {
      haptic.error();
      return Alert.alert("Couldn't re-run", refusal(reply).split("\n")[0]);
    }
    haptic.success();
    read();
    onRerun();
  };
  const why = error ?? page.error;
  const took = lasted(run, now);
  return (
    <Sheet title={`${run.workflow} #${run.number}`} onBack={onBack} onClose={onClose}>
      <View style={st.row}>
        <StateIcon state={run.state} />
        <Text style={st.title} selectable>{run.title}</Text>
      </View>
      <View style={st.actions}>
        {run.state === "failure" ? <DialogButton title="Re-run failed jobs" variant="soft" size="sm" disabled={!ready || asked} onPress={() => void rerun(true)} /> : null}
        <DialogButton title={asked ? "Re-running…" : "Re-run all jobs"} variant="soft" size="sm" disabled={!ready || going || asked} onPress={() => void rerun(false)} />
        {!ready ? <Text style={group.detail}>Reconnecting…</Text> : busy && loaded ? <Spinning size="small" /> : <DialogButton title="Check again" variant="link-blue" size="sm" disabled={busy} onPress={read} />}
      </View>
      {why && ready ? <ErrorState summary={why.split("\n")[0]} details={why.includes("\n") ? why : null} onRetry={read} /> : null}
      <Card>
        <ListRow title={`Triggered via ${run.event.replaceAll("_", " ")}${run.createdAtMs === null ? "" : ` ${ago(run.createdAtMs, now)}`}`} line={[run.actor, run.sha.slice(0, 7), run.branch].filter(Boolean).join(" · ")} />
        <ListRow title="Status" end={<Text style={group.detail}>{RUN_WORDS[run.state]}</Text>} label={`Status, ${RUN_WORDS[run.state]}`} />
        <ListRow title="Total duration" end={<Text style={group.detail}>{took === null ? "–" : duration(took)}</Text>} label={`Total duration, ${took === null ? "none" : duration(took)}`} />
        {run.attempt > 1 ? <ListRow title="Attempt" end={<Text style={group.detail}>#{run.attempt}</Text>} label={`Attempt ${run.attempt}`} /> : null}
      </Card>
      {page.annotations.length > 0 ? (
        <>
          <Text accessibilityRole="header" style={group.heading}>Annotations</Text>
          <Card>
            {page.annotations.map((each, at) => {
              const [Icon, tint] = LEVELS[each.level ?? "notice"];
              return (
                <View key={at} style={[st.row, st.pad]}>
                  <View style={st.icon}><Icon width={15} height={15} color={tint} /></View>
                  <View style={st.fill}>
                    <Text style={st.name}>{each.job}</Text>
                    <Text style={s.small} selectable>{each.title ? `${each.title}: ${each.message}` : each.message}</Text>
                  </View>
                </View>
              );
            })}
          </Card>
        </>
      ) : null}
      <Text accessibilityRole="header" style={group.heading}>Jobs</Text>
      {page.jobs.length > 0 ? <Card>{page.jobs.map((job) => <JobRow key={job.id} id={id} job={job} now={now} />)}</Card> : loaded ? <Text style={group.empty}>This run has no jobs</Text> : !(why && ready) ? <Skeleton rows={3} words="Loading…" /> : null}
    </Sheet>
  );
}

const Took = ({ of, now }: { of: Parameters<typeof span>[0]; now: number }) => {
  const took = span(of, now);
  return took === null || of.state === "skipped" ? null : <Text style={[s.small, { fontVariant: ["tabular-nums"] }]}>{duration(took)}</Text>;
};

/** A job: its state, name and time; opened, its steps and, once it's done, its log. */
function JobRow({ id, job, now }: { id: string; job: Job; now: number }) {
  const [open, setOpen] = useState(false);
  return (
    <View style={[st.pad, { gap: space(3) }]}>
      <Toggle open={open} label={`${job.name}, ${RUN_WORDS[job.state]}`} onPress={() => setOpen(!open)} trail={<Took of={job} now={now} />}>
        <StateIcon state={job.state} />
        <Text style={[st.name, s.shrink]}>{job.name}</Text>
      </Toggle>
      {open ? (
        <>
          {job.steps.map((step) => (
            <View key={step.number} style={[st.row, st.step]}>
              <StateIcon state={step.state} size={15} />
              <Text style={[s.row, st.fill]}>{step.name}</Text>
              <Took of={step} now={now} />
            </View>
          ))}
          {isGoing(job.state) ? <Text style={s.small}>Its log shows once the job finishes.</Text> : <JobLog id={id} job={job.id} />}
        </>
      ) : null}
    </View>
  );
}

/** A finished job's log, kept by Rust; its `##[group]` lines fold as GitHub's do. */
function JobLog({ id, job }: { id: string; job: number }) {
  const { run } = forMac();
  const [log, setLog] = useState<{ lines: LogLine[]; cut: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    setError(null);
    void run(["host", id, "job-log", String(job)]).then((reply) => {
      if (!live) return;
      if (reply.ok) setLog(reply.log);
      else setError(refusal(reply));
    });
    return () => void (live = false);
  }, [id, job, tries]);
  if (error) return <ErrorState summary={`Couldn't read the log · ${error.split("\n")[0]}`} onRetry={() => setTries((n) => n + 1)} />;
  if (!log) return <Text style={s.small}>Reading the log…</Text>;
  return (
    <Box>
      {log.cut > 0 ? <Text style={s.small}>{plural(log.cut, "earlier line")} not shown</Text> : null}
      <Lines lines={log.lines} />
    </Box>
  );
}

const KINDS: Record<NonNullable<LogLine["kind"]>, string> = {
  error: color.destructive,
  warning: color.warning,
  notice: color.foreground,
  command: color.link,
  debug: color.quietForeground,
};

/** Lines, each run of plain ones between two groups at its newest first. */
function Lines({ lines }: { lines: LogLine[] }) {
  const out: ReactNode[] = [];
  for (let at = 0; at < lines.length; ) {
    const line = lines[at];
    if (line.group) {
      out.push(<Fold key={at} line={line} group={line.group} />);
      at++;
      continue;
    }
    const from = at;
    while (at < lines.length && !lines[at].group) at++;
    out.push(<Plain key={from} lines={lines.slice(from, at)} />);
  }
  return <>{out}</>;
}

function Fold({ line, group: inside }: { line: LogLine; group: LogLine[] }) {
  const [open, setOpen] = useState(false);
  return (
    <View>
      <Toggle open={open} label={line.text} empty={inside.length === 0} onPress={() => setOpen(!open)}><Text style={[s.code, s.shrink]}>{line.text}</Text></Toggle>
      {open ? <View style={{ paddingLeft: space(3) }}><Lines lines={inside} /></View> : null}
    </View>
  );
}

/** Lines shown before "Show all", and in one Text after: iOS draws none of a Text thousands of lines tall. */
const CAP = 12;
const PIECE = 100;
function Plain({ lines }: { lines: LogLine[] }) {
  const [all, setAll] = useState(false);
  const cut = !all && lines.length > CAP;
  const shown = cut ? lines.slice(-CAP) : lines;
  return (
    <View>
      {cut ? <DialogButton title={`Show all ${lines.length.toLocaleString()} lines`} variant="link-blue" size="inline" onPress={() => setAll(true)} /> : null}
      {Array.from({ length: Math.ceil(shown.length / PIECE) }, (_, piece) => (
        <Text key={piece} style={[s.code, { color: color.mutedForeground }]} selectable>
          {shown.slice(piece * PIECE, (piece + 1) * PIECE).map((line, at) => <Text key={at} style={line.kind && { color: KINDS[line.kind] }}>{at ? `\n${line.text}` : line.text}</Text>)}
        </Text>
      ))}
    </View>
  );
}

const st = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-start", gap: space(2.5) },
  title: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: fontWeight.semibold, color: color.foreground },
  actions: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: space(2) },
  pad: { paddingHorizontal: space(4), paddingVertical: space(3) },
  icon: { height: 20, justifyContent: "center" },
  fill: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, lineHeight: 20, color: color.foreground },
  step: { paddingLeft: space(2) },
});
