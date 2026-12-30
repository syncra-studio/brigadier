import type { EditorState, LexicalEditor } from "lexical";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { useDaemonStatus, useRow } from "../daemon";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { NoteWithChat } from "../note/chat";
import { NotesColumn } from "../note/list";
import { keepCaretClear, setNoteEmoji, setNoteProject, setNoteTitle, useKnownNoteTitle, useNoteEmoji, useNoteProject, useNoteTitle } from "../note/meta";
import { runNote, useNoteChanges, useNoteRefresh, useNotesProject } from "../note/run";
import { NoteEditor, exportNote, exportNoteState, focusNoteStart } from "../note/editor";
import { NoteOfEditor, noteDrop } from "../note/image";
import { EmojiButton, NoteTopBar } from "../note/top-bar";
import { dropNotePin, findNotePin, toggleNotePin, usePins } from "../sidebar/pins";
import { headOf, NOTE_WORDS, splitHead } from "../../../shared/notes";
import "../note/page.css";
import { deletedNotes, keepFirst, openNotes, peekStartProject, setStartProject } from "../notes/route";
import { Path } from "./path-bar";
import { CHAT, closeTab, HOME, isHome, openTab, replaceTab, selectTab } from "./tab-store";
import { quoted } from "../../../shared/chips";
import { putBack } from "../session/side";
import type { Chip } from "../components/composer/draft";

export { setNoteTitle, useKnownNoteTitle, useNoteEmoji, useNoteProject, useNoteTitle };

/** How long typing rests before an edit is kept, as the old app's. */
const KEEP_AFTER_MS = 500;
// The notes read in this run: at a note's first, no undo holds an image it left out.
const opened = new Set<string>();
// Whether the notes column shows, the same in every note tab.
let listing = false;

/** A note as Rust keeps it: its `# ` line as an emoji and a title, its body, and the revision read. */
type Content = { emoji: string | null; title: string; body: string };
type Read = Content & { revision: string; chat: string | null; project: string };
const readOf = (reply: Record<string, any>): Read => ({ ...splitHead(reply.head), body: reply.body, revision: reply.revision, chat: reply.chat ?? null, project: reply.project ?? "" });

/** What the Notes page does for the note it has open, its list beside it. */
export type NoteOnPage = NonNullable<Parameters<typeof NoteTopBar>[0]["page"]> & { onOpen: (note: string) => void; onDelete: () => void };

/**
 * A project's note as a full-page tab: its emoji over its body, named by its first line until renamed [D913],
 * rich text kept by Rust as Markdown once typing rests, and a floating minichat at the bottom centre that can read
 * and write it [D244, D281]. External edits show at once when clean, or via the conflict banner when unsaved edits exist.
 */
