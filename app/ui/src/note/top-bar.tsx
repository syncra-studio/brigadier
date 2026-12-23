import type { LexicalEditor } from "lexical";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Chats, ChevronDown, Copy, Folder } from "../icons";
import { SimpleSmile, SquarePlus } from "../icons/note";
import { Download, Pin, Unpin } from "../icons/sidebar";
import { StickyNote } from "../icons/tab";
import { EditPencil, Trash } from "../icons/thread";
import { useProjects } from "../projects/projects";
import { PathBar } from "../shell/path-bar";
import { ProjectBadge } from "../sidebar/row";
import { EMOJI, headOf, NOTE_WORDS } from "../../../shared/notes";
import { PIN_WORDS } from "../../../shared/pins";
import { applyBlock, BLOCKS } from "./blocks";
import { BlockRow } from "./tools";

type Content = { emoji: string | null; title: string; body: string };

/** The note as one Markdown document: its title as the top heading, then its body, as the old app's page. */
const asMarkdown = (content: Content) => (headOf(content) ? `# ${headOf(content)}\n\n${content.body}` : content.body);

/** The note's icon left of its title: a smile to add one, the emoji once chosen. */
export function EmojiButton({ emoji, onChange }: { emoji: string | null; onChange: (emoji: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (next: string | null) => {
    onChange(next);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<TooltipIconButton tooltip={emoji ? "Change icon" : "Add icon"} size="icon-md" data-chosen={emoji ? true : undefined} className="note-emoji-button" />}>
        {emoji ? <span aria-hidden className="note-emoji">{emoji}</span> : <SimpleSmile />}
      </PopoverTrigger>
      <PopoverContent align="start" className="p-2">
        <div role="listbox" aria-label="Icons" className="note-emoji-grid">
          {EMOJI.map((choice) => (
            <button key={choice} type="button" role="option" aria-selected={choice === emoji} aria-label={choice} className="note-emoji-choice" onClick={() => pick(choice)}>
              {choice}
            </button>
          ))}
        </div>
        {emoji && (
          <Button size="sm" variant="ghost" className="w-full" onClick={() => pick(null)}>
            Remove icon
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** What deleting a note does, its name on one line whatever its length. */
export const DeletedLine = ({ name }: { name: string }) => (
  <>
    “<span className="inline-block max-w-11/12 truncate align-bottom">{name}</span>” {NOTE_WORDS.deleted}
  </>
);

/** Copies the note as Markdown; what happened, to show. */
export const copyNote = (content: Content) => navigator.clipboard.writeText(asMarkdown(content)).then(() => "Copied as Markdown", (error: unknown) => `Could not copy: ${String(error)}`);

/** Downloads the note as a Markdown file named `name`, the note's as shown: the window asks where, as a file from the web does. */
export function downloadNote(content: Content, name: string) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([asMarkdown(content)], { type: "text/markdown" }));
  // The name as shown, so a note titled by its first line isn't saved as "Untitled note".
  const file = name.replace(/[\\/:*?"<>|\n]+/g, " ").trim();
  // Cut at 120, before a drawn character (an emoji of several) that crosses it.
  link.download = `${file.slice(0, new Intl.Segmenter().segment(file).containing(120)?.index).trim() || "Untitled note"}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

export const NO_PROJECT = "No project";

/** Every project and none, the note's own marked: picking another moves it there. */
function ProjectItems({ item, project, onMove }: { item?: string; project: string; onMove: (to: string) => void }) {
  const projects = useProjects()?.filter((each) => !each.pending) ?? [];
  return (
    <DropdownMenuRadioGroup value={project} onValueChange={onMove}>
      {[{ id: "", name: NO_PROJECT }, ...projects].map((each) => (
        <DropdownMenuRadioItem key={each.id} value={each.id} className={item}>
          <ProjectBadge {...each} name={each.id ? each.name : null} />
          <span className="min-w-0 truncate">{each.name}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

/** The note's project, or that it has none: picking another moves the note there, and typing goes on. */
// The project menus of the notes in front, the last shown last: what ⌘K's Move note opens.
const movers = new Set<() => void>();
const moverListeners = new Set<() => void>();
let mover: (() => void) | undefined;
function setMovers(): void {
  mover = [...movers].at(-1);
  moverListeners.forEach((on) => on());
}
/** Opens the project menu of the note in front, or undefined with none that can move. */
export const useMoveNote = () => useSyncExternalStore((on) => (moverListeners.add(on), () => void moverListeners.delete(on)), () => mover);

function ProjectChip({ project, active, onMove, editor }: { project: string; active: boolean; onMove?: (to: string) => void; editor: () => LexicalEditor | null }) {
  const at = useProjects()?.find((each) => each.id === project);
  const [open, setOpen] = useState(false);
  const movable = active && Boolean(onMove);
  useEffect(() => {
    if (!movable) return;
    const opens = () => setOpen(true);
    movers.add(opens);
    setMovers();
    return () => (movers.delete(opens), setMovers());
  }, [movable]);
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger disabled={!onMove} render={<button type="button" data-slot="note-project" aria-label={`Project: ${at?.name ?? NO_PROJECT}`} className="note-capsule note-file-button max-w-48" />}>
        <ProjectBadge {...at} name={at?.name ?? null} />
        <span className="min-w-0 truncate text-label">{at?.name ?? NO_PROJECT}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="note-menu" aria-label="Move to project" finalFocus={() => editor()?.getRootElement() ?? true}>
        <ProjectItems project={project} onMove={onMove!} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A note's File actions: in its tab's File menu, and its sidebar row's ⋯ and right-click menus alike. `item` is each row's look. */
export function NoteFileItems({ item, pinned, sidebarPinned, project, onMove, onRename, onPin, onSidebarPin, onCopy, onDownload, onDelete }: { item?: string; pinned?: boolean; sidebarPinned?: boolean; project: string; onMove?: (to: string) => void; onRename?: () => void; onPin?: () => void; onSidebarPin?: () => void; onCopy: () => void; onDownload: () => void; onDelete: () => void }) {
  return (
    <>
      {onRename && (
        <DropdownMenuItem className={item} onClick={onRename}>
          <EditPencil aria-hidden />
          Rename
        </DropdownMenuItem>
      )}
      {onPin && (
        <DropdownMenuItem className={item} onClick={onPin}>
          {pinned ? <Unpin aria-hidden /> : <Pin aria-hidden />}
          {pinned ? "Unpin" : "Pin"}
        </DropdownMenuItem>
      )}
      {onSidebarPin && (
        <DropdownMenuItem className={item} onClick={onSidebarPin}>
          {sidebarPinned ? <Unpin aria-hidden /> : <Pin aria-hidden />}
          {sidebarPinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites}
        </DropdownMenuItem>
      )}
      {onMove && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger className={item}>
            <Folder aria-hidden />
            Move to project
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <ProjectItems item={item} project={project} onMove={onMove} />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      <DropdownMenuItem className={item} onClick={onCopy}>
        <Copy aria-hidden />
        Copy as Markdown
      </DropdownMenuItem>
      <DropdownMenuItem className={item} onClick={onDownload}>
        <Download aria-hidden />
        Download
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem className={item} variant="destructive" onClick={onDelete}>
        <Trash aria-hidden />
        Delete
      </DropdownMenuItem>
    </>
  );
}

/** The note's bar, the old app's page bar: the File menu and Insert. `name` is the note's as shown. In a tab `path` is
 *  centred over the note, its tools at the end after `saved`, up once an edit is kept. `page`: on the Notes page,
 *  whose list has Undo, so Delete doesn't ask. */
export function NoteTopBar({ path, saved, content, getContent, name, listing, editor, sidebarPinned, project, active, page, onMove, onSidebarPin, onList, onRename, onDelete }: { path?: ReactNode; saved?: boolean; content: Content; getContent?: () => Content; name: string; listing: boolean; editor: () => LexicalEditor | null; sidebarPinned?: boolean; project: string; active: boolean; page?: { back: ReactNode; pinned: boolean; onPin?: () => void; onBeside?: () => void }; onMove?: (to: string) => void; onSidebarPin?: () => void; onList?: () => void; onRename?: () => void; onDelete: () => Promise<string | null> }) {
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const renaming = useRef(false);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(timer);
  }, [notice]);
  const item = "note-menu-item";
  const tools = (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<button type="button" aria-label="File menu" className="note-capsule note-file-button" />}>
          <StickyNote aria-hidden className="size-icon-sm" />
          <ChevronDown aria-hidden className="size-icon-sm" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          className="note-menu"
          // Rename moves into the title once the menu has let go of the focus.
          finalFocus={() => (renaming.current && onRename ? ((renaming.current = false), requestAnimationFrame(onRename), false) : true)}
        >
          {onList && (
            <>
              <DropdownMenuItem className={item} onClick={onList}>
                <StickyNote aria-hidden />
                {listing ? "Hide notes" : "Show notes"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          {page?.onBeside && (
            <>
              <DropdownMenuItem className={item} onClick={page.onBeside}>
                <Chats aria-hidden />
                Open beside the chat
              </DropdownMenuItem>
              <DropdownMenuSeparator />
            </>
          )}
          <NoteFileItems
            item={item}
            pinned={page?.pinned}
            onPin={page?.onPin}
            sidebarPinned={sidebarPinned}
            onSidebarPin={onSidebarPin}
            project={project}
            onMove={onMove}
            onRename={onRename && (() => (renaming.current = true))}
            onCopy={() => void copyNote(getContent ? getContent() : content).then(setNotice)}
            onDownload={() => downloadNote(getContent ? getContent() : content, name)}
            onDelete={() => (page ? void onDelete() : setDeleting(true))}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="note-capsule">
        <DropdownMenu>
          <DropdownMenuTrigger render={<TooltipIconButton tooltip="Insert" size="icon-md" className="rounded-full" />}>
            <SquarePlus />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="note-menu note-insert-list" aria-label="Insert options" finalFocus={() => editor()?.getRootElement() ?? true}>
            <div className="note-menu-label">Basic</div>
            {BLOCKS.filter((block) => block.kind !== "paragraph").map((block) => (
              <DropdownMenuItem key={block.kind} className={item} onClick={() => { const now = editor(); if (now) applyBlock(now, block.kind); }}>
                <BlockRow block={block} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ProjectChip project={project} active={active} onMove={onMove} editor={editor} />
      {!path && notice && <span role="status" className="note-notice">{notice}</span>}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={NOTE_WORDS.deleteTitle}
        description={<DeletedLine name={name} />}
        confirm="Delete"
        destructive
        onConfirm={() => {
          setDeleting(false);
          void onDelete().then((error) => error && setNotice(`Could not delete: ${error}`));
        }}
      />
    </>
  );
  if (!path) return <div data-slot="note-top-bar" className="note-top-bar">{tools}</div>;
  const said = notice ?? (saved && "Saved in Notes");
  return (
    <PathBar slot="note-top-bar" start={page?.back} end={<>{said && <span role="status" className="min-w-0 truncate px-1.5 text-xs text-muted-foreground">{said}</span>}{tools}</>}>
      {path}
    </PathBar>
  );
}
