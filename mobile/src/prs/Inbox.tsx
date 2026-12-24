// The drawer's PR page on the phone: what needs you and where yours stand, one computer at a time; the rest is the
// desktop's [D16]. One read per pull to refresh, the desktop's searches, one calm line when GitHub can't be read.
import { Skeleton } from "../Loader";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Linking, RefreshControl, ScrollView, Text } from "react-native";
import { useHeaderHeight } from "@react-navigation/elements";
import { freshRows, prRowOf, pullCue, type PullTone } from "../../../app/shared/live-folders";
import type { PrRow, PullRequest } from "../../../app/shared/pull-requests";
import { pastedRef } from "../../../app/shared/prs";
import { failure } from "../../../app/shared/session/run";
import { Check, PR_LOOK } from "../../../app/ui/src/icons";
import { forMac } from "../compose/state";
import { focus, macNow } from "../link";
import { sawPr } from "../lists/LiveFolders";
import { computers, lists } from "../mac/mac";
import { Segmented, Select } from "../kit";
import { haptic } from "../haptics";
import { Card, group, ListRow } from "../sheets/group";
import { color, colorOf } from "../theme";
import { AskPr } from "./Ask";
import { PrDetail } from "./Detail";
import { prTarget } from "./open";
import { Back, calm, Field } from "./parts";

type Found = { prs: PrRow[]; okAt?: number | null; error?: string | null };
// Asked of you yourself, as the desktop's "Needs my review"; merged PRs sit under Closed, as the desktop's (PR 909).
const SECTIONS = {
  open: [{ value: "review", label: "Needs your review", query: "is:open user-review-requested:@me" }, { value: "authored", label: "Yours", query: "is:open author:@me" }],
  closed: [{ value: "merged", label: "Recently merged", query: "is:merged involves:@me" }, { value: "closed", label: "Closed", query: "is:closed is:unmerged involves:@me" }],
};

export function PrInbox({ onChat }: { onChat: (id: string, title: string) => void }) {
  const pcs = useSyncExternalStore(computers.subscribe, computers.get);
  const [pc, setPc] = useState(macNow);
  const picker = Object.keys(pcs).length > 1 ? <Select label="Computer" value={pc} options={Object.entries(pcs).map(([value, p]) => ({ value, label: p.name }))} onChange={(key) => { focus(key); setPc(key); }} /> : null;
  return <InboxBody key={pc} pc={pc} picker={picker} onChat={onChat} />;
}

const TONES: Record<PullTone, string> = { bad: color.destructive, warn: color.warning, good: color.success, quiet: color.faintForeground };

function InboxBody({ pc, picker, onChat }: { pc: string; picker: React.ReactNode; onChat: (id: string, title: string) => void }) {
  const { run } = forMac(pc);
  const under = useHeaderHeight();
  const [state, setState] = useState<"open" | "closed">("open");
  const [words, setWords] = useState("");
  const [found, setFound] = useState<Record<string, Found> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const [target, setTarget] = useState(prTarget.get);
  // Taken once: the page opened again starts on its list.
  useEffect(() => prTarget.set(null), []);
  const [asking, setAsking] = useState<PullRequest | null>(null);
  // Each PR page's last read, and the chats' own reads: a row says the newest word, as the desktop's lists (useFresh).
  const [pages, setPages] = useState<Record<string, { row: PrRow; at: number }>>({});
  const chats = useSyncExternalStore(lists.subscribe, () => lists.get().rows);
  const wrote = useRef(false);
  const saw = (pr: PullRequest) => {
    sawPr(pc, pr);
    const row = prRowOf(pr);
    const at = pr.checkedAtMs ?? 0;
    if (row) setPages((was) => ((was[row.ref.toLowerCase()]?.at ?? -1) < at ? { ...was, [row.ref.toLowerCase()]: { row, at } } : was));
  };
  // Back from a PR written to, its lists read again.
  const back = () => (setTarget(null), wrote.current && ((wrote.current = false), setTick((n) => n + 1)));
  const serial = useRef(0);
  const sought = words.trim();
  const sections = sought ? [{ value: "found", label: "Found", query: `is:${state} involves:@me ${sought}` }] : SECTIONS[state];
  const key = JSON.stringify(sections.map((s) => s.query));
  // Another state or search starts blank, not on the last one's rows.
  useEffect(() => (setFound(null), setError(null)), [key]);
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
  const row = (pr: ReturnType<typeof freshRows>[number]) => {
    if (seen.has(pr.ref)) return null;
    seen.add(pr.ref);
    const look = PR_LOOK[pr.state === "open" && pr.draft ? "draft" : pr.state] ?? PR_LOOK.open;
    const end = pullCue(pr);
    const repo = pr.ref.split("#")[0].split("/").pop();
    return <ListRow key={pr.ref} label={pr.title} icon={<look.Icon width={17} height={17} color={colorOf(look.tint.replace("text-", ""))} />} title={pr.title}
      line={[`${repo} #${pr.number}`, pr.author].filter(Boolean).join(" · ")}
      end={end?.passed ? <Check width={15} height={15} color={TONES.good} /> : end ? <Text style={{ fontSize: 15, color: TONES[end.tone] }}>{end.label}</Text> : null}
      onPress={() => setTarget(pr.ref)} />;
  };
  const live = chats.filter((each) => each.prs?.prs.length && !each.archived);
  const read = Object.values(pages);
  const shown = sections.map((s) => ({ ...s, prs: freshRows(found?.[s.value]?.prs ?? [], found?.[s.value]?.okAt ?? null, live, read) })).filter((s) => s.prs.length);
  const pasted = pastedRef(words);
  return <ScrollView contentContainerStyle={{ padding: 20, paddingTop: under + 20, paddingBottom: 40, gap: 16 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
    refreshControl={target || asking ? undefined : <RefreshControl refreshing={busy && found !== null} onRefresh={() => (haptic.soft(), setTick((n) => n + 1))} tintColor={color.mutedForeground} />}>
    {asking ? <AskPr pr={asking} onOpen={onChat} onCancel={() => setAsking(null)} /> : target ? <>
      <Back title="Pull requests" onPress={back} />
      <PrDetail key={target} id="@" target={target} onUrl={(url) => void Linking.openURL(url)} onAsk={setAsking} onRead={saw} onWritten={() => (wrote.current = true)} />
    </> : <>
      {picker}
      <Segmented label="Pull request state" value={state} options={[{ value: "open", label: "Open" }, { value: "closed", label: "Closed" }]} onChange={setState} />
      <Field label="Search or paste a link" value={words} onChange={setWords} />
      {error ? <Text style={group.detail}>{calm(error, shown.length > 0)}</Text> : null}
      {pasted ? <Card><ListRow title="Open this pull request" line={pasted} onPress={() => setTarget(pasted)} /></Card> : null}
      {!found && !error ? <Skeleton words="Reading pull requests…" /> : null}
      {shown.map((s) => <Section key={s.value} label={s.label}>{s.prs.map(row)}</Section>)}
      {found && !shown.length && !error && !busy ? <Text style={group.empty}>{sought ? "No pull requests found." : state === "open" ? "Nothing needs you right now." : "No closed pull requests."}</Text> : null}
    </>}
  </ScrollView>;
}

const Section = ({ label, children }: { label: string; children: React.ReactNode }) => <>
  <Text style={group.heading}>{label}</Text>
  <Card>{children}</Card>
</>;
