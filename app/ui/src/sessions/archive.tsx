import { useEffect, useMemo } from "react";

import { ErrorLine } from "../components/error-line";
import { DropdownMenuItem, DropdownMenuShortcut } from "../components/menu";
import { RowAction } from "../components/row-action";
import { named } from "../components/thread/rewind";
import { toastManager } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Archive } from "../icons";
import { store } from "../onboarding/api";
import { keysOf, matches } from "../shortcuts";
import { archivedOf, closed, deleting as underWay, type Lost, lostLead, lostText } from "../../../shared/session/actions";
import { archive, restore } from "../sidebar/actions";
import type { SessionRow } from "../sidebar/words";

/*
 * Archive from anywhere, at once, with Undo and ⌘Z [D180, D185, D198], as the old app did: the row menu,
 * ⇧⌘A (the picked rows, else the open one) and ⌘⌫ (the picked rows). ⌘-click and Shift-click pick
 * several. Rust does the work behind the sidebar's queue, which shows each change until its row has it.
 */

/** How long Undo stays, as in the old app. */
const UNDO_MS = 4000;

const picked = store<SessionRow[]>([]);
let anchor: string | null = null;
export const usePicked = picked.use;
export const clearPicked = () => picked.set([]);

/** A row's click: ⌘ toggles it into the pick, Shift picks the range from the last one clicked (or the open one), a plain click clears the pick and opens it. */
export function clickRow(event: { metaKey: boolean; shiftKey: boolean }, row: SessionRow, order: SessionRow[], active: string | null, onOpen: (id: string) => void) {
  if (event.metaKey) {
    const now = picked.get();
    picked.set(now.some((each) => each.id === row.id) ? now.filter((each) => each.id !== row.id) : [...now, row]);
    anchor = row.id;
    return;
  }
  const from = order.findIndex((each) => each.id === (anchor ?? active));
  if (event.shiftKey && from >= 0) {
    const to = order.findIndex((each) => each.id === row.id);
    picked.set(order.slice(Math.min(from, to), Math.max(from, to) + 1));
    return;
  }
  clearPicked();
  anchor = row.id;
  onOpen(row.id);
}

let undo: (() => void) | null = null;
let undoFocus: Element | null = null;
let typedSinceArchive = false;
/** The open session and the way Home, kept by `useArchiveKeys`. */
let view: { active: string | null; onHome: () => void } = { active: null, onHome: () => {} };

/** Archives the rows at once, with Undo (and ⌘Z while it shows) [D198]; an open one goes Home. No confirm: what it would lose stays in its folder till delete. */
export function archiveRows(rows: SessionRow[]) {
  if (rows.length === 0) return;
  const { active, onHome } = view;
  undoFocus = document.activeElement;
  typedSinceArchive = false;
  clearPicked();
  for (const row of rows) archive(row);
  if (rows.some((row) => row.id === active)) onHome();
  const back = () => {
    undo = null;
    toastManager.close(id);
    for (const row of rows) restore(row);
  };
  undo = back;
  const id = toastManager.add({
    title: rows.length > 1 ? `Archived ${rows.length} chats` : "Archived chat",
    type: "neutral",
    timeout: UNDO_MS,
    data: { actions: [{ label: "Undo", run: back }] },
    onClose: () => undo === back && (undo = null),
  });
}

/** What one folder loses for good, in delete's and Remove project's confirm, or why it couldn't be listed. */
export function LostLine({ lost, whose }: { lost: Lost; whose: string }) {
  if (lost.error !== undefined) return <ErrorLine error={whose + lostText(lost)} />;
  return (
    <p className="text-xs break-words text-muted-foreground">
      {whose}
      {lostLead(lost)}: <span className="text-foreground">{named(lost.repos ?? lost.files ?? [])}</span>.
    </p>
  );
}

/** A field that types text keeps ⌘⌫ for itself, and the sidebar's one-letter keys. */
export const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "checkbox"));

