import { useEffect, useState } from "react";

import { ConfirmDialog } from "../components/confirm-dialog";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { useDaemonStatus } from "../daemon";
import { StickyNote } from "../icons/tab";
import { runNote } from "../note/run";
import { copyNote, DeletedLine, downloadNote, NoteFileItems } from "../note/top-bar";
import { failure } from "../session/composer";
import { setNoteTitle } from "../shell/note-tab";
import { allTabs, closeTab, HOME } from "../shell/tab-store";
import { dropNotePin, findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import { ago } from "../../../shared/rows";
import { Group, LibraryPage, LibraryRow, NoMatch, useTick } from "./library";
import { type NoteRow, useNotes, useNotesProjects } from "./nav";
import { deletedNotes, newNote, openNote, showsNotes } from "./route";
import { Starters } from "./starters";

/** The full-page Notes tab: search, project filter, New note, and Pinned / Recents rows. */
export function NotesPage({ active = true }: { active?: boolean }) {
  const { project, setPicked, ids } = useNotesProjects();
  const [query, setQuery] = useState("");
  const { rows, error } = useNotes(ids, query, active);
  const { daemon } = useDaemonStatus();
  const now = useTick();
  const pins = usePins();
  // While it's in sight, a new note goes to the project it shows.
  useEffect(() => (active ? showsNotes(project) : undefined), [project, active]);
  const group = (title: string, list: NoteRow[]) => list.length > 0 && <Group title={title}>{list.map((each) => <NoteLine key={`${each.project}/${each.id}`} note={each} now={now} pins={pins} />)}</Group>;
  return (
    <LibraryPage
      slot="notes-path"
      title="Notes"
      make={NOTE_WORDS.new}
      onMake={newNote}
      search={NOTE_WORDS.search}
      query={query}
      onQuery={setQuery}
      project={project}
      onProject={setPicked}
      notice={
        <>
          {error && <ErrorLine className="px-6 pb-2" size="sm" wrap error={error} />}
          {!daemon && <p className="px-6 pb-2 text-xs text-faint-foreground">Reconnecting…</p>}
        </>
      }
    >
      {rows === null ? (
        <div aria-label={daemon ? "Loading notes" : "Reconnecting…"} className="flex flex-col gap-3 px-2 py-1">
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-3/4" />
        </div>
      ) : rows.length > 0 ? (
        <>
          {group(NOTE_WORDS.pinned, rows.filter((each) => each.pinned))}
          {group(NOTE_WORDS.recents, rows.filter((each) => !each.pinned))}
        </>
      ) : error ? null : query ? (
        <NoMatch words={NOTE_WORDS.noMatch} />
      ) : (
        <Starters project={project} />
      )}
    </LibraryPage>
  );
}

function NoteLine({ note, now, pins }: { note: NoteRow; now: number; pins: ReturnType<typeof usePins> }) {
  const [deleting, setDeleting] = useState(false);
  const { emoji } = splitHead(note.head);
  const title = note.title || UNTITLED_NOTE;
  const run = (args: string[]) => runNote(HOME, note.project || null, args, NoteLine).then((reply) => (reply.ok || showToast(failure(reply), { tone: "error" }), reply));
  const whole = (then: (content: { emoji: string | null; title: string; body: string }) => void) => void run(["read", note.id]).then((reply) => reply.ok && then({ ...splitHead(reply.head), body: reply.body }));
  const remove = () =>
    void run(["delete", note.id]).then((reply) => {
      if (!reply.ok) return;
      deletedNotes.add(note.id);
      dropNotePin(note.id);
      for (const { owner, tab } of allTabs()) if (tab.kind === "note" && tab.target === note.id) closeTab(owner, tab.id);
    });
  return (
    <LibraryRow
      mark={emoji ?? <StickyNote className="text-quiet-foreground" />}
      name={title}
      typed={note.name || title}
      label="Note name"
      line={note.preview}
      project={note.project}
      end={ago(note.at, now)}
      onOpen={() => openNote({ project: note.project, note: note.id })}
      onRename={(name) => void run(["rename", note.id, name]).then((reply) => reply.ok && setNoteTitle(note.id, reply.title))}
      items={(rename) => (
        <NoteFileItems
          pinned={note.pinned}
          sidebarPinned={Boolean(findNotePin(pins, note.project, note.id))}
          onRename={rename}
          onPin={() => void run(["pin", note.id, note.pinned ? "off" : "on"])}
          onSidebarPin={() => toggleNotePin(note.project, note.id, title, emoji)}
          project={note.project}
          onMove={(to) => void run(["move", note.id, to])}
          onCopy={() => whole((content) => void copyNote(content).then((said) => showToast(said)))}
          onDownload={() => whole((content) => downloadNote(content, title))}
          onDelete={() => setDeleting(true)}
        />
      )}
    >
      <ConfirmDialog open={deleting} onOpenChange={setDeleting} title={NOTE_WORDS.deleteTitle} description={<DeletedLine name={title} />} confirm="Delete" destructive onConfirm={() => (setDeleting(false), remove())} />
    </LibraryRow>
  );
}
