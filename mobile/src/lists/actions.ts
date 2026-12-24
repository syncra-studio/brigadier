// A session row's and a project row's own actions, held in the list, as the desktop's menus by projects word them
// (sidebar/menu.tsx, project-row.tsx, sessions/archive.tsx, sessions/archived.tsx), which pin no session there [D808]:
// a session's Rename, Fork, Label, Copy, Project settings, Archive and Delete (an archived one's Unarchive and Delete); a
// project's New chat, Settings, Pin, Rename, Archive chats and Remove [D28]. Not here: Reveal in Finder, a Mac's own.
// Delete removes a worktree, so it is confirmed, then signed (remote/rows.rs); Remove too.
import { askText, choose, confirm } from "../ask";
import * as Clipboard from "expo-clipboard";
import { Alert } from "react-native";
import type { Frame } from "../../../app/shared/client";
import type { Project, Row } from "../../../app/shared/rows";
import { closed, deleteFailed, deleteStops, keptWords, type Lost, lostText, sessionActions } from "../../../app/shared/session/actions";
import { failure } from "../../../app/shared/session/run";
import { snoozeTimes } from "../../../app/shared/snooze";
import { store } from "../../../app/shared/store";
import { plural } from "../../../app/shared/words";
import { Branch, Chat } from "../../../app/ui/src/icons";
import { epoch, signed, unanswered } from "../act/act";
import { forMac } from "../compose/state";
import { refusal } from "../powers/powers";
import { focus, linkOf, macNow, onClosed } from "../link";
import { haptic } from "../haptics";
import { closeThread, computers, type Listed, showProject, thread, threadMacNow } from "../mac/mac";

/** A change the computer refused, put back, with why: a few seconds over the list, as Archive's Undo [D98]. */
export const noted = store<string | null>(null);
let noteTimer: ReturnType<typeof setTimeout> | undefined;
let buzzed = false;
export const say = (words: string, error = false) => {
  // One buzz while the note shows, however many of a batch were refused.
  if (error && !buzzed) haptic.error();
  buzzed ||= error;
  clearTimeout(noteTimer);
  noted.set(words);
  noteTimer = setTimeout(() => { buzzed = false; noted.set(null); }, 5000);
};

// A local signing problem needs the user's attention, but the Mac never refused.
function noDecision(reply: Frame) {
  if (reply.error !== "notSigned") return unanswered(reply);
  say(refusal(reply));
  return true;
}

const byMac = new Map<string, ReturnType<typeof sessionActions>>();
/**
 * A dialog belongs to the computer its row came from. Once confirmed, every step
 * uses that computer's own link even if another is now in front.
 */
function onMac(mac: string) {
  if (!mac || macNow() !== mac) return null;
  return { run: forMac(mac).run, actions: actionsOf(mac) };
}
/** Computer `mac`'s queue, which runs on its own link whichever computer is in front [phone-polish D25]. */
export function actionsOf(mac: string) {
  if (!byMac.has(mac)) {
    const { run } = forMac(mac);
    byMac.set(mac, sessionActions(async (args) => {
      const reply = await run(args);
      // Macs before pin --at choose the timestamp themselves.
      if (reply.error === "Not from the phone" && args[0] === "pin" && args[2] === "--at") return run(args.slice(0, 2));
      return reply;
    }, say));
  }
  return byMac.get(mac)!;
}

/** Delete's confirm, over the list: the Mac its row came from, the row, and the workers Rust's check says it stops. */
export const deleting = store<{ mac: string; rows: Row[]; running: number } | null>(null);
// Keep the sheet across a reconnect, but never across a switch or a forgotten computer.
onClosed(() => { if (deleting.get()?.mac !== macNow()) deleting.set(null); });
computers.subscribe(() => {
  const asked = deleting.get();
  if (asked && !computers.get()[asked.mac]) deleting.set(null);
});

