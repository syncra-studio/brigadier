// The chat's repository's workflow runs, as the desktop's Actions tab (landing/actions.tsx) [D264]: its last read at
// once, then a fresh one when that is old; a search in GitHub's words and the tab's filters. A run opens in the same
// sheet. Phone-only: a workflow is picked among the filters, and only the view shown is read, not every workflow's.
import { useEffect, useState, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import { began, choices, duration, type Found, FRESH_MS, going, lasted, named, plural, type Run, STATUSES, RUN_WORDS, withWord, wordOf, type Workflow } from "../../../app/shared/actions";
import type { Frame } from "../../../app/shared/client";
import { ago } from "../../../app/shared/prs";
import { TAB_NAMES } from "../../../app/shared/tabs";
import { pick } from "../ask";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Input } from "../kit";
import { Skeleton, Spinning } from "../Loader";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { color, fontWeight, space } from "../theme";
import { ErrorState } from "../thread/rows/parts";
import { useSecond } from "../thread/rows/work";
import { ActionRun, StateIcon } from "./ActionRun";
import { Card, group, ListRow } from "./group";
import { Sheet } from "./Sheet";

/** Words iOS curled its quotes in, as Rust reads them. */
const plain = (text: string) => text.replace(/[“”]/g, '"').trim();

export function Actions({ id, onClose }: { id: string; onClose: () => void }) {
  const { run } = forMac();
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const [open, setOpen] = useState<Run | null>(null);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [reads, setReads] = useState<Partial<Record<string, Found>>>({});
  const [reading, setReading] = useState<string[]>([]);
  const [failed, setFailed] = useState<string | null>(null);
  const found = reads[query];
  const runs = found?.runs ?? [];
  const now = useSecond(!open && runs.some((each) => going(each.state)));

  const land = (reply: Frame): Found | null => {
    if (reply.workflows?.list) setWorkflows(reply.workflows.list);
    const got: Found | null = reply.found?.[0] ?? null;
    if (got) setReads((was) => ({ ...was, [got.query]: got }));
    return got;
  };
  // A failed one keeps the last read, and says why.
  const read = (q: string) => {
    setReading((was) => [...was, q]);
    void run(["host", id, "runs", q]).then((reply) => {
      setReading((was) => was.filter((each) => each !== q));
      setFailed(reply.ok ? null : refusal(reply));
      if (reply.ok) land(reply);
    });
  };
  // The view's last read at once, then a fresh one if that is old.
  useEffect(() => {
    if (!ready) return;
    let live = true;
    void run(["host", id, "runs", query, "--kept"]).then((reply) => {
      if (!live) return;
      const last = reply.ok ? land(reply) : null;
      if (Date.now() - (last?.okAt ?? 0) > FRESH_MS) read(query);
    });
    return () => void (live = false);
  }, [id, query, ready]);

  const search = (q: string) => (setFailed(null), setText(q), setQuery(q));
  // Picking the one in use takes it away, as on the desktop.
  const filter = async (label: string, value: string | undefined, options: { value: string; label: string }[]) => {
    const at = await pick({ title: label, options: options.map((each) => each.label), selected: options.findIndex((each) => each.value === value) });
    if (at !== null) search(withWord(plain(text), options[at].value));
  };
  if (open) return <ActionRun key={open.id} id={id} first={open} onBack={() => setOpen(null)} onRerun={() => read(query)} onClose={onClose} />;

  const busy = reading.includes(query);
  const error = found?.error ?? failed;
  const flow = workflows.find((each) => named(each.name) === wordOf(query, "workflow"));
  const filters = [
    { label: "Workflow", key: "workflow", options: workflows.map((each) => ({ value: named(each.name), label: each.name })) },
    { label: "Event", key: "event", options: choices(reads, "event") },
    { label: "Status", key: "is", options: STATUSES },
    { label: "Branch", key: "branch", options: choices(reads, "branch") },
    { label: "Actor", key: "actor", options: choices(reads, "actor") },
  ];
  return (
    <Sheet title={TAB_NAMES.actions} onClose={onClose}>
      <Input label="Filter workflow runs" placeholder="Filter workflow runs" value={text} onChange={setText} autoCapitalize="none" autoCorrect={false} returnKeyType="search" clearButtonMode="while-editing" onSubmitEditing={() => search(plain(text))} />
      <View style={st.filters}>
        {filters.map(({ label, key, options }) => {
          const value = wordOf(query, key);
          return <DialogButton key={key} title={options.find((each) => each.value === value)?.label ?? label} variant={value ? "secondary" : "soft"} size="sm" disabled={options.length === 0} onPress={() => void filter(label, value, options)} />;
        })}
      </View>
      <View style={st.top}>
        <View style={st.fill}>
          <Text accessibilityRole="header" style={st.name} numberOfLines={1}>{flow?.name ?? "All workflows"}</Text>
          {found?.total != null ? <Text style={group.detail}>{plural(found.total, "workflow run")}</Text> : null}
        </View>
        {!ready ? <Text style={group.detail}>Reconnecting…</Text> : busy && found ? <Spinning size="small" /> : <DialogButton title="Check again" variant="link-blue" size="sm" disabled={busy} onPress={() => read(query)} />}
      </View>
      {error && ready ? <ErrorState summary={`Couldn't check · ${error.split("\n")[0]}`} details={error.includes("\n") ? error : null} onRetry={() => read(query)} /> : null}
      {runs.length > 0 ? (
        <Card>
          {runs.map((each) => {
            const { how, pr, by } = began(each);
            const took = lasted(each, now);
            const line = `${each.workflow} #${each.number}: ${how}${pr === null ? "" : ` #${pr}`}${by}${each.branch ? ` · ${each.branch}` : ""}`;
            const times = [each.createdAtMs === null ? null : ago(each.createdAtMs, now), took === null ? null : duration(took)].filter((time) => time !== null);
            return <ListRow key={each.id} icon={<StateIcon state={each.state} />} title={each.title} line={line} label={[RUN_WORDS[each.state], each.title, line, ...times].join(", ")} end={<View style={st.times}>{times.map((time, at) => <Text key={at} style={st.time}>{time}</Text>)}</View>} onPress={() => setOpen(each)} />;
          })}
        </Card>
      ) : found ? (
        <Text style={group.empty}>{found.okAt === null ? "Couldn't read the runs" : "No workflow runs match"}</Text>
      ) : !(error && ready) ? (
        <Skeleton rows={4} words="Checking…" />
      ) : null}
    </Sheet>
  );
}

const st = StyleSheet.create({
  filters: { flexDirection: "row", flexWrap: "wrap", gap: space(2) },
  top: { flexDirection: "row", alignItems: "center", gap: space(3) },
  fill: { flex: 1, minWidth: 0, gap: space(0.5) },
  name: { fontSize: 17, fontWeight: fontWeight.semibold, color: color.foreground },
  times: { alignItems: "flex-end", gap: space(0.5) },
  time: { fontSize: 13, color: color.mutedForeground, fontVariant: ["tabular-nums"] },
});
