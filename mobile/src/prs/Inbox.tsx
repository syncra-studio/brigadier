// The drawer's cross-project PR inbox uses the desktop's searches, scopes and cursors, one computer at a time.
import { Skeleton, Spinning } from "../Loader";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ScrollView, Text, View } from "react-native";
import { useHeaderHeight } from "@react-navigation/elements";
import type { PullRequest } from "../../../app/shared/pull-requests";
import type { PrRow } from "../../../app/shared/pull-requests";
import { pastedRef } from "../../../app/shared/prs";
import { failure } from "../../../app/shared/session/run";
import { forMac } from "../compose/state";
import { focus, macNow } from "../link";
import { computers } from "../mac/mac";
import { Select, Segmented } from "../kit";
import { Card, group } from "../sheets/group";
import { Line, st } from "../sheets/Sheet";
import { ErrorLine } from "../thread/rows/parts";
import { AskPr } from "./Ask";
import { PrDetail } from "./Detail";
import { Browser } from "../browser/Browser";
import { Action, Field } from "./parts";
import { Reload } from "../../../app/ui/src/icons/review";
import { pins } from "./pins";

type Scopes = { accounts: string[]; projects: { id: string; name: string; repos: string[] }[] };
type Found = { prs: PrRow[]; next?: string | null; error?: string | null };
const SECTIONS = [
  { value: "authored", label: "Authored by me", query: "author:@me" },
  { value: "review", label: "Needs my review", query: "user-review-requested:@me" },
  { value: "team", label: "Needs my team's review", query: "review-requested:@me -user-review-requested:@me" },
  { value: "merged", label: "Recently merged", query: "is:merged involves:@me" },
];