/** One action of a held row: run on a pick, or a submenu (`sub`); `cut` draws a line over it; `on`, a ticked one's tick. */
/** `icon`: the desktop menu's own icon (src/desk.tsx), none where the desktop has none. */
export type Choice = { label: string; icon?: string; run: () => void; sub?: Choice[]; cut?: boolean; destructive?: boolean; on?: boolean };

/** Rust's rows carry their labels' names [D3101]; a label lives while some session has it, so all in use are offered. */
type Labeled = Row & { labels?: string[] };
export const labelsInUse = (mac: string) => [...new Set(((computers.get()[mac]?.rows ?? []) as Labeled[]).flatMap((each) => each.labels ?? []))].sort((a, b) => a.localeCompare(b));
/** A row or project of another connected computer puts it in front first: what is run or signed goes there [phone-polish D25]. */
const front = (mac: string) => mac && computers.get()[mac] && focus(mac);

/** What a row's menu opens beyond itself: its thread's Fork, its project's settings. */
export type Opens = { fork: () => void; projectSettings: () => void };

/** A held row's actions, in the desktop's menu's order, Delete last; `mac`, the Mac its list came from. */
export function rowChoices(row: Row, mac: string, opens?: Opens, knownLabels?: readonly string[]): Choice[] {
  const act = (f: (m: NonNullable<ReturnType<typeof onMac>>) => void) => () => {
    front(mac);
    const m = onMac(mac);
    if (m) f(m);
  };
  const copy = [
    { label: "ID", run: () => void Clipboard.setStringAsync(row.id).then(() => haptic.success(), () => {}) },
    ...(row.folder ? [{ label: "Absolute path", run: () => void Clipboard.setStringAsync(row.folder!).then(() => haptic.success(), () => {}) }] : []),
  ];
  const mine = (row as Labeled).labels ?? [];
  const label = [
    ...[...new Set([...(knownLabels ?? labelsInUse(mac)), ...mine])].map((name) => ({ label: name, on: mine.includes(name), run: act(({ actions }) => actions.label(row, name, !mine.includes(name))) })),
    { label: "New label…", run: act(() => newLabel(row, mac)), cut: true },
  ];
  const snooze = row.snoozed
    ? [{ label: "Unsnooze", icon: "Clock", run: act(({ actions }) => (haptic.select(), actions.snooze(row, null))) }]
    : [{ label: "Snooze", icon: "Clock", run: () => {}, sub: snoozeTimes().map(({ words, until }) => ({ label: words, run: act(({ actions }) => (haptic.select(), actions.snooze(row, snoozeTimes().find((time) => time.words === words)?.until ?? until))) })) }];
  return [
    // Pin is available in both phone list views [D66].
    ...(!closed(row) ? [{ label: row.pinned ? "Unpin" : "Pin", icon: row.pinned ? "Unpin" : "Pin", run: act(({ actions }) => (haptic.select(), actions.pin(row, !row.pinned))) }] : []),
    ...(!closed(row) && row.finished > 0 ? [{ label: row.mark === "unread" ? "Mark read" : "Mark unread", icon: row.mark === "unread" ? "Eye" : "EyeOff", run: act(({ actions }) => (haptic.select(), actions.unread(row, row.mark !== "unread"))) }] : []),
    ...(!closed(row) ? snooze : []),
    ...(!closed(row) && (row.reset?.held === "unbegun" || row.reset?.held === "unconfirmed") ? [{label: "Try starting again", icon: "Reload", run: act(() => void signed(["recover", row.id], undefined, mac).then((r) => r.ok || noDecision(r) || Alert.alert(failure(r))))}] : []),
    ...(closed(row) ? [] : [
      { label: "Rename", icon: "Pencil", run: act(() => rename(row, mac)) },
      ...(opens ? [{ label: "Fork", icon: "BranchAlt", run: act(() => opens.fork()) }] : []),
    ]),
    { label: "Label", icon: "Tag", run: () => {}, sub: label },
    { label: "Copy", icon: "Copy", run: () => {}, sub: copy },
    ...(opens && row.project ? [{ label: "Project settings", icon: "Settings", run: act(() => opens.projectSettings()) }] : []),
    ...(closed(row) ? [] : [{ label: "Archive", icon: "Archive", run: () => archiveRows([{ ...row, mac }]), cut: true }]),
    ...(row.archived ? [{ label: "Unarchive", icon: "Unarchive", run: () => restoreRows([{ ...row, mac }]), cut: true }] : []),
    { label: "Delete", icon: "Trash", run: act(() => void askDelete([row], mac)), destructive: true },
  ];
}

