import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { LexicalTypeaheadMenuPlugin, MenuOption, type MenuRenderFn, type MenuTextMatch } from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { COMMAND_PRIORITY_HIGH } from "lexical";
import { type ComponentProps, type CSSProperties, type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { MagnifyingGlassSmSearch, Paperclip, Plus } from "../../icons";
import { openExtensions } from "../../settings/plugins-nav";
import { cx } from "../cx";
import { itemClasses, MenuRow } from "../menu";
import { spacingPx } from "../tooltip";
import type { ComposerFieldHandle } from "./field";
import { CommandKindIcon, MentionKindIcon } from "./kind-icons";
import { $putWithSpace, ChipNode } from "./chip";
import type { Chip } from "./draft";
import { PlusButton } from "./composer";
import { ToolIcon } from "./tools";
import { commandHeading, COMPOSER_WORDS, KIND_HEADINGS, MENU_NOTES } from "../../../../shared/session/composer";
import { commandMatches, type CommandKind, fuzzyMatch, type Mention, type MentionGroup } from "../../../../shared/menus";
export { fuzzyMatch };
export type { Mention };

/**
 * What the `@` menu shows: Rust's latest reply, echoing the query it answers, asked for as the query changes
 * (`onQuery(null)`: the menu closed). A reply to an older query is dropped; the last current one stays.
 */
export type Mentions = {
  results: { query: string; groups: MentionGroup[] } | null;
  onQuery: (query: string | null) => void;
  /** A "Message directly" row was picked: the next message goes to that worker. */
  onDirect?: (worker: string) => void;
};

/** A command of the `/` menu, from the agent's adapter. PROPOSED. */
export type SlashCommand = {
  id: string;
  label: string;
  description?: string;
  /** Listed under its kind's heading: Commands, Tools, Skills, MCP servers (the library's), MCP prompts (a server's, as the agent lists them). A tool is Brigadier's own (./tools.tsx). */
  kind: CommandKind;
  /** Where it comes from (an MCP server's name, a skill's folder), for opening it. */
  source?: string;
  /** Its own icon from Rust: an SVG mark or a same-origin image; without one, its kind's. */
  icon?: string | null;
  hint?: string;
  /** The library's skill, grouped under Skills; an agent's own groups with its commands [D6]. */
  library?: boolean;
  /** What its chip says when it isn't its label: "Use Slack" [D58]. */
  chip?: string;
  /** Its other names, which find it too (Claude's `/review` for `/code-review`, `/clear` for `/new`). */
  aliases?: readonly string[];
  /** Another agent's, which runs there: its rows go last, under "From <agent> · runs there" [D54]. */
  from?: string;
  disabled?: boolean;
  /** Runs at once when picked (/compact); otherwise picking types its `label` where the `/` was, the rest kept. */
  instant: boolean;
};

/** `commands` null: not listed yet (the menu says it's loading, never "No commands"). `onMenu`: a menu of them opened. */
export type Commands = { commands: SlashCommand[] | null; onRun: (command: SlashCommand) => void; onMenu: () => void };

/** A row's name in white, the letters the query matched in bold (`hit`: their class, a model chip's also bright). */
export function MatchedText({ text, query, hit: hitClass = "font-semibold" }: { text: string; query: string; hit?: string }) {
  const match = query ? fuzzyMatch(text, query) : null;
  if (!match) return text;
  const hit = new Set(match.at);
  const runs: { from: number; text: string; hit: boolean }[] = [];
  Array.from(text).forEach((letter, index) => {
    const last = runs.at(-1);
    if (last && last.hit === hit.has(index)) last.text += letter;
    else runs.push({ from: index, text: letter, hit: hit.has(index) });
  });
  return runs.map((each) => (
    <span key={each.from} className={cx(each.hit && hitClass)}>
      {each.text}
    </span>
  ));
}

/**
 * `@` or `/` opens its menu where a word starts (at a line's start or after a space), never inside a word (a
 * path like `src/a`, an address); a space closes it.
 */
const wordTrigger =
  (char: string) =>
  (text: string): MenuTextMatch | null => {
    const word = /\S*$/u.exec(text)?.[0] ?? "";
    if (!word.startsWith(char)) return null;
    return { leadOffset: text.length - word.length, matchingString: word.slice(char.length), replaceableString: word };
  };
const AT = wordTrigger("@");
const SLASH = wordTrigger("/");

class Row<T> extends MenuOption {
  constructor(
    readonly value: T,
    key: string,
  ) {
    super(key);
  }
}

/** The room around the card: the box that would cut a menu off (the page's panel), else the window. */
function roomAround(card: HTMLElement) {
  for (let up = card.parentElement; up; up = up.parentElement) {
    const style = getComputedStyle(up);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const box = up.getBoundingClientRect();
    return { top: Math.max(0, box.top), bottom: Math.min(innerHeight, box.bottom) };
  }
  return { top: 0, bottom: innerHeight };
}

/**
 * Where a composer menu opens, beside the card in its column: above it, or below it where there's more room there
 * (Home's card, high in the page), as wide as it and 4px from it; never past the box around it, at most 10.5 rows.
 * Measured before it's drawn, again as the card or window grows.
 */
function usePlace(host: HTMLElement) {
  const [place, setPlace] = useState<{ below: boolean; style: CSSProperties } | null>(null);
  useLayoutEffect(() => {
    const card = host.querySelector<HTMLElement>(":scope > [data-slot=composer-card]");
    if (!card) return;
    const measure = () => {
      const at = card.getBoundingClientRect();
      const column = host.getBoundingClientRect();
      const box = roomAround(card);
      const gap = spacingPx();
      const above = at.top - box.top;
      const below = box.bottom - at.bottom > above;
      // The gap to the card and as much again to the box's edge.
      const room = (below ? box.bottom - at.bottom : above) - 2 * gap;
      setPlace({
        below,
        style: {
          left: at.left - column.left,
          width: at.width,
          maxHeight: `min(var(--spacing-command-list), ${room}px)`,
          ...(below ? { top: at.bottom - column.top + gap } : { bottom: column.bottom - at.top + gap }),
        },
      });
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(card);
    addEventListener("resize", measure);
    return () => {
      resized.disconnect();
      removeEventListener("resize", measure);
    };
  }, [host]);
  return place;
}

/**
 * The three composer menus' panel (`@`, `/` and +): the app's glass, as wide as the card and 4px from it, above it or
 * below as `usePlace` says (over the rail, hidden meanwhile); its rows scroll past 10.5, `top` (+'s filter) and
 * `footer` (Browse and add) stay put. Headings and notes are `MenuHeading` and `MenuNote`.
 */
function ComposerMenu({ column, children, top, footer, list }: { column: HTMLElement; children: ReactNode; top?: ReactNode; footer?: ReactNode; list?: ComponentProps<"div"> }) {
  const place = usePlace(column);
  return (
    <div
      data-slot="composer-menu"
      data-side={place?.below ? "bottom" : "top"}
      // A press anywhere but its filter keeps the keyboard where it is (the field, or the filter).
      onMouseDown={(event) => event.target instanceof HTMLInputElement || event.preventDefault()}
      style={place?.style}
      // Unlabelled inside Lexical's anchor, which is the listbox the field's aria-controls names.
      // Measured before it's first painted, so it's never hidden: the + menu's filter takes the keyboard as it mounts.
      className="absolute z-popup flex cursor-default flex-col overflow-hidden rounded-menu p-1 text-foreground glass outline-none"
    >
      {top}
      <div data-slot="composer-menu-list" {...list} className="flex min-h-0 flex-col overflow-y-auto">
        {children}
      </div>
      {footer}
    </div>
  );
}

/** Waiting longer than a moment: a reply that comes within it shows with nothing drawn before it, as the file viewer's [D1310, D2109]. */
function useSlow(waiting: boolean): boolean {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!waiting) return;
    const timer = setTimeout(() => setSlow(true), 150);
    return () => clearTimeout(timer);
  }, [waiting]);
  return slow;
}

