import { type MouseEvent, useEffect, useRef, useState } from "react";

import { ContextMenuContent, ContextMenuItem, ContextMenuSeparator } from "../components/context-menu";
import { Dialog, DialogContent } from "../components/dialog";
import { showToast } from "../components/toast";
import { ask, useDaemon } from "../daemon";
import { Trash, Unarchive } from "../icons";
import { errorText, run } from "../onboarding/api";
import type { ArchivedFilter } from "../settings/archived-toolbar";
import { useArchiveSplit } from "./archive";
import { DeleteForm } from "./archived";

/*
 * The archived chats and all that's done with them, once, for the two views that draw them: Settings → Archived and the
 * Library's Archive.
 */

/** One archived session as Rust's `archived` op gives it; the groups come filtered, sorted and grouped. */
export type ArchivedRow = { id: string; title: string; project: string | null; archived: number; updated: number; created: number | null; backend: string };
export type ArchivedGroup = { key: string; label: string; rows: ArchivedRow[] };
type Reply = { groups: ArchivedGroup[]; projects: { value: string; label: string }[]; narrowed: boolean; total: number };

/** How long typing settles before Rust is asked again. */
const TYPING_MS = 150;
export const titleOf = (row: { title: string }) => row.title || "New chat";

export function useArchived(order: ArchivedFilter["order"]) {
  const { daemon, rows } = useDaemon();
  const online = Boolean(daemon);
  const [typed, setTyped] = useState("");
  const [filter, setFilter] = useState<ArchivedFilter>({ query: "", kind: "all", project: "all", order });
  const [reply, setReply] = useState<Reply>();
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [restoring, setRestoring] = useState<ReadonlySet<string>>(new Set());
  const [picked, setPicked] = useState<string[]>([]);
  const anchor = useRef<string | null>(null);
  const [asking, setAsking] = useState<ArchivedRow[] | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => setFilter((now) => (now.query === typed ? now : { ...now, query: typed })), TYPING_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  // Asked again whenever an archived session changes in Rust's rows; the last answer stays meanwhile.
  const changed = (rows ?? [])
    .filter((row) => row.archived || row.lifecycle)
    .map((row) => `${row.id} ${row.title} ${row.archived} ${row.lifecycle?.op} ${row.lifecycle?.left?.length}`)
    .join("\n");
  useEffect(() => {
    if (!online) return;
    let live = true;
    ask({ op: "archived", ...filter }, (frame) => {
      if (!live) return;
      if (!frame.ok) return frame.error !== "disconnected" && setError(frame.message ?? frame.error);
      const next = frame as unknown as Reply;
      setReply(next);
      setError(null);
      const there = new Set(next.groups.flatMap((group) => group.rows.map((row) => row.id)));
      setRestoring((now) => new Set([...now].filter((id) => there.has(id))));
    });
    return () => {
      live = false;
    };
  }, [online, filter, changed, attempt]);

  // A delete under way hides its row, as the sidebar does.
  const split = useArchiveSplit(rows);
  const showing = new Set([...(split.live ?? []), ...split.archived].map((row) => row.id));
  const byId = new Map((rows ?? []).map((row) => [row.id, row]));
  const groups = (reply?.groups ?? [])
    .map((group) => ({ ...group, rows: group.rows.filter((row) => !byId.has(row.id) || showing.has(row.id)) }))
    .filter((group) => group.rows.length > 0);
  const shown = groups.flatMap((group) => group.rows);
  const pick = shown.filter((row) => picked.includes(row.id));
  const isPicked = (id: string) => pick.some((row) => row.id === id);
  const pending = (id: string) => restoring.has(id) || byId.get(id)?.lifecycle?.op === "restore";
  const askDelete = (targets: ArchivedRow[]) => {
    setPicked([]);
    setAsking(targets);
  };

  return {
    online,
    reply,
    error: error && `Couldn't load the archived chats: ${error}`,
    retry: () => setAttempt(attempt + 1),
    typed,
    setTyped,
    filter: { ...filter, project: reply?.projects.some((choice) => choice.value === filter.project) ? filter.project : "all" },
    narrow: (next: Partial<ArchivedFilter>) => setFilter((now) => ({ ...now, ...next })),
    groups,
    shown,
    pick,
    isPicked,
    clearPick: () => setPicked([]),
    pending,
    /** Its work being kept and its worktree freed, behind its row [D32]. */
    archiving: (id: string) => byId.get(id)?.lifecycle?.op === "archive",
    /** What a row's right-click acts on: every picked row when it is one of them. */
    targets: (row: ArchivedRow) => (isPicked(row.id) ? pick : [row]),
    /** A title's click opens it; with ⌘ it toggles the pick, with Shift it picks the range from the last one clicked, in the view's `order`. */
    onTitle: (id: string, event: MouseEvent, order: ArchivedRow[], leave: () => void) => {
      const ids = order.map((row) => row.id);
      if (event.metaKey) {
        setPicked(isPicked(id) ? picked.filter((each) => each !== id) : [...picked, id]);
        anchor.current = id;
      } else if (event.shiftKey) {
        const to = ids.indexOf(id);
        const from = anchor.current && ids.includes(anchor.current) ? ids.indexOf(anchor.current) : to;
        setPicked(ids.slice(Math.min(from, to), Math.max(from, to) + 1));
      } else {
        setPicked([]);
        anchor.current = id;
        leave();
        window.location.hash = `#thread/${encodeURIComponent(id)}`;
      }
    },
    unarchive: (targets: ArchivedRow[]) => {
      setPicked([]);
      setRestoring((now) => new Set([...now, ...targets.map((row) => row.id)]));
      for (const row of targets) {
        run(["restore", row.id]).catch((cause) => {
          setRestoring((now) => new Set([...now].filter((id) => id !== row.id)));
          const why = errorText(cause);
          showToast(`Couldn't bring back “${titleOf(row)}”: ${why === "disconnected" ? "Brigadier isn't running" : why}`, { tone: "error" });
        });
      }
    },
    askDelete,
    deleteAll: () => askDelete(shown.filter((row) => !pending(row.id))),
    asking,
    closeAsking: () => setAsking(null),
  };
}
type Archived = ReturnType<typeof useArchived>;

/** A row's right-click menu, in its ContextMenu. */
export function ArchivedRowMenu({ list, row }: { list: Archived; row: ArchivedRow }) {
  const targets = list.targets(row);
  const off = list.pending(row.id) || !list.online;
  return (
    <ContextMenuContent>
      <ContextMenuItem disabled={off} onClick={() => list.unarchive(targets)}>
        <Unarchive />
        {targets.length > 1 ? `Unarchive (${targets.length})` : "Unarchive"}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem variant="destructive" disabled={off} onClick={() => list.askDelete(targets)}>
        <Trash />
        {targets.length > 1 ? `Delete (${targets.length})` : "Delete"}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

/** Delete's confirm, for what the view asked to delete. */
export function ArchivedDelete({ list: { asking, closeAsking } }: { list: Archived }) {
  return (
    <Dialog open={asking !== null} onOpenChange={(next) => !next && closeAsking()}>
      <DialogContent showCloseButton={false}>
        {asking && asking.length > 0 && <DeleteForm key={asking.map((row) => row.id).join()} rows={asking} onClose={closeAsking} />}
      </DialogContent>
    </Dialog>
  );
}
