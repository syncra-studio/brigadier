// A session's own marks, for both apps [D30, D40, D58]: pin, label, rename, seen, archive and restore, shown at once
// and settled by Rust, and the words delete's confirm says [D35, D1197].
import type { Frame } from "../client";
import type { Row } from "../rows";
import { store } from "../store";
import { failure, type Runner } from "./run";
import { named as listed, plural } from "../words";

/** What a change touches on its row: the desktop's rows carry labels too. */
type Marked = Pick<Row, "id" | "title" | "pinned" | "archived" | "touched" | "archiveFailed" | "mark" | "finished" | "snoozed"> & { labels?: string[] };
type Change = { pinned?: number | null; placed?: number; project?: string; title?: string; archived?: number | null; label?: { name: string; on: boolean }; unread?: boolean; snoozed?: number | null };
type Action = { args: string[]; change: Change; failed: string; sent?: boolean; at?: number };

/**
 * Each session's actions go one at a time, in order, so two never cross. One is sent by its request id; it holds its
 * change on the row until its reply is ok and Rust's row has caught up with it (`touched`, the session folder's time,
 * at least the time its reply gave). A refusal takes the change back and `tell`s why.
 */
export function sessionActions(run: Runner, tell: (words: string, error: boolean) => void) {
  const queues = store(new Map<string, Action[]>());
  let rows = new Map<string, Marked>();
  // Each archive failure told once; those already there at the first rows were before this app [D32].
  const told = new Set<string>();
  let seeded = false;
  const emit = () => queues.set(new Map(queues.get()));

  function sendFirst(id: string): void {
    const action = queues.get().get(id)?.[0];
    if (!action || action.sent) return;
    action.sent = true;
    void run(action.args).then((reply) => {
      const queue = queues.get().get(id);
      if (queue?.[0] !== action) return;
      if (reply.ok) {
        action.at = reply.at ?? 0;
        // Done, with something the user should know (an archive whose workers' processes still run).
        if (reply.warning) tell(String(reply.warning), false);
        return settle(id);
      }
      queue.shift();
      if (action.failed && reply.error !== "closed") tell(`${action.failed}: ${failure(reply)}`, true);
      emit();
      sendFirst(id);
    });
  }

  // Drops the first action once Rust's row shows it, then sends the next.
  function settle(id: string): void {
    const action = queues.get().get(id)?.[0];
    if (action?.at === undefined || (rows.get(id)?.touched ?? 0) < action.at) return;
    queues.get().get(id)!.shift();
    emit();
    sendFirst(id);
  }

  function queue(id: string, args: string[], change: Change, failed: string): void {
    queues.get().set(id, [...(queues.get().get(id) ?? []), { args, change, failed }]);
    emit();
    sendFirst(id);
  }

  const named = (row: Marked) => `“${row.title || "New chat"}”`;
  return {
    queues,
    /** `at`: its place among the pinned, a drag's; none, it goes first. */
    pin: (row: Marked, on: boolean, at = Date.now()) => queue(row.id, on ? ["pin", row.id, "--at", String(at)] : ["pin", row.id, "--off"], { pinned: on ? at : null }, on ? "Couldn't pin" : "Couldn't unpin"),
    /** Where a drag put it among the rest, till its next send moves it up. */
    place: (row: Marked, at: number) => queue(row.id, ["place", row.id, String(at)], { placed: at }, `Couldn't move ${named(row)}`),
    /** A chat dropped on a project joins it. */
    join: (row: Marked, project: string) => queue(row.id, ["join", row.id, project], { project }, `Couldn't move ${named(row)}`),
    /** Gives the session a label, or takes it off [D3101, D3103]. */
    label: (row: Marked, name: string, on: boolean) =>
      queue(row.id, ["label", row.id, name, ...(on ? [] : ["--off"])], { label: { name, on } }, on ? `Couldn't add the label “${name}”` : `Couldn't remove the label “${name}”`),
    /** `workers`: those whose losses archive's confirm named [D1197]; none given, no confirm was shown. Either way archive frees the worktree; gitignored files outside `.worktreeinclude` go. */
    archive: (row: Marked, workers?: string[]) =>
      queue(row.id, ["archive", row.id, workers ? `--named=${workers.join(",")}` : "--named="], { archived: Date.now() }, `Couldn't archive ${named(row)}`),
    restore: (row: Marked) => queue(row.id, ["restore", row.id], { archived: null }, `Couldn't bring back ${named(row)}`),
    /** `branch`: the name Rust's preview gave, `-` for none, pinned so a changed preview refuses [D1217]. */
    rename: (row: Marked, title: string, branch?: string) => queue(row.id, ["rename", row.id, title, ...(branch === undefined ? [] : ["--branch", branch])], { title }, "Couldn't rename"),
    /** Read up to `finished`, behind any action still going; no change to show, as the open row draws no dot. */
    seen: (id: string, finished: number) => queue(id, ["seen", id, String(finished)], {}, ""),
    /** Marks it unread, its last answer news again, or read; only one that has finished a turn. */
    unread: (row: Marked, on: boolean) =>
      queue(row.id, ["seen", row.id, String(on ? row.finished - 1 : row.finished), ...(on ? ["--unread"] : [])], { unread: on }, on ? "Couldn't mark it unread" : "Couldn't mark it read"),
    /** Out of the Inbox's way till `until` (ms), or back now (null). */
    snooze: (row: Marked, until: number | null) =>
      queue(row.id, ["snooze", row.id, ...(until === null ? ["--off"] : [String(until)])], { snoozed: until }, until === null ? "Couldn't unsnooze" : "Couldn't snooze"),
    /** Rust's rows came: what each action waits for. */
    caught(list: Marked[] | undefined) {
      const first = !seeded && list !== undefined;
      seeded ||= list !== undefined;
      rows = new Map(list?.map((row) => [row.id, row]));
      for (const row of list ?? []) {
        const failed = row.archiveFailed;
        if (!failed || told.has(`${row.id} ${failed.at}`)) continue;
        told.add(`${row.id} ${failed.at}`);
        if (first) continue;
        if (failed.error) tell(`Couldn't archive ${named(row)}: ${failed.error}`, true);
        else if (failed.warning) tell(failed.warning, false);
      }
      for (const id of [...queues.get().keys()]) {
        if (list !== undefined && !rows.has(id) && (queues.get().get(id)?.length ?? 0) === 0) queues.get().delete(id);
        else settle(id);
      }
      if (list !== undefined) {
        for (const key of [...told]) {
          const id = key.split(" ")[0] ?? "";
          if (!rows.has(id)) told.delete(key);
        }
      }
    },
  };
}

