// The PR page and session sheet share the same host read, as the desktop's PR page (landing/pr-*.tsx) for a phone: the
// state and title, one main action with the rest under ⋯, checks and reviewers as rows, then Summary or Changes.
import * as Clipboard from "expo-clipboard";
import { Skeleton } from "../Loader";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, Text, View } from "react-native";
import { askText, choose, confirm } from "../ask";
import type { PrCheck, PrReviewer, PullRequest } from "../../../app/shared/pull-requests";
import { ago, CHECK_WORDS, MERGE_METHODS, mergeBlocked, REVIEW_DECISIONS, REVIEW_WORDS, STATE_WORDS } from "../../../app/shared/prs";
import { wholeSha } from "../../../app/shared/live-folders";
import { failure } from "../../../app/shared/session/run";
import { ArrowRight, CheckCircle, DotsHorizontal, Minus, PR_LOOK, Spinner } from "../../../app/ui/src/icons";
import { Clock, XCircle } from "../../../app/ui/src/landing/icons";
import { Comment } from "../../../app/ui/src/icons/sidebar";
import { signed } from "../act/act";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { forMac } from "../compose/state";
import { Segmented } from "../kit";
import { Card, group, ListRow } from "../sheets/group";
import { color, colorOf, mono, radius, space } from "../theme";
import { Activity } from "./Activity";
import { PrFiles } from "./Files";
import { calm, Writer } from "./parts";

const I = { width: 17, height: 17 };
const CHECK_ICON: Record<PrCheck["state"], ReactNode> = {
  failed: <XCircle {...I} color={color.destructive} />,
  running: <Spinner {...I} color={colorOf("pr-yellow")} />,
  passed: <CheckCircle {...I} color={color.success} />,
  skipped: <Minus {...I} color={color.faintForeground} />,
};
const REVIEW_ICON: Record<PrReviewer["state"], ReactNode> = {
  approved: <CheckCircle {...I} color={color.success} />,
  changes: <XCircle {...I} color={color.destructive} />,
  commented: <Comment {...I} color={color.faintForeground} />,
  requested: <Clock {...I} color={colorOf("pr-yellow")} />,
};
type Decision = (typeof REVIEW_DECISIONS)[number]["value"];