export function PrInbox({ onChat }: { onChat: (id: string, title: string) => void }) {
  const pcs = useSyncExternalStore(computers.subscribe, computers.get);
  const [pc, setPc] = useState(macNow);
  const under = useHeaderHeight();
  return <ScrollView contentContainerStyle={{ padding: 20, paddingTop: under + 20, paddingBottom: 40, gap: 16 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
    {Object.keys(pcs).length > 1 ? <Select label="Computer" value={pc} options={Object.entries(pcs).map(([value, p]) => ({ value, label: p.name }))} onChange={(key) => { focus(key); setPc(key); }} /> : null}
    <InboxBody key={pc} pc={pc} onChat={onChat} />
  </ScrollView>;
}

function InboxBody({ pc, onChat }: { pc: string; onChat: (id: string, title: string) => void }) {
  const { run } = forMac(pc);
  const [scopes, setScopes] = useState<Scopes | null>(null);
  const [picked, setState] = useState("open");
  const [show, setShow] = useState("all");
  // Merged PRs live under Closed, so Recently merged reads as Closed; Open leaves it.
  const state = show === "merged" ? "closed" : picked;
  const pickState = (next: string) => (setState(next), next === "open" && show === "merged" && setShow("all"));
  const [project, setProject] = useState("");
  const [account, setAccount] = useState("");
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Record<string, Found>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [target, setTarget] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [asking, setAsking] = useState<PullRequest | null>(null);
  const savedPins = useSyncExternalStore(pins.subscribe, pins.get)[pc] ?? [];
  const serial = useRef(0);
  useEffect(() => { let live = true; void run(["host", "@", "scopes"]).then((r) => live && (r.ok ? setScopes({ accounts: r.accounts, projects: r.projects }) : setError(failure(r)))); return () => void (live = false); }, [pc, tick]);
  const scope = scopes?.projects.find((p) => p.id === project);
  const repos = scope?.repos.map((r) => `repo:${r}`).join(" ") ?? "";
  const sections = words.trim() && (show === "all" || show === "pinned") ? [{ value: "found", label: "Found", query: "involves:@me" }] : SECTIONS.filter((s) => (s.value !== "merged" || state === "closed") && (show === "all" || show === s.value));
  const queries = sections.map((s) => [s.value === "merged" ? "" : state === "closed" ? "is:closed is:unmerged" : "is:open", s.query, repos, words.trim()].filter(Boolean).join(" "));
  const key = JSON.stringify([queries, account, scope?.repos]);
  useEffect(() => setFound({}), [key]);
  useEffect(() => {
    const at = ++serial.current;
    setError(null);
    setBusy(false);
    if (!scopes || show === "pinned" && !words.trim() || scope && !scope.repos.length) return;
    let live = true;
    const timer = setTimeout(() => {
      setBusy(true);
      void run(["host", "@", "search", ...queries, ...(account ? ["--as", account] : [])]).then((r) => {
        if (!live || at !== serial.current) return;
        setBusy(false);
        if (!r.ok) return setError(failure(r));
        setFound(Object.fromEntries(sections.map((s, i) => [s.value, r.found?.[i] ?? { prs: [] }])));
      });
    }, words.trim() ? 350 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [key, tick, Boolean(scopes)]);
  const more = async (section: string, query: string) => {
    const after = found[section]?.next;
    if (!after) return;
    setBusy(true);
    const at = serial.current;
    const r = await run(["host", "@", "search", query, "--after", after, ...(account ? ["--as", account] : [])]);
    if (at !== serial.current) return;
    setBusy(false);
    if (!r.ok) return setError(failure(r));
    const next: Found | undefined = r.found?.[0];
    if (!next || next.error) return setError(next?.error ?? "Nothing more came back.");
    setFound((old) => ({ ...old, [section]: { ...next, prs: [...(old[section]?.prs ?? []), ...(next.prs ?? [])] } }));
  };
  const waiting = busy || (!scopes && !error);
  const seen = new Set<string>();
  const row = (pr: PrRow) => {
    if (seen.has(pr.ref)) return null;
    seen.add(pr.ref);
    return <Line key={pr.ref} onPressIn={() => void run(["host", "@", "view", pr.ref])} onPress={() => setTarget(pr.ref)} end={<Text style={st.muted}>{pr.draft ? "Draft" : pr.state}</Text>}><Text style={st.lineText}>{pr.title}</Text><Text style={st.note}>{pr.ref} · {pr.author ?? ""}{pr.checks ? ` · Checks ${pr.checks}` : ""}</Text></Line>;
  };
  if (url) return <Browser id="@" url={url} onClose={() => setUrl(null)} />;
  if (asking) return <AskPr pr={asking} onOpen={onChat} onCancel={() => setAsking(null)} />;
  if (target) return <>
    <Action title="All pull requests" onPress={() => setTarget(null)} />
    <PrDetail key={target} id="@" target={target} onUrl={setUrl} onAsk={setAsking} />
  </>;
  return <>
    <Segmented label="Pull request state" value={state} options={[{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} onChange={pickState} />
    <Field label="Search or paste a pull request link" value={words} onChange={setWords} />
    {pastedRef(words) ? <Action title="Open pull request" onPress={() => setTarget(pastedRef(words))} /> : null}
    <Select label="Show pull requests" value={show} options={[{ value: "all", label: "Everything" }, { value: "pinned", label: "Pinned" }, ...SECTIONS]} onChange={setShow} />
    <View style={{ flexDirection: "row", gap: 12 }}>
      <Select label="Project" value={project} options={[{ value: "", label: "All projects" }, ...(scopes?.projects ?? []).map((p) => ({ value: p.id, label: p.name }))]} onChange={setProject} />
      <Select label="Account" value={account} options={[{ value: "", label: "All accounts" }, ...(scopes?.accounts ?? []).map((a) => ({ value: a, label: a }))]} onChange={setAccount} />
    </View>
    <Action title={busy ? "Checking…" : "Check again"} Icon={Reload} disabled={busy} onPress={() => setTick((n) => n + 1)} />
    <ErrorLine error={error} xs />
    {waiting && (Object.keys(found).length ? <Spinning words="Checking…" /> : <Skeleton words="Reading pull requests…" />)}
    {!words.trim() && (show === "all" || show === "pinned") ? <>
      <Text style={group.heading}>Pinned</Text>
      <Card>{savedPins.filter((p) => (p.state !== "open") === (state === "closed") && (!scope || scope.repos.includes(p.ref.split("#")[0].split("/").slice(1).join("/")))).map(row)}</Card>
      {!savedPins.length ? <Text style={st.muted}>No pinned pull requests.</Text> : null}
    </> : null}
    {sections.map((s, i) => <View key={s.value} style={{ gap: 12 }}>
      <Text style={st.heading}>{s.label}</Text>
      <ErrorLine error={found[s.value]?.error ?? null} xs />
      <Card>{found[s.value]?.prs?.map(row)}</Card>
      {!busy && found[s.value]?.prs?.length === 0 ? <Text style={st.muted}>No pull requests.</Text> : null}
      {found[s.value]?.next ? <Action title="Load more" disabled={busy} onPress={() => void more(s.value, queries[i])} /> : null}
    </View>)}
  </>;
}
