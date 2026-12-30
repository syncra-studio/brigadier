import { useEffect, useMemo, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { ListColumn, ListHead, ListRow, ToList, TwoUp, useGone } from "../components/two-up";
import { useDaemonStatus } from "../daemon";
import { ArrowLeft } from "../icons";
import { runNote } from "../note/run";
import { copyNote, downloadNote, NoteFileItems } from "../note/top-bar";
import { useProjects } from "../projects/projects";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { NoteTab, setNoteTitle } from "../shell/note-tab";
import { HOME, pageOwner } from "../shell/tab-store";
import { findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { headOf, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { type NoteRow, removeNote, useNotes } from "./nav";
import { newNoteProject, notesPlace, openNote, pickNote, setStartProject } from "./route";
import { Starters } from "./starters";

/** Notes: every project's on the left, the open one on the right with its own small chat. */
export function NotesPage({ active = true }: { active?: boolean }) {
  const projects = useProjects();
  const ids = useMemo(() => (projects ? [...projects.filter((each) => !each.pending).map((each) => each.id), ""] : []), [projects]);
  const [query, setQuery] = useState("");
  const { rows, error } = useNotes(ids, "", active);
  const found = useNotes(ids, query, active);
  const { daemon } = useDaemonStatus();
  const { item, turn } = notesPlace.use();
  const pins = usePins();
  const [gone, setGone] = useGone();
  const [renaming, setRenaming] = useState<string | null>(null);
  const note = rows?.find((each) => each.id === item);
  const show = (row: NoteRow | undefined, turn: "list" | "item") => {
    if (row) setStartProject(row.id, row.project);
    notesPlace.set({ item: row?.id, turn });
  };
  // The first there is, picked once: the newest changes places as notes are written.
  const first = item === undefined ? rows?.[0] : undefined;
  useEffect(() => {
    if (first) show(first, turn);
  }, [first?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const toList = () => notesPlace.set({ item, turn: "list" });
  const fresh = () => (setQuery(""), pickNote(newNoteProject(), newId()));
  const remove = (row = note) => {
    if (!row) return show(rows?.[0], "list");
    const at = rows?.findIndex((each) => each.id === row.id) ?? -1;
    const undo = removeNote(row, Boolean(findNotePin(pins, row.project, row.id)));
    // Another's row deleted from its menu leaves the open one open.
    if (row.id === item) show(rows?.[at + 1] ?? rows?.[at - 1], "list");
    setGone({ words: `${row.title || UNTITLED_NOTE} deleted.`, undo: () => (undo(), setGone(null), pickNote(row.project, row.id)) });
  };
  const run = (row: NoteRow, args: string[]) => runNote(HOME, row.project || null, args, NotesPage).then((reply) => (reply.ok || showToast(failure(reply), { tone: "error" }), reply));
  const pin = (row: NoteRow) => void run(row, ["pin", row.id, row.pinned ? "off" : "on"]);
  const whole = (row: NoteRow, then: (content: Parameters<typeof copyNote>[0]) => void) => void run(row, ["read", row.id]).then((reply) => reply.ok && then({ ...splitHead(reply.head), body: reply.body }));
  const rename = (row: NoteRow, name: string) => {
    setRenaming(null);
    if (name.trim() !== row.name) void run(row, ["rename", row.id, name.trim()]).then((reply) => reply.ok && setNoteTitle(row.id, reply.title));
  };
  const line = (row: NoteRow) => {
    const { emoji } = splitHead(row.head);
    const title = row.title || UNTITLED_NOTE;
    if (renaming === row.id)
      return (
        <div key={row.id} className="px-2">
          <Input
            aria-label="Note name"
            autoFocus
            defaultValue={row.name}
            onFocus={(event) => event.currentTarget.select()}
            onBlur={(event) => rename(row, event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
              if (event.key === "Escape") (event.preventDefault(), setRenaming(null));
            }}
          />
        </div>
      );
    return (
      <ListRow
        key={row.id}
        name={headOf({ emoji, title })}
        line={row.preview}
        on={row.id === item}
        onOpen={() => pickNote(row.project, row.id)}
        menu={
          <NoteFileItems
            item="note-menu-item"
            pinned={row.pinned}
            sidebarPinned={Boolean(findNotePin(pins, row.project, row.id))}
            project={row.project}
            onRename={() => requestAnimationFrame(() => setRenaming(row.id))}
            onPin={() => pin(row)}
            onSidebarPin={() => toggleNotePin(row.project, row.id, title, emoji)}
            onMove={(to) => void run(row, ["move", row.id, to])}
            onCopy={() => whole(row, (content) => void copyNote(content).then((said) => showToast(said)))}
            onDownload={() => whole(row, (content) => downloadNote(content, title))}
            onDelete={() => remove(row)}
          />
        }
      />
    );
  };
  const group = (head: string, list: NoteRow[] = []) =>
    list.length > 0 && (
      <>
        <ListHead>{head}</ListHead>
        {list.map(line)}
      </>
    );
  return (
    <TwoUp
      turn={turn}
      list={
        <ListColumn
          title="Notes"
          news={NOTE_WORDS.new}
          query={query}
          gone={gone}
          onQuery={setQuery}
          onNew={fresh}
          notice={
            <>
              {(found.error ?? error) && <ErrorLine className="px-4.5 pb-2" size="sm" wrap error={(found.error ?? error)!} />}
              {!daemon && <p className="px-4.5 pb-2 text-xs text-faint-foreground">Reconnecting…</p>}
            </>
          }
        >
          {item && rows && !note && <ListRow name={NOTE_WORDS.new} line={NOTE_WORDS.asYouType} on onOpen={() => notesPlace.set({ item, turn: "item" })} />}
          {group(NOTE_WORDS.pinned, found.rows?.filter((each) => each.pinned))}
          {group(NOTE_WORDS.recent, found.rows?.filter((each) => !each.pinned))}
          {!item && !error && rows?.length === 0 && <p className="px-4.5 py-2 text-sm text-faint-foreground">{NOTE_WORDS.none}</p>}
          {query.trim() && !found.error && found.rows?.length === 0 && <p className="px-4.5 py-2 text-sm text-faint-foreground">{NOTE_WORDS.noMatch}</p>}
          {rows === null && !error && (
            <div aria-label={daemon ? "Loading notes" : "Reconnecting…"} className="flex flex-col gap-3 px-4.5 py-1">
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-3/4" />
            </div>
          )}
        </ListColumn>
      }
    >
      {item ? (
        <NoteTab
          key={item}
          owner={pageOwner("notes")}
          note={item}
          active={active}
          page={{
            back: (
              <span className="hidden @max-card-one-row/two-up:flex">
                <TooltipIconButton tooltip="Notes" size="icon-md" onClick={toList}>
                  <ArrowLeft />
                </TooltipIconButton>
              </span>
            ),
            pinned: Boolean(note?.pinned),
            onPin: note && (() => pin(note)),
            onBeside: note && (() => openNote({ project: note.project, note: note.id })),
            onOpen: (id) => pickNote(note?.project ?? newNoteProject(), id),
            onDelete: () => remove(),
          }}
        />
      ) : (
        rows?.length === 0 &&
        !error && (
          <>
            <ToList name="Notes" onClick={toList} />
            <Starters />
          </>
        )
      )}
    </TwoUp>
  );
}