/**
 * The column around the composer card the field is in, once it's in the page: Lexical's menu anchor goes there, beside
 * the card, not in it: a card of glass would keep its menu's glass from blurring what's behind.
 */
function useColumn(): HTMLElement | null {
  const [editor] = useLexicalComposerContext();
  const [column, setColumn] = useState<HTMLElement | null>(null);
  useEffect(() => editor.registerRootListener((root) => setColumn(root?.closest("[data-slot=composer-card]")?.closest<HTMLElement>("[data-slot=composer]") ?? null)), [editor]);
  // Lexical mounts its menu's empty role=listbox at once and adds it back on open: left in, it reads as an open menu to everything that yields to one (Esc Esc, a card's keys).
  useLayoutEffect(() => column?.querySelectorAll(":scope > [role=listbox]:empty").forEach((anchor) => anchor.remove()), [column]);
  return column;
}

/**
 * The panel, in Lexical's anchor (the listbox its `#typeahead-menu` scroll helper and aria-controls expect). The
 * anchor is `display: contents` in the card's column, so the panel sits by the card, not at the caret Lexical places it.
 */
function Panel({ anchor, column, footer, children }: { anchor: RefObject<HTMLElement | null>; column: HTMLElement; footer?: ReactNode; children: ReactNode }) {
  return anchor.current ? createPortal(<ComposerMenu column={column} footer={footer}>{children}</ComposerMenu>, anchor.current) : null;
}
const ANCHOR = "contents!";