/** The rows as they show: Rust's, with each action still going laid over in order. */
export function laidOver<R extends Marked>(list: R[] | undefined, pending: Map<string, Action[]>): R[] | undefined {
  if (!list || pending.size === 0) return list;
  let changed = false;
  const next = list.map((row) => {
    const queue = pending.get(row.id);
    if (!queue?.length) return row;
    changed = true;
    return queue.reduce<R>(
      (shown, { change }) => ({
        ...shown,
        ...(change.pinned !== undefined && { pinned: change.pinned }),
        ...(change.placed !== undefined && { placed: change.placed }),
        ...(change.project !== undefined && { project: change.project }),
        ...(change.title !== undefined && { title: change.title }),
        ...(change.archived !== undefined && { archived: change.archived }),
        ...(change.unread !== undefined && { mark: change.unread ? "unread" : shown.mark === "unread" ? null : shown.mark }),
        ...(change.snoozed !== undefined && { snoozed: change.snoozed }),
        ...(change.label && { labels: [...(shown.labels ?? []).filter((name) => name !== change.label!.name), ...(change.label.on ? [change.label.name] : [])] }),
      }),
      row,
    );
  });
  return changed ? next : list;
}

/** Archived, or a delete that left something: among the archived, not the live rows [D35]. */
export const closed = (row: Pick<Row, "archived" | "lifecycle">) => Boolean(row.archived) || row.lifecycle?.op === "delete";
/** An archived row whose work is being kept and worktree freed behind it [D32]. */
export const ARCHIVING = "Archiving: keeping its work and freeing its worktree…";
/** A restore of such a row, held until that archive finishes. */
export const RESTORE_WAITS = "Restoring: waiting for the archive to finish…";
/** The archived chats both apps show: the closed ones, the latest archived first [D198]. A worker or review is its chat's, as Rust's archived.rs has it. */
export const archivedOf = <T extends Pick<Row, "archived" | "lifecycle" | "worker">>(rows: T[]) => rows.filter((row) => closed(row) && !row.worker).sort((a, b) => (b.archived ?? 0) - (a.archived ?? 0));
/** A delete under way: hidden; one that left something comes back among the archived with what stayed. */
export const deleting = (row: Pick<Row, "lifecycle">) => row.lifecycle?.op === "delete" && !row.lifecycle.left;

