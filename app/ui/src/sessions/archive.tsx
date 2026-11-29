import { type ReactNode, useEffect } from "react";

import { ConfirmForm } from "../components/confirm-dialog";
import { Dialog, DialogContent } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { DropdownMenuItem, DropdownMenuShortcut } from "../components/menu";
import { RowAction } from "../components/row-action";
import { named } from "../components/thread/rewind";
import { toastManager } from "../components/toast";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { useDaemon } from "../daemon";
import { Archive } from "../icons";
import { errorText, run, store } from "../onboarding/api";
import { keysOf, matches } from "../shortcuts";
import { ARCHIVE_LOSES, archiveAsk, archivedOf, closed, deleting as underWay, type Lost, lostLead, lostText, unchecked, workingLine } from "../../../shared/session/actions";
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

/**
 * Rust's check before archiving [D1197]: whose agent is working, and per folder the batch frees, the ignored files
 * it deletes for good (or why they couldn't be listed).
 */
export type ArchiveCheck = { running: string[]; lost: Lost[]; named?: string[] };
type Asking = { rows: SessionRow[]; focus: Element | null; check?: ArchiveCheck; error?: string };
const asking = store<Asking | null>(null);
/** Rows Rust checks or the confirm asks about: hidden at once [D198], back on Cancel or a failed check. */
const pending = new Set<string>();
function hold(rows: SessionRow[], on: boolean) {
  if (on) leaveIfOpen(rows.map((row) => row.id));
  for (const row of rows) {
    if (on) pending.add(row.id);
    else pending.delete(row.id);
    hideDeleting(row.id, on);
  }
}
/** A confirm another check's would replace is its Cancel. */
function ask(next: Asking) {
  const was = asking.get();
  if (was) hold(was.rows, false);
  asking.set(next);
}

/**
 * Archives the rows; an open one goes Home. Rust checks the batch first: with nothing to say it goes at once, with
 * Undo (and ⌘Z while it shows) [D198]; else the confirm says it first [D1197].
 */
export function archiveRows(chosen: SessionRow[]) {
  // A row already under way isn't checked twice, so a stale answer can't archive it again after an Undo.
  const rows = chosen.filter((row) => !pending.has(row.id));
  if (rows.length === 0) return;
  hold(rows, true);
  const focus = document.activeElement;
  let asked = false;
  run(["archive", ...rows.map((row) => row.id), "--check"])
    .then(
      (reply) => {
        const check = { running: reply.running ?? [], lost: reply.lost ?? [], named: reply.named ?? [] };
        if (check.running.length + check.lost.length === 0) return archiveNow(rows, focus, check.named);
        ask({ rows, focus, check });
        asked = true;
      },
      (cause) => ask({ rows, focus, error: errorText(cause) }),
    )
    .finally(() => !asked && hold(rows, false));
}

/** `named`: the workers whose losses the check listed; only those lose them [D1197]. */
function archiveNow(rows: SessionRow[], focus: Element | null, named: string[]) {
  const { active, onHome } = view;
  undoFocus = focus;
  typedSinceArchive = false;
  clearPicked();
  for (const row of rows) archive(row, named);
  if (rows.some((row) => row.id === active)) onHome();
  left = null;
  const back = () => {
    undo = null;
    toastManager.close(id);
    for (const row of rows) restore(row);
  };
  undo = back;
  const id = toastManager.add({
    title: rows.length > 1 ? `Archived ${rows.length} sessions` : "Archived session",
    type: "neutral",
    timeout: UNDO_MS,
    data: { actions: [{ label: "Undo", run: back }] },
    onClose: () => undo === back && (undo = null),
  });
}

const titleOf = (row: SessionRow | undefined) => `“${row?.title || "New session"}”`;

/** What one folder loses for good, in archive's and delete's confirm, or why it couldn't be listed. */
export function LostLine({ lost, whose, more = "" }: { lost: Lost; whose: string; more?: string }) {
  if (lost.error !== undefined) return <ErrorLine error={whose + lostText(lost)} />;
  return (
    <p className="text-xs break-words text-muted-foreground">
      {whose}
      {lostLead(lost, more)}: <span className="text-foreground">{named(lost.repos ?? lost.files ?? [])}</span>.
    </p>
  );
}

/** The lines under a confirm's question, scrolling when there are many. */
export const ConfirmLines = ({ children }: { children: ReactNode }) => <div className="-m-1 flex max-h-confirm-lines flex-col gap-4 overflow-y-auto p-1 empty:hidden">{children}</div>;