export function NoteTab({ owner, note, tabId = "", active, page }: { owner: string; note: string; tabId?: string; active: boolean; page?: NoteOnPage }) {
  const { daemon } = useDaemonStatus();
  const offline = daemon === null;
  const homeProject = useNotesProject(owner);
  const ownerRow = useRow(isHome(owner) ? undefined : owner);
  const ownProject = isHome(owner) ? (homeProject ?? "") : (ownerRow?.project ?? "");
  const ownRef = useRef(ownProject);
  ownRef.current = ownProject;
  const pins = usePins();
  const [self] = useState(() => ({}));
  // A tab's note started or moved outside its owner's project: commands go there so typing writes in the right folder.
  const initialStart = useMemo(() => peekStartProject(note), [note]);
  const initialAway = initialStart !== undefined && initialStart !== ownProject ? initialStart : null;
  const [movedTo, setMovedTo] = useState<string | null>(initialAway);
  const at = useRef<string | null>(initialAway);
  const run = useCallback(
    (args: string[]) => (at.current === null ? runNote(owner, homeProject, args, self) : runNote(HOME, at.current || null, args, self)),
    // `movedTo`: what lists by it (the column, the chats) reads again from where the note is.
    [owner, homeProject, self, movedTo], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const aim = (project: string, shown = true) => {
    const away = project !== ownRef.current ? project : null;
    at.current = away;
    if (shown) setMovedTo(away);
  };
  // Moves not answered yet, and the project the note was last known in, to fall back to.
  const moving = useRef(0);
  const moves = useRef(0);
  const known = useRef<string | null>(initialStart ?? null);
  // Changed in another view, by an agent turn, or on window focus: read again [D922].
  const [changed, setChanged] = useState(0);
  const [retry, setRetry] = useState(0);
  useNoteChanges(useCallback((id: string) => id === note && setChanged((n) => n + 1), [note]), self);
  useNoteRefresh(active, () => setChanged((n) => n + 1));
  const [listed, setList] = useState(listing);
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
  // `bodyDirty`: editor has keystrokes not yet serialized; `dirtyState` survives unmount so closing a tab never loses them.
  const bodyDirty = useRef(false);
  const dirtyState = useRef<EditorState | null>(null);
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
  const scroller = useRef<HTMLDivElement | null>(null);
  const titleInput = useRef<HTMLInputElement | null>(null);
  const take = useCallback((next: Read) => {
    base.current = next.revision;
    bodyDirty.current = false;
    dirtyState.current = null;
    latest.current = { emoji: next.emoji, title: next.title, body: next.body };
    setNoteEmoji(note, next.emoji);
    setNoteProject(note, next.project);
    setContent({ emoji: next.emoji, title: next.title, body: next.body });
    setVersion((n) => n + 1);
  }, [note]);
  // Serializes Lexical body lazily when saving, flushing, changing title/emoji, or copying/downloading.
  const flushBody = useCallback((): Content => {
    if (bodyDirty.current) {
      bodyDirty.current = false;
      const body = exportNoteState(dirtyState.current) ?? exportNote(editor.current);
      dirtyState.current = null;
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
  // Read as the tab shows, when daemon reconnects after error, on focus/turn end, and whenever its chat moves.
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
        setNoteProject(note, next.project);
        if (isHome(owner) || ownerRow) aim(next.project);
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
  // Leaving the tab, closing it, or closing the window keeps any unsaved edit at once.
  useEffect(() => {
    if (!active) keep();
  }, [active, keep]);
  useEffect(() => {
    const flush = () => keep();
    window.addEventListener("pagehide", flush);
    window.addEventListener("beforeunload", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      window.removeEventListener("beforeunload", flush);
      keep();
    };
  }, [keep]);
  // Keep the line being typed above the floating minichat as the caret moves.
  useEffect(() => {
    if (!active) return;
    const onSelection = () => keepCaretClear(scroller.current, editor.current?.getRootElement() ?? null);
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  }, [active]);
  // Another note or the Notes list opens once this one's edit is kept: one not kept stays here with its banner.
  const leave = useCallback((go: () => void) => (keep(), void writes.current.then(() => !bodyDirty.current && pending.current === null && !savingRef.current && go())), [keep]);
  const paged = page !== undefined;
  useEffect(() => (paged ? keepFirst(leave) : undefined), [paged, leave]);
  // A new note starts with the cursor ready: its first line names it [D913].
  const fresh = read !== null && "revision" in read && !read.title && !read.body;
  useEffect(() => {
    if (!active || !fresh) return;
    const frame = requestAnimationFrame(() => editor.current && focusNoteStart(editor.current));
    return () => cancelAnimationFrame(frame);
  }, [active, fresh]);

  const remove = () => {
    if (page) return page.onDelete(), Promise.resolve(null);
    window.clearTimeout(timer.current);
    deletingRef.current = true;
    return run(["delete", note]).then((reply) => {
      if (!reply.ok) {
        deletingRef.current = false;
        return failure(reply);
      }
      pending.current = null;
      bodyDirty.current = false;
      dirtyState.current = null;
      // Gone from any place it's open, so Back never brings it back blank.
      deletedNotes.add(note);
      dropNotePin(note);
      closeTab(owner, tabId);
      return null;
    });
  };
  // Shown in its new project at once, after its last edit is kept; back in its old one if Rust can't.
  // For an empty note not yet written to disk, simply retarget where its first write will land.
  const move = (to: string) => {
    const from = read && "revision" in read ? read.project : to;
    if (to === from) return;
    const show = (project: string) => {
      setNoteProject(note, project);
      setRead((was) => (was && "revision" in was ? { ...was, project } : was));
    };
    const unwritten = !saved && read && "revision" in read && !read.title && !read.body && !latest.current.title && !latest.current.body && !bodyDirty.current && !pending.current && !inFlight.current;
    if (unwritten) {
      setStartProject(note, to);
      known.current = to;
      aim(to);
      show(to);
      return;
    }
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
        if (reply.ok) {
          known.current = to;
          setStartProject(note, to);
        } else showToast(failure(reply), { tone: "error" });
        const now = known.current ?? from;
        aim(now, false);
        if (mine !== moves.current) return;
        show(now);
        aim(now);
      });
  };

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
  const markBodyDirty = (state: EditorState) => {
    bodyDirty.current = true;
    dirtyState.current = state;
    writeGen.current += 1;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(keep, KEEP_AFTER_MS);
    requestAnimationFrame(() => keepCaretClear(scroller.current, editor.current?.getRootElement() ?? null));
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
    dirtyState.current = null;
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
    if (page) page.onOpen(copy);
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
  const show = (id: string) => leave(() => replaceTab(owner, tabId, "note", id));
  const showInNotes = () => leave(() => openNotes());
  return (
    <NoteWithChat owner={owner} at={movedTo} note={note} active={active} chat={read && "revision" in read ? read.chat : null} offline={offline} onChat={(chat) => setRead((was) => (was && "revision" in was ? { ...was, chat } : was))}>
      {(ask) => (
      <div className="flex min-h-0 flex-1">
        {listed && !page && (
          <NotesColumn
            note={note}
            project={movedTo ?? ownProject}
            active={active}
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
            path={<Path parts={[{ label: "Notes", onClick: page ? undefined : showInNotes }, { label: title }]} />}
            saved={saved && !error && !conflict && Boolean(headOf(content) || content.body)}
            content={content}
            getContent={flushBody}
            name={title}
            listing={listed}
            page={page}
            editor={() => editor.current}
            sidebarPinned={Boolean(findNotePin(pins, read.project, note))}
            onSidebarPin={() => toggleNotePin(read.project, note, title, content.emoji)}
            project={read.project}
            active={active}
            onMove={move}
            onList={page ? undefined : () => showList(!listed)}
            onRename={listed && !page ? () => setRenaming(note) : startInlineRename}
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
          <div ref={scroller} className="note-scroll" data-dotted="" {...noteDrop(editor)}>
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
                placeholder="Jot something down…"
                editorRef={editor}
                onDirty={markBodyDirty}
                // The note's own chat has the note already; the session's gets its chip with the quote [D913 D921].
                onSend={(text, to) => {
                  if (to === "note") return ask({ parts: [`${quoted(text)}\n`], attachmentIds: [] });
                  const chip: Chip = { kind: "mention", type: "note", id: note, label: content.emoji ? `${content.emoji} ${title}` : title };
                  putBack(owner, "", true, { parts: [chip, `\n${quoted(text)}\n`], attachmentIds: [] });
                  selectTab(owner, CHAT);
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
