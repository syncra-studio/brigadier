import { useEffect, useMemo, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { ListColumn, ListHead, ListRow, ToList, TwoUp, useGone } from "../components/two-up";
import { useDaemonStatus } from "../daemon";
import { ArrowLeft } from "../icons";
import { runNote } from "../note/run";
import { useProjects } from "../projects/projects";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { NoteTab } from "../shell/note-tab";
import { HOME } from "../shell/tab-store";
import { findNotePin, usePins } from "../sidebar/pins";
import { headOf, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { type NoteRow, removeNote, useNotes } from "./nav";
import { newNoteProject, notesPlace, openNote, pickNote, setStartProject } from "./route";
import { Starters } from "./starters";

/** Notes: every project's on the left, the open one on the right with its own small chat. */
export function NotesPage({ owner, active = true }: { owner: string; active?: boolean }) {
  const projects = useProjects();
  const ids = useMemo(() => (projects ? [...projects.filter((each) => !each.pending).map((each) => each.id), ""] : []), [projects]);
  const [query, setQuery] = useState("");
  const { rows, error } = useNotes(ids, "", active);
  const found = useNotes(ids, query, active);
  const { daemon } = useDaemonStatus();
  const { item, turn } = notesPlace.use();
  const pins = usePins();
  const [gone, setGone] = useGone();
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
  const remove = () => {
    if (!note) return show(rows?.[0], "list");
    const at = rows!.indexOf(note);
    const undo = removeNote(note, Boolean(findNotePin(pins, note.project, note.id)));
    show(rows![at + 1] ?? rows![at - 1], "list");
    setGone({ words: `${note.title || UNTITLED_NOTE} deleted.`, undo: () => (undo(), setGone(null), pickNote(note.project, note.id)) });
  };
  const pin = (row: NoteRow) => void runNote(HOME, row.project || null, ["pin", row.id, row.pinned ? "off" : "on"], NotesPage).then((reply) => reply.ok || showToast(failure(reply), { tone: "error" }));
  const group = (head: string, list: NoteRow[] = []) =>
    list.length > 0 && (
      <>
        <ListHead>{head}</ListHead>
        {list.map((each) => (
          <ListRow key={each.id} name={headOf({ emoji: splitHead(each.head).emoji, title: each.title || UNTITLED_NOTE })} line={each.preview} on={each.id === item} onOpen={() => pickNote(each.project, each.id)} />
        ))}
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
          owner={owner}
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
            onDelete: remove,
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