/** Archive's confirm, from Rust's check (proposed words) [D179, D1197]. */
export function ArchiveForm({ rows, check, error, onConfirm, onCancel }: { rows: SessionRow[]; check?: ArchiveCheck; error?: string; onConfirm: () => void; onCancel: () => void }) {
  const one = rows.length === 1;
  // A worker's loss is named from the rows Rust sends.
  const all = useDaemon().rows as SessionRow[] | undefined;
  const byId = (id: string) => rows.find((row) => row.id === id) ?? all?.find((row) => row.id === id);
  const whose = (ids: string[]) => (one && ids.every((id) => id === rows[0]!.id) ? "" : `${ids.map((id) => titleOf(byId(id))).join(", ")}: `);
  const words = archiveAsk(rows);
  return (
    <ConfirmForm
      title={words.title}
      description={words.description}
      confirm={words.confirm}
      destructive={!!check?.lost.some((each) => each.files)}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <ConfirmLines>
        {(check?.running ?? []).map((id) => (
          <p key={id} className="text-xs text-muted-foreground">
            {workingLine(one ? undefined : titleOf(byId(id)))}
          </p>
        ))}
        {(check?.lost ?? []).map((each, at) => <LostLine key={at} lost={each} whose={whose(each.ids)} more={ARCHIVE_LOSES} />)}
        <ErrorLine error={error && unchecked(error)} />
      </ConfirmLines>
    </ConfirmForm>
  );
}

/** Where archive's confirm shows, mounted once by the sidebar. */
export function ArchiveAsk() {
  const now = asking.use();
  const close = () => {
    if (now) hold(now.rows, false);
    asking.set(null);
  };
  const cancel = () => {
    if (left && now?.rows.some((row) => row.id === left)) window.location.hash = `#thread/${encodeURIComponent(left)}`;
    left = null;
    close();
  };
  return (
    <Dialog open={now !== null} onOpenChange={(next) => !next && cancel()}>
      <DialogContent showCloseButton={false}>
        {now && (
          <ArchiveForm
            rows={now.rows}
            check={now.check}
            error={now.error}
            onConfirm={() => {
              archiveNow(now.rows, now.focus, now.check?.named ?? []);
              close();
            }}
            onCancel={cancel}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

/** A field that types text keeps ⌘⌫ for itself. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.tagName === "TEXTAREA" || (target.tagName === "INPUT" && (target as HTMLInputElement).type !== "checkbox"));

/** The archive keys and Esc, mounted once by the sidebar: `order` is its rows top to bottom. */
export function useArchiveKeys(order: SessionRow[], active: string | null, onHome: () => void) {
  view = { active, onHome };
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
        archiveRows(pick.length > 0 ? pick : order.filter((row) => row.id === active));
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
  });
}

/** The row menu's Archive: the picked rows when this is one of several picked, else this one. */
/** What a row's Archive takes: the pick when the row is in it, else the row. */
function useArchiveTarget(row: SessionRow) {
  const pick = usePicked();
  const several = pick.length > 1 && pick.some((each) => each.id === row.id);
  return { rows: several ? pick : [row], label: several ? `Archive (${pick.length})` : "Archive session" };
}

export function ArchiveMenuItem({ row }: { row: SessionRow }) {
  const target = useArchiveTarget(row);
  return (
    <DropdownMenuItem onClick={() => archiveRows(target.rows)}>
      <Archive />
      {target.rows.length > 1 ? target.label : "Archive"}
      <DropdownMenuShortcut>{keysOf("archive")[0]}</DropdownMenuShortcut>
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

/** The open session a hidden row was, left at once rather than when Rust is done [D198]; back to it on Cancel. */
let left: string | null = null;
export function leaveIfOpen(ids: string[]) {
  if (!view.active || !ids.includes(view.active)) return;
  left = view.active;
  view.onHome();
}

const deleting = store<ReadonlySet<string>>(new Set());
export const hideDeleting = (id: string, on: boolean) => {
  const next = new Set(deleting.get());
  if (on) next.add(id);
  else next.delete(id);
  deleting.set(next);
};

/**
 * The live rows and the archived ones. A delete under way is hidden; one that left something comes back
 * among the archived with what stayed (Rust's `lifecycle.left`) [D35].
 */
export function useArchiveSplit(rows: SessionRow[] | undefined): { live: SessionRow[] | undefined; archived: SessionRow[] } {
  const gone = deleting.use();
  const shown = rows?.filter((row) => !gone.has(row.id) && !underWay(row));
  return { live: shown?.filter((row) => !closed(row)), archived: archivedOf(shown ?? []) };
}