/** A held project's actions, the desktop's project menu: its chats are `chats`, its New chat and Settings `open`. */
export function projectChoices(project: Project, chats: Listed[], mac: string, open: { chat: () => void; settings: () => void }): Choice[] {
  // Shown at once, signed silently; refused, it's put back with why [D98, D40].
  const sign = (args: string[], to: Partial<Project>) => () => {
    if (!computers.get()[mac]) return;
    const undo = showProject(mac, project.id, to);
    void signed(args, undefined, mac).then((reply) => reply.ok || (undo(), !unanswered(reply) && say(refusal(reply))));
  };
  return [
    { label: "New chat", icon: "ComposeEditSquare", run: open.chat },
    { label: "Settings", icon: "Settings", run: () => (front(mac), open.settings()), cut: true },
    { label: project.pinned ? "Unpin" : "Pin", icon: project.pinned ? "Unpin" : "Pin", run: () => (haptic.select(), sign(["projects", "pin", project.id, ...(project.pinned ? ["--off"] : [])], { pinned: project.pinned ? null : Date.now() })()) },
    {
      label: "Rename",
      icon: "Pencil",
      run: () =>
        askText("Rename project", project.name).then((value) => {
          if (value === null) return;
          const name = value.trim();
          if (!name) return Alert.alert("Name can't be empty.");
          if (name !== project.name) sign(["projects", "set", project.id, "--name", name], { name })();
        }),
    },
    ...(chats.length ? [{ label: "Archive chats", icon: "Archive", run: () => archiveRows(chats), cut: true }] : []),
    { label: "Remove…", icon: "X", run: () => void askRemove(project, mac), cut: !chats.length, destructive: true },
  ];
}

/** Remove project, as the desktop's dialog (projects/remove.tsx): Rust's preview says what goes, then it's signed [D172, D28]. */
export async function askRemove(project: Project, mac: string) {
  front(mac);
  const m = onMac(mac);
  if (!m) return;
  const check = await m.run(["projects", "remove", project.id, "--check"]);
  if (!onMac(mac) || unanswered(check)) return;
  if (!check.ok) return Alert.alert(`Couldn't look at what “${project.name}” has`, failure(check));
  const titleOf = (id: string) => computers.get()[mac]?.rows.find((each) => each.id === id)?.title || "New chat";
  const working: string[] = check.working ?? [];
  // The desktop's dialog with Remove greyed, the working sessions as rows [D166].
  const one = working.length === 1;
  if (working.length) return void confirm({ title: `Remove “${project.name}”?`, body: `${one ? "It is" : "They are"} working. Stop ${one ? "it" : "them"} or let ${one ? "it" : "them"} finish first.`, rows: working.map((id) => ({ Icon: Chat, title: titleOf(id) })), confirm: "Remove", destructive: true, disabled: true });
  const goes = [
    check.sessions?.length && plural(check.sessions.length, "chat", "chats"),
    check.notes && plural(check.notes, "note", "notes"),
    check.worktrees && plural(check.worktrees, "worktree", "worktrees"),
    check.merged && plural(check.merged, "merged branch", "merged branches"),
  ].filter(Boolean);
  const words = [
    `The repository at ${project.folder} stays exactly as it is.`,
    goes.length ? `Only what Brigadier made for it is deleted: ${goes.join(", ")}. This can't be undone.` : "",
    check.simulators ? `${plural(check.simulators, "running simulator", "running simulators")} will shut down.` : "",
    check.worktrees ? "Uncommitted changes in a worktree are saved as a commit on its branch first." : "",
    ...(check.lost ?? []).map((lost: Lost) => `${lost.ids.map(titleOf).join(", ")}: ${lostText(lost)}`),
    check.branches?.length ? `${plural(check.branches.length, "branch has", "branches have")} work that never landed: kept.` : "",
  ].filter(Boolean).join("\n\n");
  if (!(await confirm({ title: `Remove “${project.name}”?`, body: words, confirm: "Remove", destructive: true }))) return;
  if (!onMac(mac)) return;
  const reply = await signed(["projects", "remove", project.id], undefined, mac);
  if (noDecision(reply)) return;
  if (!reply.ok) return Alert.alert(`Couldn't remove “${project.name}”`, reply.left ? reply.left.join(" · ") : refusal(reply));
  const kept: string[] = reply.kept_branches ?? [];
  if (kept.length) keptBranches(project, mac, kept);
}