/** "2m 13s", "31s". */
const lasted = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${String(Math.round(ms / 1000) % 60).padStart(2, "0")}s`);

/** Five rows, then Show more / Show less, as the desktop's aside. */
function Five({ children }: { children: ReactNode[] }) {
  const [all, setAll] = useState(false);
  return <>
    {all ? children : children.slice(0, 5)}
    {children.length > 5 ? <ListRow title={all ? "Show less" : "Show more"} tone={color.mutedForeground} onPress={() => setAll(!all)} /> : null}
  </>;
}

export function PrDetail({ id, target, onUrl, onAsk, onDetached }: { id: string; target: string; onDetached?: () => void; onUrl: (url: string) => void; onAsk: (pr: PullRequest) => void }) {
  const { run } = forMac();
  const [pr, setPr] = useState<PullRequest | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [tab, setTab] = useState<"summary" | "code">("summary");
  const [reviewing, setReviewing] = useState<Decision | null>(null);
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
  // A PR write through Rust, the desktop's argv [D164–D166]: resolves once the host took it, else shows the host's words.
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
    {error ? <><Text style={group.detail}>{calm(error, false)}</Text><DialogButton title="Try again" variant="secondary" onPress={() => void read()} /></> : <Skeleton />}
  </View>;

  const off = busy || !fresh;
  const live = pr.state === "open" || pr.state === "draft";
  const blocked = mergeBlocked(pr);
  const pending = pr.pending?.count ?? 0;
  const mine = pr.reviewers.find((r) => r.login === pr.viewer && r.state !== "requested");
  const behind = pr.state === "open" && (pr.mergeState === "behind" || pr.status === "behind");
  const conflicts = pr.state === "open" && (Boolean(pr.blockers?.conflicts) || pr.mergeState === "dirty");
  const canReview = live && !(pr.authored && !pending);
  const host = pr.host || "The host";

  // Merge pull request: the method's own words confirm it, only while the host still has the head shown [D164, D1077].
  const merge = () => void choose("Merge pull request", MERGE_METHODS.map((m) => m.confirm), { message: `${host} will merge only if the displayed head commit still matches.` })
    .then((at) => at !== null && act("merge", MERGE_METHODS[at]!.value, "--head", pr.head));
  // Submit review: a decision, then its comment below (required but for Approve); your own PR only comments, or discards its pending review.
  const review = () => {
    const options = [...REVIEW_DECISIONS.map((d) => d.label), ...(pending ? ["Discard review"] : [])];
    void choose("Submit review", options, {
      message: pending ? `${pending} pending comment${pending === 1 ? "" : "s"}. Only visible to you until you submit.` : undefined,
      disabledButtonIndices: pr.authored ? [0, 2] : undefined,
      destructiveButtonIndex: pending ? options.length - 1 : undefined,
    }).then((at) => {
      if (at === null) return;
      if (at < REVIEW_DECISIONS.length) return setReviewing(REVIEW_DECISIONS[at]!.value);
      void confirm({ title: "Discard review?", body: "All pending comments in this review will be permanently deleted", confirm: "Discard review", destructive: true }).then((ok) => ok && act("review-discard"));
    });
  };
  const update = () => { const head = wholeSha(pr.head); void act("update-branch", ...(head ? ["--head", head] : [])); };
  const editTitle = () => void askText("Edit title", pr.title).then((t) => { if (t?.trim() && t.trim() !== pr.title) void act("edit", "--title", t.trim()); });
  const requestReviewers = () => void askText("Request reviewers", "", { message: "Request review from…", confirm: "Request" })
    .then((t) => { const who = (t ?? "").split(/[\s,]+/).filter(Boolean); if (who.length) void act("reviewers", "add", ...who); });

  // One main action, as the desktop's toolbar ranks them: Mark ready, Merge, Approve, Update branch, Reopen.
  const primary: { title: string; disabled?: boolean; go: () => void } | null =
    pr.state === "draft" ? { title: "Mark ready", go: () => void act("ready") }
    : pr.state === "open" && !blocked ? { title: "Merge", go: merge }
    : pr.state === "open" && !pr.authored && !mine ? { title: pending ? `Approve · ${pending}` : "Approve", go: review }
    : behind ? { title: "Update branch", go: update }
    : pr.state === "open" ? { title: "Merge", disabled: true, go: merge }
    : pr.state === "closed" && pr.canEdit ? { title: "Reopen", go: () => void act("reopen") }
    : null;
  // The rest under ⋯; a write waits for a fresh read, as `act` does.
  const more: { title: string; go: () => void; write?: boolean; off?: boolean; destructive?: boolean }[] = [
    ...(pr.state === "open" && primary?.go !== merge ? [{ title: "Merge…", go: merge, write: true, off: Boolean(blocked) }] : []),
    ...(live && primary?.go !== review ? [{ title: mine && !pending ? `Review · ${REVIEW_WORDS[mine.state]}` : "Submit review…", go: review, write: true, off: !canReview }] : []),
    ...(pr.state === "open" ? [pr.autoMerge ? { title: "Disable auto-merge", go: () => void act("automerge", "off"), write: true } : { title: "Enable auto-merge", go: () => void act("automerge", "on", "squash"), write: true }] : []),
    ...(behind && primary?.go !== update ? [{ title: "Update branch", go: update, write: true }] : []),
    ...(pr.state === "open" && pr.canEdit ? [{ title: "Convert to draft", go: () => void act("draft"), write: true }] : []),
    ...(live && pr.canEdit ? [{ title: "Edit title", go: editTitle, write: true }] : []),
    ...(pr.state === "open" && (pr.canEdit || pr.authored) ? [{ title: "Request reviewers", go: requestReviewers, write: true }] : []),
    { title: "Ask in chat", go: () => onAsk(pr) },
    { title: pr.host ? `Open on ${pr.host}` : "Open in browser", go: () => onUrl(pr.url) },
    { title: "Copy URL", go: () => void Clipboard.setStringAsync(pr.url).then(() => haptic.success()) },
    ...(live && pr.canEdit ? [{ title: "Close pull request", go: () => void act("close"), write: true, destructive: true }] : []),
    ...(id !== "@" ? [{ title: "Detach from this chat", go: () => void act("detach").then((ok) => ok && onDetached?.()), write: true }] : []),
  ];
  const red = more.findIndex((m) => m.destructive);
  const openMore = () => void choose(undefined, more.map((m) => m.title), {
    disabledButtonIndices: more.flatMap((m, i) => (m.off || (m.write && off) ? [i] : [])),
    destructiveButtonIndex: red < 0 ? undefined : red,
  }).then((at) => at !== null && more[at]!.go());

  const look = PR_LOOK[pr.state] ?? PR_LOOK.open;
  const tint = colorOf(look.tint.replace("text-", ""));
  const repo = pr.repo?.split("/").pop() ?? "";
  const failed = pr.checks.filter((c) => c.state === "failed");
  const running = pr.checks.filter((c) => c.state === "running").length;
  return <View style={{ gap: 16 }}>
    <View style={{ gap: 8 }}>
      <View style={css.top}>
        <View style={css.pill}>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: tint, opacity: 0.1 }]} />
          <look.Icon width={13} height={13} color={tint} />
          <Text style={[css.pillText, { color: tint }]}>{STATE_WORDS[pr.state]}</Text>
        </View>
        <Text style={css.muted} numberOfLines={1}>{repo} #{pr.number}</Text>
      </View>
      <Text accessibilityRole="header" style={css.title}>{pr.title}</Text>
      <Text style={css.muted} numberOfLines={1}><Text style={{ color: color.foreground }}>{pr.openedBy}</Text>  {ago(pr.openedAtMs, Date.now())}</Text>
      <View style={css.branches}>
        <Text style={css.branch} numberOfLines={1} ellipsizeMode="middle">{pr.branch}</Text>
        <ArrowRight width={13} height={13} color={color.faintForeground} />
        <Text style={css.branch} numberOfLines={1} ellipsizeMode="middle">{pr.base}</Text>
      </View>
    </View>

    <View style={css.actions}>
      <View style={{ flex: 1 }}>
        {primary ? <DialogButton title={primary.title} size="lg" busy={busy} disabled={off || primary.disabled} onPress={primary.go} />
          : <DialogButton title={pr.host ? `Open on ${pr.host}` : "Open in browser"} variant="secondary" size="lg" onPress={() => onUrl(pr.url)} />}
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel="More actions" onPress={() => (haptic.light(), openMore())} style={({ pressed }) => [css.more, pressed && { backgroundColor: color.popover }]}>
        <DotsHorizontal width={20} height={20} color={color.foreground} />
      </Pressable>
    </View>
    {pr.state === "open" && blocked ? <Text style={css.note}>{blocked}</Text> : null}
    {error ? <Text style={group.detail}>{calm(error, true)}</Text> : null}
    {reviewing ? <View style={{ gap: 6 }}>
      <Text style={css.note}>{REVIEW_DECISIONS.find((d) => d.value === reviewing)!.label} · review comment {reviewing === "approve" ? "optional" : "required"}</Text>
      <Writer label="Review comment" verb="Submit review" busy={off} optional={reviewing === "approve"} onCancel={() => setReviewing(null)}
        onSend={(text) => act("review", reviewing, "--text", text).then((ok) => (ok && setReviewing(null), ok))} />
    </View> : null}

    <Segmented
      label="Pull request content"
      value={tab}
      options={[
        { value: "summary", label: "Summary" },
        { value: "code", label: pr.additions != null ? `Changes +${pr.additions} −${pr.deletions ?? 0}` : "Changes" },
      ]}
      onChange={setTab}
    />
    {tab === "code" ? (
      <PrFiles id={id} target={target} head={pr.head} onChanged={() => void read()} />
    ) : (
      <>
        <Text style={group.heading}>{pr.checks.length ? `Checks · ${failed.length ? `${failed.length} failing` : running ? `${running} running` : "Passed"}` : "No checks reported"}</Text>
        {pr.checks.length ? <Card><Five>{[...failed, ...pr.checks.filter((c) => c.state !== "failed")].map((c) =>
          <ListRow key={c.id} icon={CHECK_ICON[c.state]} title={c.name} label={`${CHECK_WORDS[c.state]}: ${c.name}`} end={c.durationMs != null ? <Text style={css.muted}>{lasted(c.durationMs)}</Text> : undefined} onPress={c.url ? () => onUrl(c.url!) : undefined} />)}
        </Five></Card> : null}
        <Text style={group.heading}>{pr.reviewers.length ? "Reviewers" : "No reviewers"}</Text>
        {pr.reviewers.length ? <Card><Five>{pr.reviewers.map((r) => {
          const can = [
            ...(r.login === pr.viewer && r.state === "requested" ? [{ title: "Remove me", verb: "remove" }] : []),
            ...(r.state !== "requested" && pr.state === "open" && pr.authored ? [{ title: "Re-request review", verb: "rerequest" }] : []),
          ];
          return <ListRow key={r.login} icon={REVIEW_ICON[r.state]} title={r.login} line={REVIEW_WORDS[r.state]} disabled={can.length > 0 && off}
            onPress={can.length ? () => void choose(r.login, can.map((c) => c.title)).then((at) => at !== null && act("reviewers", can[at]!.verb, r.login)) : undefined} />;
        })}</Five></Card> : null}
        {conflicts ? <Card><ListRow icon={<XCircle {...I} color={color.destructive} />} title="Merge conflicts" line={`This branch has conflicts with ${pr.base}. Resolve them before merging.`} /></Card> : null}
        <Activity pr={pr} keep={target} busy={off} act={act} />
      </>
    )}
  </View>;
}

const css = StyleSheet.create({
  top: { flexDirection: "row", alignItems: "center", gap: space(2) },
  pill: { flexDirection: "row", alignItems: "center", gap: space(1), height: 26, paddingHorizontal: space(2.5), borderRadius: radius.capsule, overflow: "hidden" },
  pillText: { fontSize: 13, fontWeight: "600" },
  title: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: color.foreground },
  muted: { fontSize: 15, color: color.mutedForeground, flexShrink: 1 },
  note: { fontSize: 13, color: color.mutedForeground },
  branches: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  branch: { fontFamily: mono, fontSize: 13, color: color.mutedForeground, flexShrink: 1 },
  actions: { flexDirection: "row", alignItems: "center", gap: space(2) },
  more: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center", backgroundColor: color.muted },
});
