import type { LexicalEditor } from "lexical";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { useDaemon } from "../daemon";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { NoteWithChat } from "../note/chat";
import { NotesColumn } from "../note/list";
import { useNoteChanges, useNoteRun } from "../note/run";
import { NoteEditor, focusNoteStart } from "../note/editor";
import { NoteOfEditor, noteDrop } from "../note/image";
import { EmojiButton, NoteTopBar } from "../note/top-bar";
import { headOf, NOTE_WORDS, splitHead, UNTITLED_NOTE } from "../../../shared/notes";
import "../note/page.css";
import { deletedNotes } from "../notes/route";
import { CHAT, closeTab, openTab, replaceTab, selectTab } from "./tab-store";
import { quoted } from "../note/tools";
import { putBack } from "../session/side";
import type { Chip } from "../components/composer/draft";

/** How long typing rests before an edit is kept, as the old app's. */
const KEEP_AFTER_MS = 500;

// Each note's name as Rust last gave it, by its id, for its tabs in any session [D244 D913].
const titles = new Map<string, string>();
const listeners = new Set<() => void>();
export function setNoteTitle(note: string, title: string): void {
  titles.set(note, title);
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener));
export const useNoteTitle = (note: string) => useSyncExternalStore(subscribe, () => titles.get(note)) || UNTITLED_NOTE;
// The notes read in this run: at a note's first, no undo holds an image it left out.
const opened = new Set<string>();
// Whether the notes column shows, the same in every note tab.
let listing = true;

/** A note as Rust keeps it: its `# ` line as an emoji and a title, its body, and the revision read. */
export type Content = { emoji: string | null; title: string; body: string };
type Read = Content & { revision: string; chat: string | null };
const readOf = (reply: Record<string, any>): Read => ({ ...splitHead(reply.head), body: reply.body, revision: reply.revision, chat: reply.chat ?? null });

/** On the Notes page, no tab: what takes a tab's moves, the sidebar its notes column [D913]. */
export type NotePage = { open: (note: string) => void; gone: () => void; hold: (leave: (go: () => void) => void) => () => void; own: (actions: { content: () => Content; remove: () => Promise<string | null> }) => () => void };

/**
 * A project's note as the old app's page in a tab: its emoji over its body, named by its first line until renamed
 * [D913], the project's notes in a column beside it, rich text kept by Rust as
 * Markdown once typing rests, and a side chat beside it that can write it [D244, D281]. What the chat writes shows
 * at once; typing it would overwrite is asked about, as the old app's conflict banner did.
 */
