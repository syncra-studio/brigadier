import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { MagnifyingGlassSmSearch, Paperclip } from "../../icons";
import { MenuRow } from "../menu";
import type { ComposerFieldHandle } from "./field";
import type { Chip } from "./draft";
import { PlusButton } from "./composer";
import {
  BROWSE,
  browse,
  BrowseFooter,
  CommandRow,
  type Commands,
  ComposerMenu,
  ComposerMenuOption,
  MatchedText,
  MenuHeading,
  MenuNote,
  MentionRow,
  moved,
} from "./menus";
import { COMPOSER_WORDS, KIND_HEADINGS, MENU_NOTES } from "../../../../shared/session/composer";
import { commandMatches, fuzzyMatch, type Mention } from "../../../../shared/menus";

/** The + menu's filter's words. */
const PLUS_SEARCH = "Search files, tools, skills and chats";

/** The chats the + lists, as the old app's menu kept them to a few. */
const CHAT_ROWS = 5;
/** The kinds of the `/` menu's rows the + lists, in its order. */
const PLUS_KINDS = ["tool", "skill", "mcp", "prompt"] as const;

type PlusRow = { key: string; row: ReactNode; pick: () => void; disabled?: boolean };

/**
 * The + ("Add files and more"), by the card as the `@` and `/` menus are: a filter that takes the keyboard, then
 * "Add" and Files, which opens the system's file picker, the `/` menu's tools, skills, MCP servers and prompts and the
 * `@` menu's chats, each picked in where the caret last was, as the `/` menu does (the end if the field never had one),
 * then Browse and add. Typing filters them as the `/` menu does; ↑ ↓ move, Enter or Tab picks, Esc closes, and the
 * keyboard goes back to the field.
 */
export function PlusMenu({
  onFiles,
  field,
  commands,
  chats,
}: {
  onFiles: (files: File[]) => void;
  field: RefObject<ComposerFieldHandle | null>;
  commands: Commands;
  chats: readonly Mention[];
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [column, setColumn] = useState<HTMLElement | null>(null);
  const close = (back: boolean) => {
    setColumn(null);
    if (back) field.current?.focus();
  };
  return (
    <>
      <PlusButton
        ref={trigger}
        data-slot="plus-trigger"
        aria-haspopup="listbox"
        aria-expanded={column !== null}
        onClick={() => {
          if (column) return close(true);
          setColumn(trigger.current?.closest("[data-slot=composer-card]")?.closest<HTMLElement>("[data-slot=composer]") ?? null);
          commands.onMenu();
        }}
      />
      {column &&
        createPortal(
          <PlusPanel column={column} commands={commands} chats={chats} trigger={trigger} close={close} files={() => input.current?.click()} add={(chip) => field.current?.insert(chip)} />,
          column,
        )}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          if (files.length > 0) onFiles(files);
        }}
      />
    </>
  );
}

function PlusPanel({
  column,
  commands,
  chats,
  trigger,
  close,
  files,
  add,
}: {
  column: HTMLElement;
  commands: Commands;
  chats: readonly Mention[];
  trigger: RefObject<HTMLElement | null>;
  close: (back: boolean) => void;
  files: () => void;
  add: (chip: Chip) => void;
}) {
  const id = useId();
  const [query, setQuery] = useState("");
  const [cursor, setAt] = useState(0);
  const listed = commands.commands?.filter((command) => !command.from) ?? [];
  const groups: { heading: string; rows: PlusRow[] }[] = [];
  if (!query || fuzzyMatch("Files", query)) groups.push({ heading: "Add", rows: [{ key: "files", row: <MenuRow icon={<Paperclip />} title={<MatchedText text="Files" query={query} />} />, pick: files }] });
  for (const kind of PLUS_KINDS) {
    const rows = commandMatches(
      listed.filter((command) => command.kind === kind),
      query,
    ).map((command) => ({
      key: command.id,
      disabled: command.disabled,
      row: <CommandRow command={command} query={query} />,
      pick: () => (command.instant ? commands.onRun(command) : add({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label })),
    }));
    if (rows.length > 0) groups.push({ heading: KIND_HEADINGS[kind], rows });
  }
  const found = chats.filter((chat) => !query || fuzzyMatch(chat.name ?? chat.label, query)).slice(0, CHAT_ROWS);
  if (found.length > 0)
    groups.push({ heading: "Chats", rows: found.map((chat) => ({ key: chat.id, row: <MentionRow item={chat} query={query} />, pick: () => add({ kind: "mention", id: chat.id, type: "chat", label: chat.label }) })) });
  const rows = groups.flatMap((group) => group.rows);
  // Browse and add, pinned under the list, is the last.
  const count = rows.length + 1;
  // Kept on the list as it changes (the commands come in while it's open).
  const at = Math.min(cursor, count - 1);
  const choose = (index: number) => {
    const row = rows[index];
    if (row?.disabled) return;
    if (!row) {
      close(false);
      return browse();
    }
    row.pick();
    close(true);
  };

  const panel = useRef<HTMLDivElement>(null);
  // A press or the keyboard anywhere else closes it, the keyboard left where it went.
  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !trigger.current?.contains(target)) close(false);
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
    };
  }, []);
  // The highlighted row in sight; the first with its heading.
  useLayoutEffect(() => {
    const row = document.getElementById(`${id}-${at}`);
    if (at === 0) row?.parentElement?.scrollTo({ top: 0 });
    else row?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const option = (index: number, row: ReactNode, disabled?: boolean) => (
    <ComposerMenuOption
      key={index}
      id={`${id}-${index}`}
      selected={at === index}
      disabled={disabled}
      onMouseMove={(event) => moved(event) && setAt(index)}
      onClick={() => choose(index)}
    >
      {row}
    </ComposerMenuOption>
  );
  let index = 0;
  return (
    <div ref={panel} className="contents">
      <ComposerMenu
        column={column}
        list={{ id, role: "listbox", "aria-label": COMPOSER_WORDS.add }}
        top={
          <>
            <label className="flex h-8 shrink-0 cursor-text items-center gap-2 px-2 text-label">
              <MagnifyingGlassSmSearch aria-hidden className="size-icon-sm shrink-0 text-muted-foreground" />
              <input
                autoFocus
                value={query}
                onChange={(event) => (setQuery(event.target.value), setAt(0))}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "ArrowDown") setAt((at + 1) % count);
                  else if (event.key === "ArrowUp") setAt((at - 1 + count) % count);
                  else if (event.key === "Enter" || (event.key === "Tab" && !event.shiftKey)) choose(at);
                  else if (event.key === "Escape") {
                    event.stopPropagation();
                    close(true);
                  } else return;
                  event.preventDefault();
                }}
                placeholder={PLUS_SEARCH}
                aria-label={PLUS_SEARCH}
                role="combobox"
                aria-expanded
                aria-controls={id}
                aria-activedescendant={`${id}-${at}`}
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-placeholder"
              />
            </label>
            <div role="separator" className="mx-1 my-1 h-px bg-border" />
          </>
        }
        footer={<BrowseFooter>{option(rows.length, BROWSE)}</BrowseFooter>}
      >
        {groups.map((group) => (
          <div key={group.heading} className="contents">
            <MenuHeading>{group.heading}</MenuHeading>
            {group.rows.map((row) => option(index++, row.row, row.disabled))}
          </div>
        ))}
        {commands.commands === null ? <MenuNote>{MENU_NOTES.loading}</MenuNote> : rows.length === 0 && <MenuNote>{MENU_NOTES.noResults}</MenuNote>}
      </ComposerMenu>
    </div>
  );
}