function newLabel(row: Row, mac: string) {
  askText("New label", undefined, { confirm: "Add" }).then((value) => {
    if (value === null) return;
    const name = value.trim();
    if (name) onMac(mac)?.actions.label(row, name, true);
  });
}

/** What a failed delete left behind, said over a held row's actions. */
export const leftWords = (row: Row) => (row.lifecycle?.left ? `Couldn't delete everything: ${row.lifecycle.left[0]}` : undefined);

/** A held row's menu (`its`) from the bottom, for VoiceOver's Actions (the row's own menu is iOS's context menu). */
export function rowMenu(row: Row, its: Choice[]) {
  const choices = its.flatMap((each) => each.sub?.map((sub) => ({ ...sub, label: `${each.label} ${sub.label}${sub.on ? " ✓" : ""}` })) ?? [each]);
  choose(row.title || "New chat", choices.map((each) => each.label), { message: leftWords(row), destructiveButtonIndex: choices.length - 1 }).then((at) => at !== null && choices[at]?.run());
}

/** Rename session: a row's action, and its chat's /rename [D54]. */
export function rename(row: Row, mac: string) {
  askText("Rename chat", row.title).then((value) => value !== null && void renamed(row, mac, value));
}

/** Rust's preview names the branch a rename takes, pinned so a changed one refuses, as the desktop's form submits. */
async function renamed(row: Row, mac: string, value: string) {
  const title = value.trim();
  const m = onMac(mac);
  if (!m) return;
  if (!title) return Alert.alert("Title can't be empty.");
  if (title === row.title) return;
  const preview = await m.run(["rename", row.id, title, "--preview"]);
  if (!onMac(mac)) return;
  if (unanswered(preview)) return;
  if (!preview.ok) return say(failure(preview));
  m.actions.rename(row, title, preview.branch ?? "-");
}

/** What was just archived, with Undo over the list a few seconds, as the desktop's toast [D198]. */
export const archived = store<{ rows: Listed[] } | null>(null);
let undoTimer: ReturnType<typeof setTimeout> | undefined;
/** The rows whose computer is still paired: each one's change goes on its own computer's link, whichever is in front. */
const reachable = (rows: readonly Listed[]) => rows.filter((row) => computers.get()[row.mac]);

/** Archives at once with Undo, as the desktop: ignored files stay in the folder until delete. One batch, however many computers: one buzz, one Undo. */
export function archiveRows(rows: readonly Listed[]) {
  const going = reachable(rows);
  if (!going.length) return;
  haptic.medium();
  for (const row of going) actionsOf(row.mac).archive(row);
  clearTimeout(undoTimer);
  archived.set({ rows: going });
  undoTimer = setTimeout(() => archived.set(null), 5000);
}

