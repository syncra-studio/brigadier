import type { LexicalEditor } from "lexical";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { useDaemonStatus, useRow } from "../daemon";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { NoteWithChat } from "../note/chat";
import { NotesColumn } from "../note/list";
import { runNote, useNoteChanges, useNotesProject } from "../note/run";
import { NoteEditor, exportNote, focusNoteStart } from "../note/editor";
import { NoteOfEditor, noteDrop } from "../note/image";
import { EmojiButton, NoteTopBar } from "../note/top-bar";
import { dropNotePin, findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { headOf, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import "../note/page.css";
import { ALL, deletedNotes, openNote, pickOf, setPick } from "../notes/route";
import { Path } from "./path-bar";
import { CHAT, closeTab, HOME, openTab, replaceTab, selectTab } from "./tab-store";
import { quoted } from "../note/tools";
import { putBack } from "../session/side";
import type { Chip } from "../components/composer/draft";

/** How long typing rests before an edit is kept, as the old app's. */
const KEEP_AFTER_MS = 500;

// Each note's name and emoji as Rust last gave them, by id, for its tabs and sidebar pins [D244 D913].
const titles = new Map<string, string>();
const emojis = new Map<string, string | null>();
const listeners = new Set<() => void>();
export function setNoteTitle(note: string, title: string): void {
  titles.set(note, title);
  for (const listener of listeners) listener();
}
function setNoteEmoji(note: string, emoji: string | null): void {
  emojis.set(note, emoji);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener));
export const useNoteTitle = (note: string) => useSyncExternalStore(subscribe, () => titles.get(note)) || UNTITLED_NOTE;
export const useKnownNoteTitle = (note: string) => useSyncExternalStore(subscribe, () => (note ? titles.get(note) : undefined));
export const useNoteEmoji = (note: string) => useSyncExternalStore(subscribe, () => (note ? (emojis.get(note) ?? null) : null));
// The notes read in this run: at a note's first, no undo holds an image it left out.
const opened = new Set<string>();
// Whether the notes column shows, the same in every note tab.
let listing = false;

/** A note as Rust keeps it: its `# ` line as an emoji and a title, its body, and the revision read. */
type Content = { emoji: string | null; title: string; body: string };
type Read = Content & { revision: string; chat: string | null; project: string };
const readOf = (reply: Record<string, any>): Read => ({ ...splitHead(reply.head), body: reply.body, revision: reply.revision, chat: reply.chat ?? null, project: reply.project ?? "" });

/** On the Notes page, no tab: what takes a tab's moves, the sidebar its notes column [D913]. */
type NotePage = { open: (note: string, project?: string) => void; gone: () => void; hold: (leave: (go: () => void) => void) => () => void; own: (actions: { content: () => Content; move: (to: string) => void; remove: () => Promise<string | null> }) => () => void };

/**
 * A project's note as the old app's page in a tab: its emoji over its body, named by its first line until renamed
 * [D913], the project's notes in a column beside it, rich text kept by Rust as
 * Markdown once typing rests, and a side chat beside it that can write it [D244, D281]. What the chat writes shows
 * at once; typing it would overwrite is asked about, as the old app's conflict banner did.
 */
export function NoteTab({ owner, note, tabId, active, page }: { owner: string; note: string; tabId: string; active: boolean; page?: NotePage }) {
  const { daemon } = useDaemonStatus();
  const offline = daemon === null;
  const homeProject = useNotesProject(owner);
  const ownerRow = useRow(owner === HOME ? undefined : owner);
  const ownProject = owner === HOME ? (homeProject ?? "") : (ownerRow?.project ?? "");
  const ownRef = useRef(ownProject);
  ownRef.current = ownProject;
  const pins = usePins();
  const [self] = useState(() => ({}));
  // A tab's note out of its owner's project (moved, or found there): its column, chats and commands go there, so
  // what's typed after it was emptied is written there, not back in the owner's. null: the owner's own.
  const [movedTo, setMovedTo] = useState<string | null>(null);
  // Where this note's commands go from now on, for what's typed while it moves; null: the owner's.
  const at = useRef<string | null>(null);
  const run = useCallback(
    (args: string[]) => (at.current === null ? runNote(owner, homeProject, args, self) : runNote(HOME, at.current || null, args, self)),
    // `movedTo`: what lists by it (the column, the chats) reads again from where the note is.
    [owner, homeProject, self, movedTo], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const aim = (project: string, shown = true) => {
    const away = page || project !== ownRef.current ? project : null;
    at.current = away;
    if (shown && !page) setMovedTo(away);
  };
  // Moves not answered yet, and the project the note was last known in, to fall back to.
  const moving = useRef(0);
  const moves = useRef(0);
  const known = useRef<string | null>(null);
  // Changed in another view: read again, as when its chat writes it [D922].
  const [changed, setChanged] = useState(0);
  const [retry, setRetry] = useState(0);
  useNoteChanges(useCallback((id: string) => id === note && setChanged((n) => n + 1), [note]), self);
  const [listed, setList] = useState(listing);
  const list = !page && listed;
  const title = useNoteTitle(note);
  const own = useMemo(() => ({ note, run }), [note, run]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState(false);
  const [read, setRead] = useState<Read | { error: string } | null>(null);
  // Bumped to load content that changed outside the editor.
  const [version, setVersion] = useState(0);
  const [content, setContent] = useState<Content>({ emoji: null, title: "", body: "" });
  const [conflict, setConflict] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Whether an edit made here was kept.
  const [saved, setSaved] = useState(false);
  const [resolving, setResolving] = useState(false);
  const base = useRef<string | null>(null);
  // `bodyDirty`: editor has keystrokes not yet serialized to Markdown; `pending`: queued write; `inFlight`: write on the wire.
  const bodyDirty = useRef(false);
  const pending = useRef<Content | null>(null);
  const inFlight = useRef<Content | null>(null);
  const savingRef = useRef(false);
  const deletingRef = useRef(false);
  const writeGen = useRef(0);
  const writtenRevs = useRef<Set<string>>(new Set());
  const latest = useRef(content);
  latest.current = content;
  const writes = useRef(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const editor = useRef<LexicalEditor | null>(null);
  const titleInput = useRef<HTMLInputElement | null>(null);
  const take = useCallback((next: Read) => {
    base.current = next.revision;
    bodyDirty.current = false;
    latest.current = { emoji: next.emoji, title: next.title, body: next.body };
    setNoteEmoji(note, next.emoji);
    setContent({ emoji: next.emoji, title: next.title, body: next.body });
    setVersion((n) => n + 1);
  }, [note]);
  // Serializes Lexical body lazily when saving, flushing, changing title/emoji, or copying/downloading.
  const flushBody = useCallback((): Content => {
    if (bodyDirty.current && editor.current) {
      bodyDirty.current = false;
      const body = exportNote(editor.current);
      if (body !== null && body !== latest.current.body) {
        const now = { ...latest.current, body };
        latest.current = now;
        pending.current = now;
        setContent(now);
        return now;
      }
    }
    return latest.current;
  }, []);
  // Read as the tab shows, when daemon reconnects after error, and whenever its chat moves.
  const chatMoved = useRow((read && "chat" in read ? read.chat : null) ?? undefined)?.updated;
  useEffect(() => {
    if (!active && read !== null && !("error" in read)) return;
    let live = true;
    const gen = writeGen.current;
    const first = !opened.has(note);
    opened.add(note);
    void run(["read", note, ...(first ? ["--first"] : [])]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setRead((was) => (was && "revision" in was ? was : { error: failure(reply) }));
      setNoteTitle(note, reply.title);
      const next = readOf(reply);
      if (moving.current === 0) {
        known.current = next.project;
        if (!page && (owner === HOME || ownerRow)) aim(next.project);
      }
      setRead((was) => (moving.current > 0 && was && "revision" in was ? { ...next, project: was.project } : next));
      if (base.current === null) return take(next);
      if (next.revision === base.current || writtenRevs.current.has(next.revision)) return;
      // Ignore stale reads that overlapped an in-flight or just-completed write.
      if (gen !== writeGen.current || savingRef.current || inFlight.current !== null) return;
      if (bodyDirty.current || pending.current !== null) setConflict(next);
      else take(next);
    });
    return () => {
      live = false;
    };
    // `read` only says whether it was read yet or errored.
  }, [owner, note, active, chatMoved, changed, retry, daemon, take, run]); // eslint-disable-line react-hooks/exhaustive-deps
  // One write after another, each on the revision the last left, so nothing is ever overwritten unseen.
  const keep = useCallback(() => {
    window.clearTimeout(timer.current);
    if (deletingRef.current) return;
    flushBody();
    const next = pending.current;
    if (next === null) return;
    pending.current = null;
    writeGen.current += 1;
    writes.current = writes.current.then(() => {
      savingRef.current = true;
      inFlight.current = next;
      return run(["write", note, headOf(next), next.body, ...(base.current === null ? [] : ["--base", base.current])])
        .then((reply) => {
          savingRef.current = false;
          inFlight.current = null;
          writeGen.current += 1;
          if (reply.ok) {
            base.current = reply.revision;
            writtenRevs.current.add(reply.revision);
            if (writtenRevs.current.size > 16) {
              const oldest = writtenRevs.current.values().next().value;
              if (oldest !== undefined) writtenRevs.current.delete(oldest);
            }
            setNoteTitle(note, reply.title);
            setSaved(true);
            return setError(null);
          }
          // Not kept: it goes with the next edit, unless a newer one went meanwhile.
          if (latest.current === next) pending.current ??= next;
          if (reply.conflict) return setConflict(readOf(reply));
          setError(String(reply.error ?? "Couldn't keep this edit."));
        })
        .catch((err) => {
          savingRef.current = false;
          inFlight.current = null;
          writeGen.current += 1;
          if (latest.current === next) pending.current ??= next;
          setError(String(err));
        });
    });
  }, [flushBody, note, run]);
  // Leaving the tab keeps the edit at once.
  useEffect(() => {
    if (!active) keep();
  }, [active, keep]);
  useEffect(() => keep, [keep]);
  // Another note, or the Notes page, opens once this one's edit is kept: one not kept stays here with its banner.
  const leave = useCallback((go: () => void) => (keep(), void writes.current.then(() => !bodyDirty.current && pending.current === null && !savingRef.current && go())), [keep]);
  const hold = page?.hold;
  useEffect(() => hold?.(leave), [hold, leave]);
  // A new note starts in its text: its first line names it [D913].
  const fresh = read !== null && "revision" in read && !read.title && !read.body;
  useEffect(() => {
    if (active && fresh && editor.current) focusNoteStart(editor.current);
  }, [active, fresh]);

  const remove = () => {
    window.clearTimeout(timer.current);
    deletingRef.current = true;
    return run(["delete", note]).then((reply) => {
      if (!reply.ok) {
        deletingRef.current = false;
        return failure(reply);
      }
      pending.current = null;
      bodyDirty.current = false;
      // Gone from any place it's open, so Back never brings it back blank.
      deletedNotes.add(note);
      dropNotePin(note);
      if (page) page.gone();
      else closeTab(owner, tabId);
      return null;
    });
  };
  // Shown in its new project at once, after its last edit is kept; back in its old one if Rust can't.
  // Moved again before Rust answered, each goes in turn and only the last shows its end.
  const move = (to: string) => {
    const from = read && "revision" in read ? read.project : to;
    if (to === from) return;
    const show = (project: string) => setRead((was) => (was && "revision" in was ? { ...was, project } : was));
    const mine = ++moves.current;
    moving.current += 1;
    keep();
    show(to);
    writes.current = writes.current
      .then(() => {
        const moved = run(["move", note, to]);
        aim(to, false);
        return moved;
      })
      .catch((err: unknown) => ({ ok: false, error: String(err) }))
      .then((reply) => {
        moving.current -= 1;
        if (reply.ok) known.current = to;
        else showToast(failure(reply), { tone: "error" });
        const now = known.current ?? from;
        aim(now, false);
        if (mine !== moves.current) return;
        show(now);
        aim(now);
        page?.open(note, now);
      });
  };
  // The page's sidebar row of this note copies, moves and deletes it as its File menu does, once it's read.
  const sidebar = read && "revision" in read ? page?.own : undefined;
  useEffect(() => sidebar?.({ content: flushBody, move, remove }));

  if (read === null) return <div aria-busy className="flex-1" />;
  if ("error" in read) {
    return (
      <ErrorLine
        size="sm"
        error={read.error}
        className="m-auto"
        actions={<Button size="sm" variant="ghost" onClick={() => (setRead(null), setRetry((n) => n + 1))}>Try again</Button>}
      />
    );
  }
  const change = (next: Partial<Content>) => {
    const baseContent = flushBody();
    const now = { ...baseContent, ...next };
    if ("emoji" in next) setNoteEmoji(note, now.emoji);
    setContent(now);
    latest.current = pending.current = now;
    writeGen.current += 1;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(keep, KEEP_AFTER_MS);
  };
  const markBodyDirty = () => {
    bodyDirty.current = true;
    writeGen.current += 1;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(keep, KEEP_AFTER_MS);
  };
  const keepMine = () => {
    if (!conflict) return;
    const current = flushBody();
    base.current = conflict.revision;
    pending.current = current;
    setConflict(null);
    keep();
  };
  const useTheirs = () => {
    if (!conflict) return;
    pending.current = null;
    bodyDirty.current = false;
    take(conflict);
    setConflict(null);
  };
  const keepBoth = async () => {
    if (!conflict || resolving) return;
    setResolving(true);
    const current = flushBody();
    const copy = newId();
    const mine = { ...current, title: current.title ? `${current.title} (copy)` : "" };
    const reply = await run(["write", copy, headOf(mine), mine.body, "--from", note]);
    setResolving(false);
    if (!reply.ok) {
      setError(failure(reply));
      return;
    }
    setError(null);
    useTheirs();
    if (page) page.open(copy);
    else openTab(owner, "note", copy);
  };
  const showList = (on: boolean) => ((listing = on), setList(on));
  const startInlineRename = () => {
    setEditingTitle(true);
    requestAnimationFrame(() => {
      titleInput.current?.focus();
      titleInput.current?.select();
    });
  };
  // A note picked or made in the column takes this tab's place, as Apple Notes' list does.
  const show = (id: string) => leave(() => (page ? page.open(id) : replaceTab(owner, tabId, "note", id)));
  const showInNotes = () =>
    leave(() => {
      // Another project picked there would leave it out of the list.
      if (pickOf() !== JSON.stringify(read.project)) setPick(ALL);
      openNote({ project: read.project, note });
    });
  return (
    <NoteWithChat owner={owner} at={movedTo} note={note} active={active} chat={read && "revision" in read ? read.chat : null} offline={offline} onChat={(chat) => setRead((was) => (was && "revision" in was ? { ...was, chat } : was))}>
      {(ask) => (
      <div className="flex min-h-0 flex-1">
        {list && (
          <NotesColumn
            note={note}
            project={movedTo ?? ownProject}
            run={run}
            renaming={renaming}
            onRenaming={setRenaming}
            onOpen={show}
            onNew={() => show(newId())}
            onRenameOpen={(title) => change({ title })}
            onDeleteOpen={() => void remove()}
          />
        )}
        <div data-slot="note-tab" className="note-tab">
          <NoteTopBar
            path={page ? undefined : <Path parts={[{ label: "Notes", onClick: showInNotes }, { label: title }]} />}
            saved={saved && !error && !conflict && Boolean(headOf(content) || content.body)}
            content={content}
            getContent={flushBody}
            name={title}
            listing={list}
            editor={() => editor.current}
            sidebarPinned={Boolean(findNotePin(pins, read.project, note))}
            onSidebarPin={() => toggleNotePin(read.project, note, title, content.emoji)}
            project={read.project}
            active={active}
            // In a session's tab, one not written yet is only its project's: no file to move.
            onMove={page || content.title || content.body ? move : undefined}
            onList={page ? undefined : () => showList(!list)}
            onRename={list ? () => setRenaming(note) : startInlineRename}
            onDelete={remove}
          />
          {conflict && (
            <Banner text={NOTE_WORDS.conflict}>
              <Button size="sm" variant="ghost" disabled={resolving} onClick={keepMine}>{NOTE_WORDS.mine}</Button>
              <Button size="sm" variant="ghost" disabled={resolving} onClick={useTheirs}>{NOTE_WORDS.theirs}</Button>
              <Button size="sm" variant="ghost" disabled={resolving} onClick={() => void keepBoth()}>{NOTE_WORDS.both}</Button>
            </Banner>
          )}
          {error && (
            <Banner tone="error" text={NOTE_WORDS.unsaved(error)}>
              {!conflict && <Button size="sm" variant="ghost" onClick={() => ((pending.current ??= flushBody()), keep())}>Try again</Button>}
            </Banner>
          )}
          <div className="note-scroll" data-dotted={!page || undefined} {...noteDrop(editor)}>
            <div className="note-column">
              <div className="note-heading">
                <EmojiButton emoji={content.emoji} onChange={(emoji) => change({ emoji })} />
                {(content.title || editingTitle) && (
                  <input
                    ref={titleInput}
                    aria-label="Note title"
                    placeholder={title}
                    value={content.title}
                    onChange={(event) => change({ title: event.target.value.replace(/[\r\n]+/g, " ") })}
                    onBlur={() => setEditingTitle(false)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        setEditingTitle(false);
                        if (editor.current) focusNoteStart(editor.current);
                      }
                      if (event.key === "Escape") {
                        event.preventDefault();
                        setEditingTitle(false);
                        editor.current?.focus();
                      }
                    }}
                    className="note-title-input"
                  />
                )}
              </div>
              <NoteOfEditor value={own}>
              <NoteEditor
                key={version}
                body={content.body}
                label={title}
                active={active}
                placeholder={page ? undefined : "Jot something down…"}
                editorRef={editor}
                onDirty={markBodyDirty}
                // The note's own chat has the note already; the session's gets its chip with the quote [D913 D921].
                onSend={(text, to) => {
                  if (to === "note") return ask({ parts: [`${quoted(text)}\n`], attachmentIds: [] });
                  const chip: Chip = { kind: "mention", type: "note", id: note, label: content.emoji ? `${content.emoji} ${title}` : title };
                  putBack(owner, "", true, { parts: [chip, `\n${quoted(text)}\n`], attachmentIds: [] });
                  selectTab(owner, CHAT);
                  // Home's chat, where the quote went, is off the Notes page.
                  if (page) window.location.hash = "";
                }}
              />
              </NoteOfEditor>
            </div>
          </div>
        </div>
      </div>
      )}
    </NoteWithChat>
  );
}

/** A line over the note: what happened, and what can be done about it. */
function Banner({ text, tone = "warning", children }: { text: string; tone?: "warning" | "error"; children: React.ReactNode }) {
  return (
    <div role={tone === "error" ? "alert" : "status"} data-tone={tone} className={`mx-auto flex w-full max-w-184 shrink-0 items-center gap-2 rounded-alert px-3 py-1.5 text-label ${tone === "error" ? "bg-destructive-wash" : "bg-warning-wash"}`}>
      <span className="min-w-0 flex-1">{text}</span>
      {children}
    </div>
  );
}