export function NoteTab({ owner, note, tabId, active, page }: { owner: string; note: string; tabId: string; active: boolean; page?: NotePage }) {
  const offline = useDaemon().daemon === null;
  const [self] = useState(() => ({}));
  const run = useNoteRun(owner, self);
  // Changed in another view: read again, as when its chat writes it [D922].
  const [changed, setChanged] = useState(0);
  useNoteChanges(useCallback((id: string) => id === note && setChanged((n) => n + 1), [note]), self);
  const [listed, setList] = useState(listing);
  const list = !page && listed;
  const title = useNoteTitle(note);
  const own = useMemo(() => ({ note, run }), [note, run]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [read, setRead] = useState<Read | { error: string } | null>(null);
  // Bumped to load content that changed outside the editor.
  const [version, setVersion] = useState(0);
  const [content, setContent] = useState<Content>({ emoji: null, title: "", body: "" });
  const [conflict, setConflict] = useState<Read | null>(null);
  const [error, setError] = useState<string | null>(null);
  const base = useRef<string | null>(null);
  const pending = useRef<Content | null>(null);
  const latest = useRef(content);
  latest.current = content;
  const writes = useRef(Promise.resolve());
  const timer = useRef<number | undefined>(undefined);
  const editor = useRef<LexicalEditor | null>(null);
  const take = useCallback((next: Read) => {
    base.current = next.revision;
    setContent({ emoji: next.emoji, title: next.title, body: next.body });
    setVersion((n) => n + 1);
  }, []);
  // Read as the tab shows and again whenever its chat moves: what the chat wrote comes in unless typing waits.
  const chat = useDaemon().rows?.find((row) => row.id === (read && "chat" in read ? read.chat : null));
  const chatMoved = chat?.updated;
  useEffect(() => {
    if (!active && read !== null) return;
    let live = true;
    const first = !opened.has(note);
    opened.add(note);
    void run(["read", note, ...(first ? ["--first"] : [])]).then((reply) => {
      if (!live) return;
      if (!reply.ok) return setRead((was) => was ?? { error: failure(reply) });
      setNoteTitle(note, reply.title);
      const next = readOf(reply);
      setRead(next);
      if (next.revision === base.current) return;
      if (pending.current) setConflict(next);
      else take(next);
    });
    return () => {
      live = false;
    };
    // `read` only says whether it was read yet.
  }, [owner, note, active, chatMoved, changed, take, run]); // eslint-disable-line react-hooks/exhaustive-deps
  // One write after another, each on the revision the last left, so nothing is ever overwritten unseen.
  const keep = useCallback(() => {
    window.clearTimeout(timer.current);
    const next = pending.current;
    if (next === null) return;
    pending.current = null;
    writes.current = writes.current.then(() =>
      run(["write", note, headOf(next), next.body, ...(base.current === null ? [] : ["--base", base.current])]).then((reply) => {
        if (reply.ok) {
          base.current = reply.revision;
          setNoteTitle(note, reply.title);
          return setError(null);
        }
        // Not kept: it goes with the next edit, unless a newer one went meanwhile.
        if (latest.current === next) pending.current ??= next;
        if (reply.conflict) return setConflict(readOf(reply));
        setError(String(reply.error ?? "Couldn't keep this edit."));
      }),
    );
  }, [note, run]);
  // Leaving the tab keeps the edit at once.
  useEffect(() => {
    if (!active) keep();
  }, [active, keep]);
  useEffect(() => keep, [keep]);
  // The page's sidebar opens another note as the column does: once this one's edit is kept.
  const hold = page?.hold;
  useEffect(() => hold?.((go) => (keep(), void writes.current.then(() => pending.current === null && go()))), [hold, keep]);
  useEffect(() => {
    if (read && "revision" in read && base.current === null) take(read);
  }, [read, take]);
  // A new note starts in its text: its first line names it [D913].
  const fresh = read !== null && "revision" in read && !read.title && !read.body;
  useEffect(() => {
    if (active && fresh && editor.current) focusNoteStart(editor.current);
  }, [active, fresh]);

  const remove = () =>
    run(["delete", note]).then((reply) => {
      if (!reply.ok) return failure(reply);
      pending.current = null;
      // Gone from any place it's open, so Back never brings it back blank.
      deletedNotes.add(note);
      if (page) page.gone();
      else closeTab(owner, tabId);
      return null;
    });
  // The page's sidebar row of this note copies and deletes it as its File menu does, once it's read.
  const sidebar = read && "revision" in read ? page?.own : undefined;
  useEffect(() => sidebar?.({ content: () => latest.current, remove }));

  if (read === null) return <div aria-busy className="flex-1" />;
  if ("error" in read) return <ErrorLine size="sm" error={read.error} className="m-auto" />;
  const change = (next: Partial<Content>) => {
    const now = { ...latest.current, ...next };
    setContent(now);
    latest.current = pending.current = now;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(keep, KEEP_AFTER_MS);
  };
  const keepMine = () => {
    if (!conflict) return;
    base.current = conflict.revision;
    pending.current = latest.current;
    setConflict(null);
    keep();
  };
  const useTheirs = () => {
    if (!conflict) return;
    pending.current = null;
    take(conflict);
    setConflict(null);
  };
  const keepBoth = () => {
    if (!conflict) return;
    const copy = newId();
    const mine = { ...latest.current, title: latest.current.title ? `${latest.current.title} (copy)` : "" };
    void run(["write", copy, headOf(mine), mine.body, "--from", note]).then((reply) => (reply.ok ? (page ? page.open(copy) : openTab(owner, "note", copy)) : setError(failure(reply))));
    useTheirs();
  };
  const showList = (on: boolean) => ((listing = on), setList(on));
  // A note picked or made in the column takes this tab's place, as Apple Notes' list does, once this one's edit is kept:
  // one not kept stays here with its banner.
  const show = (id: string) => (keep(), void writes.current.then(() => pending.current === null && (page ? page.open(id) : replaceTab(owner, tabId, "note", id))));
  return (
    <NoteWithChat owner={owner} note={note} offline={offline} onChat={(chat) => setRead((was) => (was && "revision" in was ? { ...was, chat } : was))}>
      {(ask) => (
      <div className="flex min-h-0 flex-1">
        {list && (
          <NotesColumn
            note={note}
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
            content={content}
            name={title}
            listing={list}
            editor={() => editor.current}
            // Renamed in the notes column, which the Notes page has as its sidebar.
            onList={page ? undefined : () => showList(!list)}
            onRename={page ? undefined : () => (showList(true), setRenaming(note))}
            onDelete={remove}
          />
          {conflict && (
            <Banner text={NOTE_WORDS.conflict}>
              <Button size="sm" variant="ghost" onClick={keepMine}>{NOTE_WORDS.mine}</Button>
              <Button size="sm" variant="ghost" onClick={useTheirs}>{NOTE_WORDS.theirs}</Button>
              <Button size="sm" variant="ghost" onClick={keepBoth}>{NOTE_WORDS.both}</Button>
            </Banner>
          )}
          {error && !conflict && (
            <Banner tone="error" text={NOTE_WORDS.unsaved(error)}>
              <Button size="sm" variant="ghost" onClick={() => ((pending.current ??= latest.current), keep())}>Try again</Button>
            </Banner>
          )}
          <div className="note-scroll" {...noteDrop(editor)}>
            <div className="note-column">
              <div className="note-heading">
                <EmojiButton emoji={content.emoji} onChange={(emoji) => change({ emoji })} />
              </div>
              <NoteOfEditor value={own}>
              <NoteEditor
                key={version}
                body={content.body}
                label={title}
                active={active}
                editorRef={editor}
                onChange={(body) => body !== latest.current.body && change({ body })}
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