/** The archive keys and Esc, mounted once by the sidebar: `order` is its rows top to bottom. */
let archiveOrder: SessionRow[] = [];
export function useArchiveKeys(order: SessionRow[], active: string | null, onHome: () => void) {
  view = { active, onHome };
  archiveOrder = order;
  useEffect(() => {
    const onInput = () => { typedSinceArchive = true; };
    const onUndoKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !matches(event, "undo-archive")) return;
      if (!undo || document.querySelector('[role="dialog"], [role="menu"]')) return;
      if (typing(event.target) && (typedSinceArchive || event.target === undoFocus)) return;
      event.preventDefault();
      event.stopPropagation();
      undo();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      // Not behind a dialog or menu, where what it would archive can't be seen.
      const covered = document.querySelector('[role="dialog"], [role="menu"]') !== null;
      const field = typing(event.target);
      if (covered) return;
      if (matches(event, "clear-picked")) return void (field || clearPicked());
      const pick = picked.get();
      if (matches(event, "archive")) {
        event.preventDefault();
        archiveRows(pick.length > 0 ? pick : archiveOrder.filter((row) => row.id === view.active));
      } else if (matches(event, "archive-picked") && !field && pick.length > 0) {
        event.preventDefault();
        archiveRows(pick);
      }
    };
    addEventListener("beforeinput", onInput, true);
    addEventListener("keydown", onUndoKey, true);
    addEventListener("keydown", onKeyDown);
    return () => {
      removeEventListener("beforeinput", onInput, true);
      removeEventListener("keydown", onUndoKey, true);
      removeEventListener("keydown", onKeyDown);
    };
  }, []);
}

/** The row menu's Archive: the picked rows when this is one of several picked, else this one. */
/** What a row's Archive takes: the pick when the row is in it, else the row. */
function useArchiveTarget(row: SessionRow) {
  const pick = usePicked();
  const several = pick.length > 1 && pick.some((each) => each.id === row.id);
  return { rows: several ? pick : [row], label: several ? `Archive (${pick.length})` : "Archive chat" };
}

export function ArchiveMenuItem({ row }: { row: SessionRow }) {
  const target = useArchiveTarget(row);
  return (
    <DropdownMenuItem onClick={() => archiveRows(target.rows)}>
      <Archive />
      {target.rows.length > 1 ? target.label : "Archive"}
      <DropdownMenuShortcut>{keysOf("archive-next")[0]}</DropdownMenuShortcut>
    </DropdownMenuItem>
  );
}

/** The same Archive on the row itself, beside its ⋯ and shown as it is. */
export function ArchiveRowAction({ row }: { row: SessionRow }) {
  const target = useArchiveTarget(row);
  return (
    <Tooltip>
      <TooltipTrigger render={<RowAction thread aria-label={target.label} onClick={() => archiveRows(target.rows)} />}>
        <Archive />
      </TooltipTrigger>
      <TooltipContent side="bottom">{target.label}</TooltipContent>
    </Tooltip>
  );
}

/** The open session a hidden row was, left at once rather than when Rust is done [D198]. */
export function leaveIfOpen(ids: string[]) {
  if (view.active && ids.includes(view.active)) view.onHome();
}

const deleting = store<ReadonlySet<string>>(new Set());
export const hideDeleting = (id: string, on: boolean) => {
  const next = new Set(deleting.get());
  if (on) next.add(id);
  else next.delete(id);
  deleting.set(next);
};

/** The chats a delete under way hides. */
export const useDeleting = () => deleting.use();

export const pruneDeleting = (live: ReadonlySet<string>) => {
  const cur = deleting.get();
  if (cur.size === 0) return;
  let changed = false;
  const next = new Set<string>();
  for (const id of cur) {
    if (live.has(id)) next.add(id);
    else changed = true;
  }
  if (changed) deleting.set(next);
};

/**
 * The live rows and the archived ones. A delete under way is hidden; one that left something comes back
 * among the archived with what stayed (Rust's `lifecycle.left`) [D35].
 */
export function useArchiveSplit(rows: SessionRow[] | undefined): { live: SessionRow[] | undefined; archived: SessionRow[] } {
  const gone = deleting.use();
  return useMemo(() => {
    const shown = rows?.filter((row) => !gone.has(row.id) && !underWay(row));
    return { live: shown?.filter((row) => !closed(row)), archived: archivedOf(shown ?? []) };
  }, [rows, gone]);
}
