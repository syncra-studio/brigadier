import type { EditorState, LexicalEditor } from "lexical";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { showToast } from "../components/toast";
import { useDaemonStatus, useRow } from "../daemon";
import { failure } from "../session/composer";
import { HOME_DRAFT } from "../session/draft";
import { newId } from "../session/store";
import { NoteWithChat } from "../note/chat";
import { keepCaretClear, setNoteEmoji, setNoteProject, setNoteTitle, useKnownNoteTitle, useNoteEmoji, useNoteProject, useNoteTitle } from "../note/meta";
import { runNote, useNoteChanges, useNoteRefresh, useNotesProject } from "../note/run";
import { NoteEditor, exportNote, exportNoteState, focusNoteStart } from "../note/editor";
import { NoteOfEditor, noteDrop } from "../note/image";
import { EmojiButton, NoteTopBar } from "../note/top-bar";
import { headOf, NOTE_WORDS, splitHead } from "../../../shared/notes";
import "../note/page.css";
import { removeNote } from "../notes/nav";
import { openNote, openNotes, peekStartProject, setStartProject, unkept } from "../notes/route";
import { Path } from "./path-bar";
import { CHAT, HOME, isHome, openTab, pageOf, selectTab } from "./tab-store";
import { quoted } from "../../../shared/chips";
import { putBack } from "../session/side";
import type { Chip } from "../components/composer/draft";

export { setNoteTitle, useKnownNoteTitle, useNoteEmoji, useNoteProject, useNoteTitle };

/** How long typing rests before an edit is kept, as the old app's. */
const KEEP_AFTER_MS = 500;
// The notes read in this run: at a note's first, no undo holds an image it left out.
const opened = new Set<string>();
// Each note's last write, so one opened again at once reads what it left.
const writing = new Map<string, Promise<void>>();

/** A note as Rust keeps it: its `# ` line as an emoji and a title, its body, and the revision read. */
type Content = { emoji: string | null; title: string; body: string };
type Read = Content & { revision: string; chat: string | null; project: string };
const readOf = (reply: Record<string, any>): Read => ({ ...splitHead(reply.head), body: reply.body, revision: reply.revision, chat: reply.chat ?? null, project: reply.project ?? "" });

/**
 * A project's note as a full page, in Notes or a tab beside a chat: its emoji over its body, named by its first line until renamed [D913],
 * rich text kept by Rust as Markdown once typing rests, and a floating minichat at the bottom centre that can read
 * and write it [D244, D281]. External edits show at once when clean, or via the conflict banner when unsaved edits exist.
 */
