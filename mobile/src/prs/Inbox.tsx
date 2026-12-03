// The drawer's PR page on the phone: what needs you and where yours stand, one computer at a time; the rest is the
// desktop's [D16]. One read per pull to refresh, the desktop's searches, one calm line when GitHub can't be read.
import { Skeleton } from "../Loader";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Linking, RefreshControl, ScrollView, Text } from "react-native";
import { useHeaderHeight } from "@react-navigation/elements";
import type { PullRequest } from "../../../app/shared/pull-requests";
import type { PrRow } from "../../../app/shared/pull-requests";
import { pastedRef } from "../../../app/shared/prs";
import { failure } from "../../../app/shared/session/run";
import { PR_LOOK } from "../../../app/ui/src/icons";
import { forMac } from "../compose/state";
import { focus, macNow } from "../link";
import { computers } from "../mac/mac";
import { Select } from "../kit";
import { Card, group, ListRow } from "../sheets/group";
import { color, colorOf } from "../theme";
import { AskPr } from "./Ask";
import { PrDetail } from "./Detail";
import { Back, calm, Field } from "./parts";

type Found = { prs: PrRow[]; error?: string | null };
// GitHub's review-requested covers you and your teams; merged ones are only the last few.
const SECTIONS = [
  { value: "review", label: "Needs your review", query: "is:open review-requested:@me", max: 30 },
  { value: "authored", label: "Yours", query: "is:open author:@me", max: 30 },
  { value: "merged", label: "Recently merged", query: "is:merged involves:@me", max: 5 },
];

export function PrInbox({ onChat }: { onChat: (id: string, title: string) => void }) {
  const pcs = useSyncExternalStore(computers.subscribe, computers.get);
  const [pc, setPc] = useState(macNow);
  const picker = Object.keys(pcs).length > 1 ? <Select label="Computer" value={pc} options={Object.entries(pcs).map(([value, p]) => ({ value, label: p.name }))} onChange={(key) => { focus(key); setPc(key); }} /> : null;
  return <InboxBody key={pc} pc={pc} picker={picker} onChat={onChat} />;
}

/** A row's one word: what stops it, or nothing when nothing does. */
function word(pr: PrRow): { words: string; tint: string } | null {
  if (pr.state !== "open") return null;
  if (pr.draft) return { words: "Draft", tint: color.mutedForeground };
  if (pr.checks === "failure" || pr.checks === "error") return { words: "Failing", tint: color.destructive };
  if (pr.checks === "pending" || pr.checks === "expected") return { words: "Running", tint: color.mutedForeground };
  return null;
}

function InboxBody({ pc, picker, onChat }: { pc: string; picker: React.ReactNode; onChat: (id: string, title: string) => void }) {
  const { run } = forMac(pc);
  const under = useHeaderHeight();
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Record<string, Found> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [target, setTarget] = useState<string | null>(null);
  const [asking, setAsking] = useState<PullRequest | null>(null);
  const serial = useRef(0);
  const sought = words.trim();
  const sections = sought ? [{ value: "found", label: "Found", query: `involves:@me ${sought}`, max: 30 }] : SECTIONS;
  const key = JSON.stringify(sections.map((s) => s.query));
  useEffect(() => {
    const at = ++serial.current;
    let live = true;
    const timer = setTimeout(() => {
      setBusy(true);
      void run(["host", "@", "search", ...sections.map((s) => s.query)]).then((r) => {
        if (!live || at !== serial.current) return;
        setBusy(false);
        if (!r.ok) return setError(failure(r));
        const next: Record<string, Found> = Object.fromEntries(sections.map((s, i) => [s.value, r.found?.[i] ?? { prs: [] }]));
        setFound(next);
        // Every section is one read: its one why is the page's.
        setError(Object.values(next).find((f) => f.error)?.error ?? null);
      });
    }, sought ? 350 : 0);
    return () => { live = false; clearTimeout(timer); };
  }, [key, tick]);
  const seen = new Set<string>();
  const row = (pr: PrRow) => {
    if (seen.has(pr.ref)) return null;
    seen.add(pr.ref);
    const look = PR_LOOK[pr.state === "open" && pr.draft ? "draft" : pr.state] ?? PR_LOOK.open;
    const end = word(pr);
    const repo = pr.ref.split("#")[0].split("/").pop();
    return <ListRow key={pr.ref} label={pr.title} icon={<look.Icon width={17} height={17} color={colorOf(look.tint.replace("text-", ""))} />} title={pr.title}
      line={[`${repo} #${pr.number}`, pr.author].filter(Boolean).join(" · ")}
      end={end ? <Text style={{ fontSize: 15, color: end.tint }}>{end.words}</Text> : null}
      onPress={() => setTarget(pr.ref)} />;
  };
  const shown = sections.map((s) => ({ ...s, prs: (found?.[s.value]?.prs ?? []).slice(0, s.max) })).filter((s) => s.prs.length);
  const pasted = pastedRef(words);
  return <ScrollView contentContainerStyle={{ padding: 20, paddingTop: under + 20, paddingBottom: 40, gap: 16 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    refreshControl={target || asking ? undefined : <RefreshControl refreshing={busy && found !== null} onRefresh={() => setTick((n) => n + 1)} tintColor={color.mutedForeground} />}>
    {asking ? <AskPr pr={asking} onOpen={onChat} onCancel={() => setAsking(null)} /> : target ? <>
      <Back title="Pull requests" onPress={() => setTarget(null)} />
      <PrDetail key={target} id="@" target={target} onUrl={(url) => void Linking.openURL(url)} onAsk={setAsking} />
    </> : <>
      {picker}
      <Field label="Search or paste a link" value={words} onChange={setWords} />
      {error ? <Text style={group.detail}>{calm(error, shown.length > 0)}</Text> : null}
      {pasted ? <Card><ListRow title="Open this pull request" line={pasted} onPress={() => setTarget(pasted)} /></Card> : null}
      {!found && !error ? <Skeleton words="Reading pull requests…" /> : null}
      {shown.map((s) => <Section key={s.value} label={s.label}>{s.prs.map(row)}</Section>)}
      {found && !shown.length && !error && !busy ? <Text style={group.empty}>{sought ? "No pull requests found." : "Nothing needs you right now."}</Text> : null}
    </>}
  </ScrollView>;
}

const Section = ({ label, children }: { label: string; children: React.ReactNode }) => <>
  <Text style={group.heading}>{label}</Text>
  <Card>{children}</Card>
</>;
