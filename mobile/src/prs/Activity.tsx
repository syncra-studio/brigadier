// A PR's description and Activity, as the desktop's pr-summary.tsx and pr-thread.tsx draw them: who opened it, its
// commits, comments, reviews with their line threads (Reply, Resolve), the other events in words, then Leave a comment.
import { type ReactNode, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ago, DID, reviewDid } from "../../../app/shared/prs";
import type { PrComment, PrItem, PrThread, PullRequest } from "../../../app/shared/pull-requests";
import { Branch, Check, ChevronRight } from "../../../app/ui/src/icons";
import { Eye } from "../../../app/ui/src/icons/settings";
import { Commit } from "../../../app/ui/src/icons/thread";
import { DialogButton } from "../Button";
import { haptic } from "../haptics";
import { color, mono, radius, space } from "../theme";
import { Markdown } from "../thread/Markdown";
import { type Act, Writer } from "./parts";

const ICON = { width: 15, height: 15, color: color.mutedForeground };

/** A line on the timeline: its icon, who did what, when. */
function EventLine({ icon, who, words, at, now }: { icon: ReactNode; who?: string | null; words: ReactNode; at: number | null; now: number }) {
  return <View style={css.event}>
    <View style={css.slot}>{icon}</View>
    <Text style={css.eventText}>
      {who !== undefined ? <Text style={css.actor}>{who ?? "Someone"} </Text> : null}{words}
      {at !== null ? <Text style={css.when}>  {ago(at, now)}</Text> : null}
    </Text>
  </View>;
}

function Badge({ children }: { children: string }) {
  return <View style={css.badge}><Text style={css.badgeText}>{children}</Text></View>;
}

/** One comment: who, what they did and when, its words. */
function CommentCard({ comment, did = "commented", keep, now }: { comment: PrComment; did?: string; keep: string; now: number }) {
  return <View style={css.comment}>
    <View style={css.commentHead}>
      <Text style={css.actor} numberOfLines={1}>{comment.author || "ghost"}</Text>
      {comment.bot ? <Badge>Bot</Badge> : null}
      <Text style={css.when} numberOfLines={1}>{did} {ago(comment.atMs, now)}</Text>
      {comment.pending ? <Badge>Pending</Badge> : null}
    </View>
    <Markdown text={comment.body} keep={`${keep}:${comment.id}`} />
  </View>;
}

/** A review's line thread: its file and line, folded when resolved or outdated as GitHub folds it; Reply and Resolve. */
function ThreadCard({ thread, comments, keep, now, busy, act }: { thread: PrThread; comments: Map<string, PrComment>; keep: string; now: number; busy: boolean; act: Act }) {
  const said = thread.comments.flatMap((id) => comments.get(id) ?? []);
  const first = said[0];
  const [open, setOpen] = useState(!(thread.resolved || thread.outdated));
  const [replying, setReplying] = useState(false);
  const where = first?.path ? (first.line === null ? first.path : `${first.path}:${first.line}`) : thread.path;
  return <View style={css.thread}>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), setOpen(!open))} style={({ pressed }) => [css.threadHead, pressed && { backgroundColor: color.fill }]}>
      <View style={open && { transform: [{ rotate: "90deg" }] }}><ChevronRight width={12} height={12} color={color.mutedForeground} /></View>
      <Text style={css.path} numberOfLines={1}>{where ?? ""}</Text>
      {thread.outdated ? <Badge>Outdated</Badge> : null}
      {thread.resolved ? <Badge>Resolved</Badge> : null}
    </Pressable>
    {open ? <View style={css.threadBody}>
      {said.map((c) => <CommentCard key={c.id} comment={c} keep={keep} now={now} />)}
      {replying ? (
        <Writer label="Reply" busy={busy} onCancel={() => setReplying(false)} onSend={(text) => act("reply", thread.id, "--text", text).then((ok) => (ok && setReplying(false), ok))} />
      ) : (
        <View style={css.row}>
          <View style={{ flex: 1 }}><DialogButton title="Reply…" variant="secondary" size="sm" disabled={busy} onPress={() => setReplying(true)} /></View>
          <DialogButton title={thread.resolved ? "Unresolve" : "Resolve"} variant="secondary" size="sm" disabled={busy} onPress={() => void act(thread.resolved ? "unresolve" : "resolve", thread.id)} />
        </View>
      )}
    </View> : null}
  </View>;
}

function Commits({ item }: { item: Extract<PrItem, { kind: "commits" }> }) {
  const [open, setOpen] = useState(false);
  const n = item.commits.length;
  return <View>
    <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} onPress={() => (haptic.soft(), setOpen(!open))} style={css.event}>
      <View style={css.slot}><Commit {...ICON} /></View>
      <Text style={css.eventText}>{n} commit{n === 1 ? "" : "s"}</Text>
      <View style={open && { transform: [{ rotate: "90deg" }] }}><ChevronRight width={12} height={12} color={color.mutedForeground} /></View>
    </Pressable>
    {open ? item.commits.map((c) => <View key={c.sha} style={css.commit}>
      <Text style={css.commitText} numberOfLines={1}>{c.message.split("\n")[0]}</Text>
      <Text style={css.sha}>{c.sha.slice(0, 7)}</Text>
    </View>) : null}
  </View>;
}

