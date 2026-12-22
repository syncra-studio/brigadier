import { useCallback, useEffect, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { showToast } from "../components/toast";
import { useDaemonStatus } from "../daemon";
import { DotsHorizontal, Plus } from "../icons";
import { Pin, Unpin } from "../icons/sidebar";
import { StickyNote } from "../icons/tab";
import { EditPencil, Trash } from "../icons/thread";
import { ago } from "../panel/words";
import { deletedNotes } from "../notes/route";
import { setNoteTitle } from "../shell/note-tab";
import { dropNotePin, findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { type Listed, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { PIN_WORDS } from "../../../shared/pins";
import { DeletedLine } from "./top-bar";
import { useNoteChanges, useNoteRefresh } from "./run";
import { type daemonRun, failure } from "../session/composer";


/** Waits this long after typing before the search is asked, so each letter doesn't cost a read of every note. */
const SEARCH_AFTER_MS = 120;

/**
 * The project's notes beside the open one, as Apple Notes' and Bear's list [D913 D921]: pinned first, then the newest,
 * each with its first line; the search reads every note's whole text and shows the line it matched. A row is renamed
 * where it is (double-click, its ⋯ or File › Rename), pinned or deleted from its ⋯.
 */
export function NotesColumn({
  note,
  project,
  active = true,
  run,
  renaming,
  onRenaming,
  onOpen,
  onNew,
  onRenameOpen,
  onDeleteOpen,
}: {
  note: string;
  project: string;
  active?: boolean;
  run: typeof daemonRun;
  renaming: string | null;
  onRenaming: (id: string | null) => void;
  onOpen: (id: string) => void;
  onNew: () => void;
  onRenameOpen: (name: string) => void;
  onDeleteOpen: () => void;
}) {
  const pins = usePins();
  const [notes, setNotes] = useState<Listed[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const [deleting, setDeleting] = useState<Listed | null>(null);
  const [version, setVersion] = useState(0);
  const { daemon } = useDaemonStatus();
  useNoteChanges(useCallback(() => setVersion((n) => n + 1), []));
  useNoteRefresh(active, () => setVersion((n) => n + 1));
  useEffect(() => {
    let live = true;
    const timer = window.setTimeout(
      () =>
        void run(["list", ...(query.trim() ? ["--q", query.trim()] : [])]).then((reply) => {
          if (!live) return;
          if (reply.ok) {
            setNotes(reply.notes);
            setError(null);
          } else {
            setError(failure(reply));
          }
        }),
      query ? SEARCH_AFTER_MS : 0,
    );
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [run, query, version, daemon]);
  const shown = notes ?? [];
  const rename = (row: Listed, name: string) => {
    onRenaming(null);
    if (name.trim() === row.name) return;
    if (row.id === note) return onRenameOpen(name.trim());
    void run(["rename", row.id, name.trim()]).then((reply) => (reply.ok ? setNoteTitle(row.id, reply.title) : showToast(failure(reply), { tone: "error" })));
  };
  return (
    <aside aria-label="Notes" className="note-list-column">
      <div className="note-list-search">
        <Input
          aria-label={NOTE_WORDS.search}
          placeholder={NOTE_WORDS.search}
          value={query}
          onChange={(event) => (setQuery(event.target.value), setAt(0))}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") (event.preventDefault(), setAt((index) => (shown.length ? Math.min(index + 1, shown.length - 1) : 0)));
            if (event.key === "ArrowUp") (event.preventDefault(), setAt((index) => Math.max(index - 1, 0)));
            if (event.key === "Enter" && shown[at]) (event.preventDefault(), onOpen(shown[at].id));
          }}
        />
        <TooltipIconButton tooltip={NOTE_WORDS.new} onClick={onNew}>
          <Plus />
        </TooltipIconButton>
      </div>
      <ul aria-label="Notes" className="note-list">
        {error && (
          <li className="note-list-empty">
            <ErrorLine size="xs" error={error} wrap actions={<Button size="sm" variant="ghost" onClick={() => setVersion((n) => n + 1)}>Try again</Button>} />
          </li>
        )}
        {!error && notes && !shown.length && <li className="note-list-empty">{query ? NOTE_WORDS.noMatch : NOTE_WORDS.none}</li>}
        {shown.map((row, index) => {
          const { emoji } = splitHead(row.head);
          const title = row.title || UNTITLED_NOTE;
          return (
            <li key={row.id} className="note-list-item" data-at={index === at || undefined}>
              {renaming === row.id ? (
                <Input
                  aria-label="Note name"
                  autoFocus
                  defaultValue={row.name}
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={(event) => rename(row, event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") rename(row, event.currentTarget.value);
                    if (event.key === "Escape") (event.preventDefault(), onRenaming(null));
                  }}
                />
              ) : (
                <button type="button" tabIndex={-1} aria-current={row.id === note || undefined} className="note-list-row" onMouseEnter={() => setAt(index)} onClick={() => onOpen(row.id)} onDoubleClick={() => onRenaming(row.id)}>
                  <span className="note-list-line">
                    {emoji ? <span aria-hidden className="note-list-emoji">{emoji}</span> : <StickyNote aria-hidden className="size-icon-sm shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
                    {row.pinned && <Pin aria-label="Pinned" className="size-icon-sm shrink-0 text-muted-foreground" />}
                  </span>
                  {/* The time leads the line under the name, as Apple Notes' list, so the name keeps its room. */}
                  <span className="note-list-preview">
                    <span className="note-list-ago">{ago(row.at, Date.now())}</span>
                    {row.preview}
                  </span>
                  {row.match && <span className="note-list-match">{row.match}</span>}
                </button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger render={<TooltipIconButton tooltip="More" size="icon-sm" className="note-list-more" />}>
                  <DotsHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="note-menu" finalFocus={false}>
                  <DropdownMenuItem className="note-menu-item" onClick={() => requestAnimationFrame(() => onRenaming(row.id))}>
                    <EditPencil aria-hidden />
                    Rename
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="note-menu-item"
                    onClick={() => void run(["pin", row.id, row.pinned ? "off" : "on"]).then((reply) => !reply.ok && showToast(failure(reply), { tone: "error" }))}
                  >
                    {row.pinned ? <Unpin aria-hidden /> : <Pin aria-hidden />}
                    {row.pinned ? "Unpin" : "Pin"}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    className="note-menu-item"
                    onClick={() => toggleNotePin(project, row.id, title, emoji)}
                  >
                    {findNotePin(pins, project, row.id) ? <Unpin aria-hidden /> : <Pin aria-hidden />}
                    {findNotePin(pins, project, row.id) ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites}
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem className="note-menu-item" variant="destructive" onClick={() => setDeleting(row)}>
                    <Trash aria-hidden />
                    Delete
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={NOTE_WORDS.deleteTitle}
        description={<DeletedLine name={deleting?.title || UNTITLED_NOTE} />}
        confirm="Delete"
        destructive
        onConfirm={() => {
          const row = deleting;
          setDeleting(null);
          if (row?.id === note) onDeleteOpen();
          else if (row) void run(["delete", row.id]).then((reply) => (reply.ok ? (deletedNotes.add(row.id), dropNotePin(row.id)) : showToast(failure(reply), { tone: "error" })));
        }}
      />
    </aside>
  );
}