/** Unarchives at once, one batch as Archive's. */
export function restoreRows(rows: readonly Listed[]) {
  const going = reachable(rows).filter((row) => row.archived);
  if (!going.length) return;
  haptic.medium();
  for (const row of going) actionsOf(row.mac).restore(row);
}

/** Undo: what was just archived comes back across every computer in the batch. */
export function undoArchive() {
  const was = archived.get();
  archived.set(null);
  if (!was) return;
  haptic.soft();
  for (const row of was.rows) actionsOf(row.mac).restore(row);
}

// The desktop's Archived page's menus, in its words (settings/archived-toolbar.tsx). Not here: Created, which no row sent to a phone carries.
export const ARCHIVE_KINDS = [{ value: "all", label: "All chats" }, { value: "session", label: "Project chats" }, { value: "chat", label: "Chats" }] as const;
export const ARCHIVE_ORDERS = [{ value: "updated", label: "Updated" }, { value: "alphabetical", label: "Alphabetical" }] as const;
/** `project`: "all", or a project's id. */
export type ArchiveFilter = { kind: (typeof ARCHIVE_KINDS)[number]["value"]; project: string; order: (typeof ARCHIVE_ORDERS)[number]["value"] };
export const archiveFilter = store<ArchiveFilter>({ kind: "all", project: "all", order: "updated" });

/** Desktop shows the confirm immediately. The check only adds the running worker count. */
export async function askDelete(rows: Row[], mac: string) {
  front(mac);
  const m = onMac(mac);
  if (!m || !rows.length) return;
  const asked = { mac, rows, running: 0 };
  deleting.set(asked);
  const ids = new Set(rows.map((row) => row.id));
  const checks = epoch(linkOf(mac))
    ? [await m.run(["delete", ...ids, "--check"])]
    : await Promise.all([...ids].map((id) => m.run(["delete", id, "--check"])));
  if (deleting.get() !== asked) return;
  const running = deleteStops(checks, ids);
  if (running) deleting.set({ ...asked, running });
}

/** Rows being deleted, as `<mac>:<id>`: hidden from the list at once, until Rust's rows drop them or the delete fails. */
export const goneNow = store<ReadonlySet<string>>(new Set());
const hide = (mac: string, rows: readonly Row[], on: boolean) => {
  const next = new Set(goneNow.get());
  for (const row of rows) next[on ? "add" : "delete"](`${mac}:${row.id}`);
  goneNow.set(next);
};
/** Rust's rows of `mac` came: one no longer there is gone for good. */
export function pruneGone(mac: string, rows: readonly Row[] | undefined) {
  const now = goneNow.get();
  if (!rows || !now.size) return;
  const live = new Set(rows.map((row) => `${mac}:${row.id}`));
  const next = new Set([...now].filter((key) => !key.startsWith(`${mac}:`) || live.has(key)));
  if (next.size !== now.size) goneNow.set(next);
}

// A lead's delete also takes its workers. Absence counts only in a complete, live list.
function removed(mac: string, id: string) {
  const list = computers.get()[mac];
  return list?.ready && !list.indexing && !list.rows.some((row) => row.id === id);
}

async function deleteOne(row: Row, mac: string): Promise<Frame> {
  const remove = (branch: string) => signed(["delete", row.id, "--branch", branch], undefined, mac);
  let reply = await remove("delete");
  // Before unconditional delete the phone could only ask to keep unlanded branches.
  if (reply.error === "Not from the phone" && !epoch(linkOf(mac)) && !removed(mac, row.id)) reply = await remove("keep");
  if (reply.error !== "Not from the phone" && !unanswered(reply)) return reply;
  // An old Mac can lose the answer, or refuse an id already gone at the visibility check.
  if (!removed(mac, row.id)) await new Promise<void>((resolve) => {
    const done = () => { clearTimeout(timer); off(); resolve(); };
    const off = computers.subscribe(() => { if (removed(mac, row.id)) done(); });
    const timer = setTimeout(done, 5000);
  });
  return removed(mac, row.id) ? { ok: true } : reply;
}