const titleOf = (row: { title: string }) => `“${row.title || "New chat"}”`;

/** Per folder an archive or delete frees, what it loses for good; `repos`, a delete's repositories in it. */
export type Lost = { ids: string[]; files?: string[]; repos?: string[]; error?: string };
/** What one folder loses for good, before the names that follow it: a delete's repositories, else its ignored files. */
export const lostLead = (lost: Pick<Lost, "repos">) =>
  lost.repos
    ? `${lost.repos.length === 1 ? "The repository in it is" : `The ${lost.repos.length} repositories in it are`} deleted for good, even if a branch is kept`
    : "Its ignored files are deleted for good";
/** Its whole line, or why it couldn't be listed. */
export const lostText = (lost: Lost) =>
  lost.error !== undefined ? `Couldn't list its ignored files: ${lost.error}` : `${lostLead(lost)}: ${listed(lost.repos ?? lost.files ?? [])}.`;

/**
 * Delete's confirm, for one session or several [D35]: one line. Delete drops its branches too, unmerged ones as well,
 * save a pull request's or one another session shares [D181]; Rust's check only adds the workers it stops (`running`, beside those deleted).
 */
export function deleteAsk(rows: { title: string }[], running: number) {
  const one = rows.length === 1 ? rows[0]! : null;
  const many = `${rows.length} chats`;
  const stop = running > 0 ? ` ${one ? "Its" : "Their"} ${plural(running, "running worker stops", "running workers stop")}.` : "";
  return { title: one ? `Delete ${titleOf(one)}?` : `Delete ${many}?`, description: `This can't be undone.${stop}`, confirm: one ? "Delete chat" : `Delete ${many}` };
}
/** Why a delete didn't go: what stayed first, else Rust's reason. */
const deleteFailureReason = (reply: Frame) =>
  String(reply.left?.[0] ?? (reply.error === "disconnected" ? "Brigadier isn't running" : (reply.message ?? reply.error ?? "it failed")));
/** Those that didn't go, in one line: the one by name, several by the first's reason. */
export const deleteFailed = (failed: readonly { row: { title: string }; reply: Frame }[]) =>
  `Couldn't delete ${failed.length === 1 ? titleOf(failed[0]!.row) : `${failed.length} chats`}: ${deleteFailureReason(failed[0]!.reply)}`;
/** The running workers Rust's checks say a delete stops, beside those deleted (`ids`). */
export const deleteStops = (checks: readonly Frame[], ids: ReadonlySet<string>) =>
  new Set(checks.flatMap((check) => (check.running ?? []) as string[]).filter((id) => !ids.has(id))).size;
/** The branches a delete kept, however many chats it took. */
export const keptWords = (kept: ReadonlySet<string>) => `Kept ${kept.size === 1 ? "branch" : `${kept.size} branches`} with unlanded work: ${listed([...kept])}`;
