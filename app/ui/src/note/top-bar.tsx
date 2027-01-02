import type { LexicalEditor } from "lexical";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../components/menu";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { ChevronDown, Copy, Folder } from "../icons";
import { SimpleSmile, SquarePlus } from "../icons/note";
import { Download } from "../icons/sidebar";
import { EditPencil, Trash } from "../icons/thread";
import { useProjects } from "../projects/projects";
import { PathBar } from "../shell/path-bar";
import { PAGES } from "../shell/tab-kinds";
import { PinMenuItem } from "../sidebar/pin-menu";
import { ProjectBadge } from "../sidebar/row";
import { EMOJI, headOf, NOTE_WORDS } from "../../../shared/notes";
import type { Place } from "../../../shared/pins";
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

/** Every project, then none, `project` marked; `all`: every one's first, null, as a filter. */
export function ProjectItems<Project extends string | null>({ all = false, project, onPick }: { all?: boolean; project: Project; onPick: (to: Project) => void }) {
  const projects = useProjects()?.filter((each) => !each.pending) ?? [];
  return (
    <DropdownMenuRadioGroup value={project} onValueChange={onPick}>
      {all && (
        <DropdownMenuRadioItem value={null}>
          <span aria-hidden className="size-icon-md" />
          {NOTE_WORDS.all}
        </DropdownMenuRadioItem>
      )}
      {[...projects, { id: "", name: NO_PROJECT }].map((each) => (
        <DropdownMenuRadioItem key={each.id} value={each.id}>
          <ProjectBadge {...each} name={each.id ? each.name : null} />
          <span className="min-w-0 truncate">{each.name}</span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );
}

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

/** The note's project, or that it has none: picking another moves the note there, and typing goes on. */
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
      <DropdownMenuContent align="end" aria-label="Move to project" finalFocus={() => editor()?.getRootElement() ?? true}>
        <ProjectItems project={project} onPick={onMove!} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** What a note can do, the same in its tab's File menu and its row's ⋯ and right-click menus. `place`: the note, as a favorite. */
export function NoteFileItems({ place, onMove, onRename, onCopy, onDownload, onDelete }: { place: Extract<Place, { kind: "note" }>; onMove: (to: string) => void; onRename?: () => void; onCopy: () => void; onDownload: () => void; onDelete: () => void }) {
  return (
    <>
      {onRename && (
        <DropdownMenuItem onClick={onRename}>
          <EditPencil aria-hidden />
          Rename
        </DropdownMenuItem>
      )}
      <PinMenuItem place={place} />
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>
          <Folder aria-hidden />
          Move to project
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <ProjectItems project={place.project} onPick={onMove} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
      <DropdownMenuItem onClick={onCopy}>
        <Copy aria-hidden />
        Copy as Markdown
      </DropdownMenuItem>
      <DropdownMenuItem onClick={onDownload}>
        <Download aria-hidden />
        Download
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem variant="destructive" onClick={onDelete}>
        <Trash aria-hidden />
        Delete
      </DropdownMenuItem>
    </>
  );
}

/** The note's bar: `path` centred over the note, its File menu, Insert and project at the end after `saved`, up once an
 *  edit is kept. `getContent`: the note as typed so far. */
export function NoteTopBar({ path, saved, getContent, editor, place, active, onMove, onRename, onDelete }: { path: ReactNode; saved: boolean; getContent: () => Content; editor: () => LexicalEditor | null; place: Extract<Place, { kind: "note" }>; active: boolean; onMove: (to: string) => void; onRename: () => void; onDelete: () => void }) {
  const [notice, setNotice] = useState<string | null>(null);
  const renaming = useRef(false);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 2000);
    return () => clearTimeout(timer);
  }, [notice]);
  const said = notice ?? (saved && "Saved in Notes");
  const tools = (
    <>
      {said && <span role="status" className="min-w-0 truncate px-1.5 text-xs text-muted-foreground">{said}</span>}
      <DropdownMenu>
        <DropdownMenuTrigger render={<button type="button" aria-label="File menu" className="note-capsule note-file-button" />}>
          <PAGES.notes.icon aria-hidden className={cx("size-icon-sm", PAGES.notes.ink)} />
          <ChevronDown aria-hidden className="size-icon-sm" />
        </DropdownMenuTrigger>
        {/* Rename moves into the title once the menu has let go of the focus. */}
        <DropdownMenuContent align="end" finalFocus={() => (renaming.current ? ((renaming.current = false), requestAnimationFrame(onRename), false) : true)}>
          <NoteFileItems
            place={place}
            onMove={onMove}
            onRename={() => (renaming.current = true)}
            onCopy={() => void copyNote(getContent()).then(setNotice)}
            onDownload={() => downloadNote(getContent(), place.label)}
            onDelete={onDelete}
          />
        </DropdownMenuContent>
      </DropdownMenu>
      <div className="note-capsule">
        <DropdownMenu>
          <DropdownMenuTrigger render={<TooltipIconButton tooltip="Insert" size="icon-md" className="rounded-full" />}>
            <SquarePlus />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="note-menu note-insert-list" aria-label="Insert options" finalFocus={() => editor()?.getRootElement() ?? true}>
            <div className="note-menu-label">Basic</div>
            {BLOCKS.filter((block) => block.kind !== "paragraph").map((block) => (
              <DropdownMenuItem key={block.kind} className="note-menu-item" onClick={() => { const now = editor(); if (now) applyBlock(now, block.kind); }}>
                <BlockRow block={block} />
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <ProjectChip project={place.project} active={active} onMove={onMove} editor={editor} />
    </>
  );
  return (
    <PathBar slot="note-top-bar" end={tools}>
      {path}
    </PathBar>
  );
}