/** The description, then Activity and Leave a comment while it's open [D165]. */
export function Activity({ pr, keep, busy, act }: { pr: PullRequest; keep: string; busy: boolean; act: Act }) {
  const now = Date.now();
  const comments = new Map(pr.comments.map((c) => [c.id, c]));
  const entry = (item: PrItem): ReactNode => {
    switch (item.kind) {
      case "commits":
        return <Commits key={item.id} item={item} />;
      case "comment": {
        const c = comments.get(item.id);
        return c ? <CommentCard key={item.id} comment={c} keep={keep} now={now} /> : null;
      }
      case "review": {
        const body = item.said ? comments.get(item.id) : undefined;
        const words = reviewDid(item.state);
        return <View key={item.id} style={{ gap: space(2) }}>
          {body ? <CommentCard comment={body} did={words} keep={keep} now={now} /> : <EventLine icon={item.state === "approved" ? <Check {...ICON} color={color.success} /> : <Eye {...ICON} />} who={item.actor} words={words} at={item.atMs} now={now} />}
          {item.threads.map((t) => <ThreadCard key={t.id} thread={t} comments={comments} keep={keep} now={now} busy={busy} act={act} />)}
        </View>;
      }
      case "requested":
        return <EventLine key={item.id} icon={<Eye {...ICON} />} who={item.actor} words={`requested a review from ${item.who.filter(Boolean).join(", ")}`} at={item.atMs} now={now} />;
      case "dismissed":
        return <EventLine key={item.id} icon={<Eye {...ICON} />} who={item.actor} words={`dismissed ${item.who ?? "a"} review`} at={item.atMs} now={now} />;
      case "deployed":
        return <EventLine key={item.id} icon={<ChevronRight {...ICON} />} who={item.actor} words={`deployed to ${item.env ?? "an environment"}`} at={item.atMs} now={now} />;
      case "mentioned":
        return <EventLine key={item.id} icon={<ChevronRight {...ICON} />} who={item.actor} words={`mentioned this in #${item.number ?? ""}${item.title ? ` ${item.title}` : ""}`} at={item.atMs} now={now} />;
      case "deleted":
        return <EventLine key={item.id} icon={<Branch {...ICON} />} who={item.actor} words={`deleted the ${item.branch ?? "head"} branch`} at={item.atMs} now={now} />;
      default:
        return <EventLine key={item.id} icon={<Branch {...ICON} />} who={item.actor} words={DID[item.kind] ?? ""} at={item.atMs} now={now} />;
    }
  };
  // A read kept from before the timeline has only its comments.
  const items = pr.timeline ?? pr.comments.filter((c) => !c.minimized && !c.pending).map((c) => ({ kind: "comment" as const, id: c.id, atMs: c.atMs, actor: c.author }));
  return <View style={{ gap: space(4) }}>
    {pr.body?.trim() ? <Markdown text={pr.body} keep={`${keep}:body`} /> : <Text style={css.when}>No description provided</Text>}
    <View style={css.rule} />
    <Text style={css.heading}>Activity</Text>
    <View style={{ gap: space(3) }}>
      <EventLine icon={<View style={css.dot} />} who={pr.openedBy} words="opened this pull request" at={pr.openedAtMs} now={now} />
      {items.map(entry)}
      {pr.autoMerge ? <EventLine icon={<Check {...ICON} color={color.success} />} words="Automerge enabled — the branch will merge when all requirements are met." at={null} now={now} /> : null}
    </View>
    {pr.state === "open" || pr.state === "draft" ? <Writer label="Leave a comment" verb="Comment" busy={busy} onSend={(text) => act("comment", "--text", text)} /> : null}
  </View>;
}

const css = StyleSheet.create({
  heading: { fontSize: 17, fontWeight: "600", color: color.foreground },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: color.border },
  event: { flexDirection: "row", alignItems: "center", gap: space(3), minHeight: 24 },
  slot: { width: 24, alignItems: "center", justifyContent: "center" },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: color.success },
  eventText: { flex: 1, fontSize: 15, lineHeight: 20, color: color.mutedForeground },
  actor: { fontSize: 15, fontWeight: "600", color: color.foreground, flexShrink: 1 },
  when: { fontSize: 13, color: color.mutedForeground },
  comment: { gap: space(1.5), padding: space(3), borderRadius: radius.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: color.border, backgroundColor: color.fillSubtle },
  commentHead: { flexDirection: "row", alignItems: "center", gap: space(1.5), flexWrap: "wrap" },
  badge: { borderWidth: StyleSheet.hairlineWidth, borderColor: color.border, borderRadius: radius.capsule, paddingHorizontal: space(1.5), paddingVertical: 1 },
  badgeText: { fontSize: 11, color: color.mutedForeground },
  thread: { marginLeft: space(9), borderRadius: radius.surface, borderWidth: StyleSheet.hairlineWidth, borderColor: color.border, overflow: "hidden" },
  threadHead: { flexDirection: "row", alignItems: "center", gap: space(2), minHeight: 40, paddingHorizontal: space(3) },
  path: { flex: 1, fontFamily: mono, fontSize: 12, color: color.foreground },
  threadBody: { gap: space(3), padding: space(3), borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.border },
  row: { flexDirection: "row", gap: space(2) },
  commit: { flexDirection: "row", alignItems: "center", gap: space(2), marginLeft: space(9), paddingVertical: 2 },
  commitText: { flex: 1, fontSize: 15, color: color.foreground },
  sha: { fontFamily: mono, fontSize: 12, color: color.mutedForeground },
});
