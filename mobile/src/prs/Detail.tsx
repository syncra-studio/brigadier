// The PR page and session sheet share the same host read: on the phone, where it stands, the one or two things to do
// about it, and what was said; edits, reviewers, files and the rest are the desktop's [D16].
import { Skeleton } from "../Loader";
import { useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import { confirm } from "../ask";
import type { PrStatus, PullRequest } from "../../../app/shared/pull-requests";
import { failure } from "../../../app/shared/session/run";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { forMac } from "../compose/state";
import { Segmented } from "../kit";
import { Card, group, ListRow } from "../sheets/group";
import { st } from "../sheets/Sheet";
import { color, colorOf } from "../theme";
import { Markdown } from "../thread/Markdown";
import { PrFiles } from "./Files";
import { Action, calm, Writer } from "./parts";

/** Where it stands, in a few words, as Rust ranks it [D1017]. */
function standing(pr: PullRequest): { words: string; tint: string } {
  const failed = pr.blockers?.failedChecks ?? pr.checks.filter((c) => c.state === "failed").length;
  const words: Record<PrStatus, string> = {
    merged: "Merged", closed: "Closed", draft: "Draft", ready: "Ready to merge", review_needed: "Waiting for review",
    checks_failed: failed === 1 ? "1 check failing" : `${failed} checks failing`, checks_running: "Checks running",
    changes_requested: `Changes requested${pr.blockers?.changesBy.length ? ` by ${pr.blockers.changesBy.join(", ")}` : ""}`,
    conflicts: "Has conflicts", behind: "Behind its base",
  };
  const tint = pr.status === "merged" ? colorOf("pr-purple") : pr.status === "ready" ? color.success : ["checks_failed", "conflicts", "changes_requested", "closed"].includes(pr.status) ? color.destructive : color.mutedForeground;
  return { words: words[pr.status] ?? pr.status, tint };
}

export function PrDetail({ id, target, onUrl, onAsk, onDetached }: { id: string; target: string; onDetached?: () => void; onUrl: (url: string) => void; onAsk: (pr: PullRequest) => void }) {
  const { run } = forMac();
  const [pr, setPr] = useState<PullRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [tab, setTab] = useState<"conversation" | "files">("conversation");
  const [active, setActive] = useState(AppState.currentState === "active");
  const reads = useRef(0);
  const inFlightRef = useRef(false);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setActive(state === "active"));
    return () => sub.remove();
  }, []);
  const read = async () => {
    const at = ++reads.current;
    inFlightRef.current = true;
    try {
      const r = await run(["host", id, "view", target]);
      if (at !== reads.current) return;
      setFresh(Boolean(r.ok && r.pr && !r.pr.problem));
      if (!r.ok || !r.pr) return setError(failure(r));
      setPr(r.pr);
      setError(r.pr.problem ?? null);
    } finally {
      if (at === reads.current) inFlightRef.current = false;
    }
  };
  useEffect(() => {
    let live = true;
    setPr(null);
    setError(null);
    setFresh(false);
    void run(["host", id, "view", target, "kept"]).then((r) => live && r.ok && r.pr && setPr((was) => was ?? r.pr));
    void read();
    return () => { live = false; reads.current++; inFlightRef.current = false; };
  }, [id, target]);
  const shouldPoll = active && (pr === null || pr.state === "open" || pr.state === "draft");
  useEffect(() => {
    if (!shouldPoll) return;
    const timer = setInterval(() => {
      if (!inFlightRef.current) void read();
    }, 30_000);
    return () => clearInterval(timer);
  }, [id, target, shouldPoll]);
  const act = async (verb: string, ...rest: string[]) => {
    if (busy || !fresh) return false;
    setBusy(true);
    setError(null);
    const r = await signed(["host", id, verb, target, ...rest]);
    setBusy(false);
    if (!r.ok) { haptic.error(); setError(failure(r)); return false; }
    haptic.success();
    await read();
    return true;
  };
  if (!pr) return <View style={{ gap: 16 }}>
    {error ? <><Text style={group.detail}>{calm(error, false)}</Text><Action title="Try again" onPress={() => void read()} /></> : <Skeleton />}
  </View>;
  const off = busy || !fresh;
  const now = standing(pr);
  const mergeable = pr.state === "open" && pr.status === "ready" && !pr.blockers && !["dirty", "blocked", "unknown"].includes(pr.mergeState ?? "unknown");
  const approvable = pr.state === "open" && !pr.authored && !pr.reviewers.some((r) => r.login === pr.viewer && r.state === "approved");
  const unfinished = pr.checks.filter((c) => c.state === "failed" || c.state === "running");
  const merge = () => void confirm({ title: `Squash and merge #${pr.number}?`, body: `It lands in ${pr.base} as one commit.`, confirm: "Squash and merge" }).then((ok) => ok && act("merge", "squash", "--head", pr.head));
  return <View style={{ gap: 16 }}>
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 22, lineHeight: 28, fontWeight: "700", color: color.foreground }}>{pr.title}</Text>
      <Text style={group.detail}>{[`${pr.repo?.split("/").pop() ?? ""} #${pr.number}`, pr.openedBy].join(" · ")}</Text>
      <Text style={{ fontSize: 17, fontWeight: "600", color: now.tint }}>{now.words}</Text>
    </View>
    {error ? <Text style={group.detail}>{calm(error, true)}</Text> : null}
    {mergeable || approvable ? <View style={{ gap: 8 }}>
      {mergeable ? <DialogButton title="Squash and merge" size="lg" busy={busy} disabled={off} onPress={merge} /> : null}
      {approvable ? <DialogButton title="Approve" size="lg" variant={mergeable ? "secondary" : "default"} busy={busy && !mergeable} disabled={off} onPress={() => void act("review", "approve", "--text", "")} /> : null}
    </View> : null}
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 12 }}>
      <Action title={pr.host ? `Open on ${pr.host}` : "Open in browser"} onPress={() => onUrl(pr.url)} />
      <Action title="Ask in chat" onPress={() => onAsk(pr)} />
      {id !== "@" ? <Action title="Detach from this chat" disabled={off} onPress={() => void act("detach").then((ok) => ok && onDetached?.())} /> : null}
    </View>
    <Segmented
      label="Pull request view"
      value={tab}
      options={[
        { value: "conversation", label: "Conversation" },
        { value: "files", label: "Files" },
      ]}
      onChange={setTab}
    />
    {tab === "files" ? (
      <PrFiles id={id} target={target} head={pr.head} onChanged={() => void read()} />
    ) : (
      <>
        {unfinished.length ? <>
          <Text style={group.heading}>Checks</Text>
          <Card>{unfinished.map((c) => <ListRow key={c.id} title={c.name} line={c.state === "failed" ? "Failed" : "Running"} tone={c.state === "failed" ? color.destructive : undefined} onPress={c.url ? () => onUrl(c.url!) : undefined} />)}</Card>
        </> : null}
        {pr.body?.trim() ? <Markdown text={pr.body} keep={`${target}:body`} /> : <Text style={group.detail}>No description.</Text>}
        {pr.comments.filter((c) => !c.minimized && !c.bot && !c.pending).map((c) => <Card key={c.id}><View style={{ padding: 12, gap: 6 }}>
          <Text style={st.heading}>{c.author}</Text>
          {c.path ? <Text style={st.note}>{c.path}{c.line ? `:${c.line}` : ""}</Text> : null}
          <Markdown text={c.body} keep={`${target}:${c.id}`} />
        </View></Card>)}
        {pr.state === "open" || pr.state === "draft" ? <Writer label="Comment" busy={off} onSend={(text) => act("comment", "--text", text)} /> : null}
      </>
    )}
  </View>;
}