/** Sign in order, on the Mac the user confirmed. Only a refusal brings back Retry. */
export async function deleteRows(rows: readonly Row[], mac: string): Promise<Frame> {
  const open = thread.get();
  if (open && threadMacNow() === mac && rows.some((row) => row.id === open.id)) closeThread();
  hide(mac, rows, true);
  const kept = new Set<string>();
  const failed: { row: Row; reply: Frame }[] = [];
  let uncertain: Frame | undefined;
  const link = linkOf(mac);
  for (const row of rows) {
    if (!computers.get()[mac] || linkOf(mac) !== link) {
      hide(mac, rows, false);
      return { ok: false, error: "closed" };
    }
    const reply = await deleteOne(row, mac);
    for (const branch of Array.isArray(reply.kept_branches) ? reply.kept_branches : []) kept.add(String(branch));
    if (reply.ok) continue;
    hide(mac, [row], false);
    if (noDecision(reply)) uncertain = reply;
    else failed.push({ row, reply });
  }
  if (kept.size) say(keptWords(kept));
  if (!failed.length) return uncertain ?? { ok: true };
  Alert.alert(deleteFailed(failed), undefined, [
    { text: "Cancel", style: "cancel" },
    { text: "Retry", onPress: () => void deleteRows(failed.map((each) => each.row), mac).then((again) => (again.ok ? haptic.success : haptic.error)()) },
  ]);
  return failed[0]!.reply;
}

/** Remove keeps unmerged work first; deleting those branches is a second, explicit choice with Undo. */
function keptBranches(project: Project, mac: string, kept: string[]) {
  const repos = new Map<string, string[]>();
  for (const each of new Set(kept)) {
    const cut = each.lastIndexOf(" ");
    const repo = cut < 0 ? project.folder : `${project.folder}/${each.slice(0, cut)}`;
    repos.set(repo, [...(repos.get(repo) ?? []), each.slice(cut + 1)]);
  }
  void confirm({ title: `Removed “${project.name}”`, body: "These branches have work that never landed, so they were kept. Delete them too?", rows: kept.map((title) => ({ Icon: Branch, title })), confirm: "Delete branches", destructive: true }).then(async (ok) => {
    if (!ok) return;
    if (!onMac(mac)) return;
    const gone: {repo: string; branches: Record<string, string>}[] = [];
    const failed: string[] = [];
    let uncertain = false;
    for (const [repo, branches] of repos) {
      if (!computers.get()[mac]) return;
      const r = await signed(["projects", "drop-branches", repo, ...branches], undefined, mac);
      if (noDecision(r)) { uncertain = true; break; }
      if (!r.ok) failed.push(refusal(r));
      else {gone.push({repo, branches: r.branches ?? {}}); failed.push(...(r.failed ?? []));}
    }
    if (uncertain && !gone.length && !failed.length) return;
    Alert.alert(failed.length ? "Some branches were kept" : uncertain ? "Some branches were deleted" : "Branches deleted", failed.join("\n") || "You can put them back now.", [{text: "Done", style: "cancel"}, ...(gone.some((g) => Object.keys(g.branches).length) ? [{text: "Undo", onPress: async () => {
      const missed: string[] = [];
      for (const g of gone) {
        if (!Object.keys(g.branches).length) continue;
        if (!computers.get()[mac]) return;
        const r = await signed(["projects", "put-branches", g.repo, ...Object.entries(g.branches).map(([b, c]) => `${b}=${c}`)], undefined, mac);
        if (noDecision(r)) break;
        if (!r.ok) missed.push(refusal(r)); else missed.push(...(r.failed ?? []));
      }
      if (missed.length) Alert.alert("Couldn't restore every branch", missed.join("\n"));
    }}] : [])]);
  });
}