// The rows' size, 8px above a heading and 4px under it, 4px above the list's first [D332].
const MenuHeading = ({ children }: { children: ReactNode }) => <p className="px-2 pt-2 pb-1 text-label text-muted-foreground list-top:pt-1">{children}</p>;
export const MenuNote = ({ children }: { children: ReactNode }) => <p className="flex min-h-menu-item items-center px-2 text-label text-muted-foreground">{children}</p>;


/** A mention's row: its kind's icon, the name (matched letters bright), its folder in grey after it; a chat, tagged. */
function MentionRow({ item, query }: { item: Mention; query: string }) {
  return (
    <MenuRow
      icon={<MentionKindIcon type={item.type} id={item.id} label={item.label} />}
      title={<MatchedText text={item.name ?? item.label} query={query} />}
      detail={item.detail}
      hint={item.type === "chat" ? "Chat" : item.hint}
      mono={item.type === "worker"}
    />
  );
}

/** A command's row: its icon, the name, its line in grey after it. */
function CommandRow({ command, query }: { command: SlashCommand; query: string }) {
  return (
    <MenuRow
      icon={command.kind === "tool" ? <ToolIcon id={command.id} /> : <CommandKindIcon kind={command.kind} icon={command.icon} />}
      title={<MatchedText text={command.label} query={query} />}
      detail={command.description}
      hint={command.hint}
    />
  );
}

/** One of a composer menu's rows, its content a `MenuRow`; highlighted by the keys or the pointer. */
function ComposerMenuOption({ selected, disabled, className, ...props }: ComponentProps<"div"> & { selected: boolean; disabled?: boolean }) {
  return (
    <div
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-highlighted={selected || undefined}
      data-disabled={disabled || undefined}
      // A click picks it without the field losing the keyboard.
      onMouseDown={(event) => event.preventDefault()}
      className={cx(itemClasses, "w-full shrink-0 text-start", className)}
      {...props}
    />
  );
}

/** The last row of the + and / menus, pinned under their list: Extensions, on Add [D138]. */
/** The + menu's filter's words. */
const PLUS_SEARCH = "Search files, tools, skills and chats";
const BROWSE = <MenuRow icon={<Plus />} title="Browse and add" detail="Services, skills, MCP servers and extensions" />;
const browse = () => openExtensions("catalog");
function BrowseFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col">
      <div role="separator" className="mx-1 my-1 h-px bg-border" />
      {children}
    </div>
  );
}
/** Browse and add where the keys can't reach it (the `/` menu with nothing matching): the pointer's alone. */
function BrowseOption() {
  const [over, setOver] = useState(false);
  return (
    <ComposerMenuOption selected={over} onMouseEnter={() => setOver(true)} onMouseLeave={() => setOver(false)} onClick={browse}>
      {BROWSE}
    </ComposerMenuOption>
  );
}

/** Where the pointer last moved over a menu row. */
const pointer = { x: -1, y: -1 };
/** A move, as the old app's rows, and a real one: a list scrolled by the arrows under a still pointer keeps the
 * arrows' row, though the browser says the pointer moved onto another [D2105]. */
function moved(event: { clientX: number; clientY: number }): boolean {
  if (event.clientX === pointer.x && event.clientY === pointer.y) return false;
  Object.assign(pointer, { x: event.clientX, y: event.clientY });
  return true;
}

/** One option row: highlighted by the keys or the pointer, picked by a click without the field losing focus. */
function OptionRow<T>({
  option,
  index,
  props,
  disabled,
  children,
}: {
  option: Row<T>;
  index: number;
  props: Parameters<MenuRenderFn<Row<T>>>[1];
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <ComposerMenuOption
      ref={(element) => option.setRefElement(element)}
      // The id Lexical's aria-activedescendant names.
      id={`typeahead-item-${index}`}
      selected={props.selectedIndex === index}
      disabled={disabled}
      onMouseMove={(event) => moved(event) && props.selectedIndex !== index && props.setHighlightedIndex(index)}
      onClick={() => props.selectOptionAndCleanUp(option)}
    >
      {children}
    </ComposerMenuOption>
  );
}