export function NoteTab({ owner, note, active }: { owner: string; note: string; active: boolean }) {
  const { daemon } = useDaemonStatus();
  const offline = daemon === null;
  const homeProject = useNotesProject(owner);
  const ownerRow = useRow(isHome(owner) ? undefined : owner);
  const ownProject = isHome(owner) ? (homeProject ?? "") : (ownerRow?.project ?? "");
  const ownRef = useRef(ownProject);
  ownRef.current = ownProject;
  const [self] = useState(() => ({}));
  // A tab's note started or moved outside its owner's project: commands go there so typing writes in the right folder.
  const initialStart = useMemo(() => peekStartProject(note), [note]);
  const initialAway = initialStart !== undefined && initialStart !== ownProject ? initialStart : null;
  const [movedTo, setMovedTo] = useState<string | null>(initialAway);
  const at = useRef<string | null>(initialAway);
  const run = useCallback(
    (args: string[]) => (at.current === null ? runNote(owner, homeProject, args, self) : runNote(HOME, at.current || null, args, self)),
    // `movedTo`: what lists by it (the chats) reads again from where the note is.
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
  const title = useNoteTitle(note);
  const own = useMemo(() => ({ note, run }), [note, run]);
  const [editingTitle, setEditingTitle] = useState(false);
  // Nothing was written in it when it opened: its title is there to fill in.
  const [blank, setBlank] = useState(false);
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
    const ask = () => run(["read", note, ...(first ? ["--first"] : [])]);
    const before = base.current === null ? writing.get(note) : undefined;
    void (before ? before.then(ask) : ask()).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setRead((was) => (was && "revision" in was ? was : { error: failure(reply) }));
      const next = readOf(reply);
      const mine = base.current === null ? unkept.get(note) : undefined;
      setNoteTitle(note, mine?.content.title || reply.title);
      if (moving.current === 0) {
        known.current = next.project;
        setNoteProject(note, next.project);
        if (isHome(owner) || ownerRow) aim(next.project);
      }
      setRead((was) => (moving.current > 0 && was && "revision" in was ? { ...next, project: was.project } : next));
      if (base.current === null) {
        setBlank(!next.title && !next.body);
        if (!mine) return take(next);
        // What it held when its tab closed goes on, against what's there now if that changed meanwhile.
        take({ ...next, ...mine.content });
        pending.current = latest.current;
        if (mine.base === null || mine.base === next.revision) return keep();
        base.current = mine.base;
        return setConflict(next);
      }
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
    flushBody();
    const next = pending.current;
    if (next === null) return;
    pending.current = null;
    writeGen.current += 1;
    writes.current = writes.current.then(() => {
      savingRef.current = true;
      inFlight.current = next;
      // Not kept: it goes with the next edit, unless a newer one went meanwhile, or as the note opens again.
      const missed = () => {
        if (latest.current === next) pending.current ??= next;
        unkept.set(note, { content: latest.current, base: base.current });
      };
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
            unkept.delete(note);
            setNoteTitle(note, reply.title);
            setSaved(true);
            return setError(null);
          }
          missed();
          if (reply.conflict) return setConflict(readOf(reply));
          setError(String(reply.error ?? "Couldn't keep this edit."));
        })
        .catch((err) => {
          savingRef.current = false;
          inFlight.current = null;
          writeGen.current += 1;
          missed();
          setError(String(err));
        });
    });
    writing.set(note, writes.current);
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
  // A blank note starts in its title, one named already in its body.
  useEffect(() => {
    if (!active || !blank || latest.current.body) return;
    const frame = requestAnimationFrame(() => {
      if (!latest.current.title) titleInput.current?.focus();
      else if (editor.current) focusNoteStart(editor.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [active, blank]);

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
    writing.set(note, writes.current);
  };

  const paged = pageOf(owner) !== null;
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
    // Its breadcrumb follows each letter.
    if (paged && "title" in next) setNoteTitle(note, now.title);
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
    unkept.delete(note);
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
    setStartProject(copy, read.project);
    if (paged) openNote({ project: read.project, note: copy });
    else openTab(owner, "note", copy);
  };
  const startInlineRename = () => {
    setEditingTitle(true);
    requestAnimationFrame(() => {
      titleInput.current?.focus();
      titleInput.current?.select();
    });
  };
  return (
    <NoteWithChat owner={owner} at={movedTo} note={note} active={active} chat={read && "revision" in read ? read.chat : null} offline={offline} onChat={(chat) => setRead((was) => (was && "revision" in was ? { ...was, chat } : was))}>
      {(ask) => (
      <div className="flex min-h-0 flex-1">
        <div data-slot="note-tab" className="note-tab">
          <NoteTopBar
            path={<Path parts={[{ label: "Notes", onClick: openNotes }, { label: title }]} />}
            // In Notes itself it goes without saying.
            saved={!paged && saved && !error && !conflict && Boolean(headOf(content) || content.body)}
            getContent={flushBody}
            editor={() => editor.current}
            place={{ kind: "note", project: read.project, note, label: title, emoji: content.emoji }}
            active={active}
            onMove={move}
            onRename={startInlineRename}
            onDelete={() => removeNote({ project: read.project, id: note, title })}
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
          <div ref={scroller} className="note-scroll pt-12! pb-28!" data-dotted="" {...noteDrop(editor)}>
            <div className="note-column">
              <div className="note-heading">
                <EmojiButton emoji={content.emoji} onChange={(emoji) => change({ emoji })} />
                {(content.title || editingTitle || blank) && (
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
                  // A page has no chat of its own: a new one's words.
                  putBack(paged ? HOME_DRAFT : owner, "", true, { parts: [chip, `\n${quoted(text)}\n`], attachmentIds: [] });
                  selectTab(paged ? HOME : owner, CHAT);
                  if (paged) window.location.hash = "";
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