/** The `@` menu: Rust's groups for the query, each row an icon, the matched name, a grey detail; picked, a chip. */
export function MentionPlugin({ results, onQuery, onDirect }: Mentions) {
  const [query, setQuery] = useState("");
  // The last reply to the query as typed: one to an older query never shows.
  const kept = useRef<MentionGroup[]>([]);
  const answered = results?.query === query;
  if (answered) kept.current = results.groups;
  const groups = kept.current;
  const options = useMemo(() => groups.flatMap((group) => group.items.map((item) => new Row(item, `${group.title}:${item.id}`))), [groups]);
  const empty = options.length === 0 && !groups.some((group) => group.note);
  const [open, setOpen] = useState(false);
  const slow = useSlow(open && empty && !answered);
  const column = useColumn();
  if (!column) return null;
  return (
    <LexicalTypeaheadMenuPlugin<Row<Mention>>
      parent={column}
      anchorClassName={ANCHOR}
      triggerFn={AT}
      commandPriority={COMMAND_PRIORITY_HIGH}
      options={options}
      onQueryChange={(next) => {
        setQuery(next ?? "");
        onQuery(next);
      }}
      onOpen={() => setOpen(true)}
      onClose={() => {
        kept.current = [];
        setOpen(false);
        onQuery(null);
      }}
      onSelectOption={(option, replacing, close) => {
        const { id, type, label } = option.value;
        // Message directly leaves no mention in the text: only the To: chip.
        if (type === "direct") {
          replacing?.remove();
          onDirect?.(id);
        } else $putWithSpace(new ChipNode({ kind: "mention", id, type, label }), replacing);
        close();
      }}
      menuRenderFn={(anchor, props) => {
        let at = 0;
        if (empty && !answered && !slow) return null;
        return (
          <Panel anchor={anchor} column={column}>
            {groups.map((group, index) => {
              if (group.items.length === 0 && !group.note) return null;
              return (
                <div key={group.title ?? `results-${index}`} className="contents">
                  {group.title && <MenuHeading>{group.title}</MenuHeading>}
                  {group.items.map((item) => {
                    const row = at++;
                    const option = props.options[row]!;
                    return (
                      <OptionRow key={option.key} option={option} index={row} props={props}>
                        <MentionRow item={item} query={query} />
                      </OptionRow>
                    );
                  })}
                  {group.note && <MenuNote>{group.note}</MenuNote>}
                </div>
              );
            })}
            {/* Until the first reply to the query comes, the last rows stay; with none yet, it's searching. */}
            {empty && <MenuNote>{answered ? MENU_NOTES.noResults : MENU_NOTES.searching}</MenuNote>}
          </Panel>
        );
      }}
    />
  );
}

/**
 * The `/` menu: the agent's commands under their group headings, filtered as typed. One not `instant` goes in as its
 * own chip (a tool's, not a skill's of its name) for the `/` and its query; any other runs (`onRun`), leaving no trace.
 */
export function SlashPlugin({ commands, onRun, onMenu }: Commands) {
  const [query, setQuery] = useState("");
  // Browse and add is the last option while any command matches; with none, Enter stays the field's.
  const options = useMemo(() => {
    const found = commandMatches(commands ?? [], query).map((command) => new Row<SlashCommand | null>(command, command.id));
    return found.length > 0 ? [...found, new Row<SlashCommand | null>(null, "browse")] : found;
  }, [commands, query]);
  const [open, setOpen] = useState(false);
  const slow = useSlow(open && commands === null);
  const column = useColumn();
  if (!column) return null;
  return (
    <LexicalTypeaheadMenuPlugin<Row<SlashCommand | null>>
      parent={column}
      anchorClassName={ANCHOR}
      triggerFn={SLASH}
      commandPriority={COMMAND_PRIORITY_HIGH}
      options={options}
      onQueryChange={(next) => setQuery(next ?? "")}
      onOpen={() => {
        setOpen(true);
        onMenu();
      }}
      onClose={() => setOpen(false)}
      onSelectOption={(option, replacing, close) => {
        const command = option.value;
        if (command?.disabled) return;
        if (command && !command.instant) $putWithSpace(new ChipNode({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label }), replacing);
        else {
          replacing?.remove();
          // After the pick's update, so the command sees the text without its `/`.
          queueMicrotask(() => (command ? onRun(command) : browse()));
        }
        close();
      }}
      menuRenderFn={(anchor, props) => {
        if (commands === null && !slow) return null;
        const last = props.options.at(-1);
        const browsing = last?.value === null ? last : null;
        const rows = browsing ? props.options.slice(0, -1) : props.options;
        return (
          <Panel
            anchor={anchor}
            column={column}
            footer={
              <BrowseFooter>
                {browsing ? (
                  <OptionRow option={browsing} index={rows.length} props={props}>
                    {BROWSE}
                  </OptionRow>
                ) : (
                  <BrowseOption />
                )}
              </BrowseFooter>
            }
          >
            {rows.map((option, index) => {
              const command = option.value!;
              const group = commandHeading(command);
              const previous = index > 0 ? commandHeading(rows[index - 1]!.value!) : null;
              return (
                <div key={option.key} className="contents">
                  {group && group !== previous && <MenuHeading>{group}</MenuHeading>}
                  <OptionRow option={option} index={index} props={props} disabled={command.disabled}>
                    <CommandRow command={command} query={query} />
                  </OptionRow>
                </div>
              );
            })}
            {rows.length === 0 && <MenuNote>{commands ? MENU_NOTES.noCommands : MENU_NOTES.loading}</MenuNote>}
          </Panel>
        );
      }}
    />
  );
}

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
