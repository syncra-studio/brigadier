import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { LexicalTypeaheadMenuPlugin, MenuOption, type MenuRenderFn, type MenuTextMatch } from "@lexical/react/LexicalTypeaheadMenuPlugin";
import { mergeRegister } from "@lexical/utils";
import { $getSelection, $isRangeSelection, $isTextNode, COMMAND_PRIORITY_CRITICAL, COMMAND_PRIORITY_HIGH, KEY_ARROW_LEFT_COMMAND, KEY_ARROW_RIGHT_COMMAND, KEY_BACKSPACE_COMMAND, KEY_ENTER_COMMAND, KEY_TAB_COMMAND, type TextNode } from "lexical";
import { type ReactNode, type RefObject, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ArrowCurvedRight, Chat, ChevronLeft, ChevronRight, CodeSquareSlash, Folder, Globe, Mcp, RobotHead, Search, StickyNote, Tools, ToolsSkills } from "../../icons";
import { TeamGlyph } from "../../icons/worker-glyphs";
import { matchedRuns, MENU_NOTES } from "../../../../shared/session/composer";
import { commandName, type MenuRow, type MenuView, mentionHint, mentionView, pathLike, pickOf, slashView } from "../../../../shared/menus";
import { Kbd } from "../kbd";
import { $putWithSpace, ChipNode } from "./chip";
import { COMMAND_TONES, CommandKindIcon, MentionKindIcon, NOTE_TONE } from "./kind-icons";
import { type Commands, ComposerMenu, ComposerMenuOption, MatchedText, type Mentions, MenuNote, moved, type SlashCommand } from "./menus";
import { ToolIcon } from "./tools";

type Step = MenuRow<SlashCommand>;
type View = MenuView<SlashCommand>;
/** What the menu draws, for the query and section it answers. */
type Drawn = { view: View; query: string; at: string | null };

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
const TRIGGERS = { "@": wordTrigger("@"), "/": wordTrigger("/") };

class Option extends MenuOption {
  constructor(readonly row: Step) {
    super(row.key);
  }
}
const steps = (row: Step) => row.type === "section" || row.type === "everywhere";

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

/** A section's icon, as its rows' where they share one. */
function SectionIcon({ id }: { id: string }) {
  if (id === "command") return <CodeSquareSlash aria-hidden className={COMMAND_TONES.command} />;
  if (id === "skill") return <ToolsSkills aria-hidden className={COMMAND_TONES.skill} />;
  if (id === "tool") return <Tools aria-hidden className={COMMAND_TONES.tool} />;
  if (id === "mcp" || id === "prompt") return <Mcp aria-hidden className={COMMAND_TONES[id]} />;
  if (id === "worker") return <TeamGlyph />;
  if (id === "note") return <StickyNote aria-hidden className={NOTE_TONE} />;
  const Icon = id === "direct" ? ArrowCurvedRight : id === "chat" ? Chat : id === "tab" ? Globe : id.startsWith("from:") ? RobotHead : Folder;
  return <Icon aria-hidden className="text-muted-foreground" />;
}

/** `text` with the letters typed bright and the rest grey; as it is where it doesn't hold them. */
const Marked = ({ text, query }: { text: string; query: string }) =>
  query && matchedRuns(text, query) ? (
    <span className="text-muted-foreground">
      <MatchedText text={text} query={query} hit="font-semibold text-chat-title" />
    </span>
  ) : (
    text
  );

/** A pick's row: its icon, its name in a column, what it is in grey, and at the end its state, time or plugin. */
function PickRow({ icon, name, detail, hint, query }: { icon: ReactNode; name: string; detail?: string | null; hint?: string | null; query: string }) {
  // Found by its folder or its plugin, not its name: those letters are marked there.
  const other = query && !matchedRuns(name, query) ? query.toLowerCase() : null;
  const inHint = other && hint?.toLowerCase().includes(other);
  const inDetail = other && !inHint && detail?.toLowerCase().includes(other);
  return (
    <>
      <span className="flex size-icon-md shrink-0 items-center justify-center">{icon}</span>
      <span className="w-44 shrink-0 truncate"><Marked text={name} query={query} /></span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{detail && <Marked text={detail} query={inDetail ? query : ""} />}</span>
      {hint && <span className="shrink-0 text-xs text-muted-foreground"><Marked text={hint} query={inHint ? query : ""} /></span>}
    </>
  );
}

function RowContent({ row, query }: { row: Step; query: string }) {
  if (row.type === "mention") {
    const { item } = row;
    return <PickRow icon={<MentionKindIcon type={item.type} id={item.id} label={item.label} />} name={item.name ?? item.label} detail={item.detail} hint={mentionHint(item, Date.now())} query={query} />;
  }
  if (row.type === "command") {
    const { command } = row;
    return <PickRow icon={command.kind === "tool" ? <ToolIcon id={command.id} /> : <CommandKindIcon kind={command.kind} icon={command.icon} />} name={commandName(command)} detail={command.description} hint={command.plugin ?? command.hint} query={query} />;
  }
  const more = row.type === "section" && row.more;
  return (
    <>
      {!more && <span className="flex size-icon-md shrink-0 items-center justify-center">{row.type === "section" ? <SectionIcon id={row.id} /> : <Search aria-hidden className="text-muted-foreground" />}</span>}
      <span className={more ? "truncate text-muted-foreground" : "truncate"}>{row.type === "section" ? row.label : "Search everywhere"}</span>
      <span className="flex-1 text-muted-foreground tabular-nums">{row.count}</span>
      <ChevronRight aria-hidden className="text-muted-foreground" />
    </>
  );
}

const Hint = ({ keys, children, end }: { keys: string[]; children: ReactNode; end?: boolean }) => (
  <span className={end ? "ms-auto flex items-center gap-1.5" : "flex items-center gap-1.5"}>
    <span className="flex gap-0.5">{keys.map((key) => <Kbd key={key}>{key}</Kbd>)}</span>
    {children}
  </span>
);

/**
 * The menu's rows, in Lexical's anchor (the listbox its aria-controls names). The anchor is `display: contents` in the
 * card's column, so the panel sits by the card, not at the caret Lexical places it.
 */
function Steps({ anchor, column, drawn, options, menu, selected, onStep, onBack }: { anchor: HTMLElement; column: HTMLElement; drawn: Drawn; options: Option[]; menu: Parameters<MenuRenderFn<Option>>[1]; selected: RefObject<number | null>; onStep: (row: Step) => void; onBack: () => void }) {
  const { view, query, at } = drawn;
  const { selectedIndex, setHighlightedIndex } = menu;
  const list = useRef<HTMLDivElement>(null);
  const pointed = useRef(false);
  // The highlight stays on its row as rows come in around it (the files, a fresh list), starts at the top of another
  // view, and stepping back out lands on the section left.
  const marked = useRef({ options, query, at, key: options[0]?.key });
  useLayoutEffect(() => {
    const was = marked.current;
    let index = selectedIndex ?? 0;
    if (was.options !== options) {
      const same = was.query === query && was.at === at;
      index = Math.max(0, options.findIndex(({ key, row }) => (same ? key === was.key : was.at !== null && at === null && was.query === query && row.type === "section" && row.id === was.at)));
      if (index !== selectedIndex) setHighlightedIndex(index);
    }
    marked.current = { options, query, at, key: options[index]?.key };
    selected.current = options.length ? index : null;
    if (pointed.current) return void (pointed.current = false);
    if (index === 0) list.current?.scrollTo({ top: 0 });
    else list.current?.querySelector(`#typeahead-item-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [options, selectedIndex]);
  useEffect(() => () => void (selected.current = null), []);

  let index = 0;
  const rows = options.map((option) => option.row);
  return createPortal(
    <ComposerMenu
      column={column}
      steps
      list={{ ref: list }}
      top={
        view.section && (
          <button type="button" tabIndex={-1} aria-label={`Back from ${view.section.title}`} onClick={onBack} className="flex h-9 shrink-0 cursor-pointer items-center gap-2 border-b border-divider px-3 text-start text-label hover:bg-fill-subtle">
            <ChevronLeft aria-hidden className="size-icon-md text-muted-foreground" />
            <span className="font-semibold text-chat-title">{view.section.title}</span>
            <span className="text-muted-foreground tabular-nums">{view.section.count}</span>
          </button>
        )
      }
      footer={
        <div aria-hidden className="flex h-8 shrink-0 items-center gap-4 border-t border-divider px-3 text-xs text-muted-foreground">
          {rows.length > 0 && <Hint keys={["↑", "↓"]}>Move</Hint>}
          {rows.some((row) => !steps(row)) && <Hint keys={["↵"]}>Pick</Hint>}
          {rows.some(steps) && <Hint keys={["→"]}>Open</Hint>}
          {view.section && <Hint keys={["←"]}>Back</Hint>}
          <Hint keys={["Esc"]} end>Close</Hint>
        </div>
      }
    >
      {view.blocks.map((block, at) => (
        <div key={block.title ?? `block-${at}`} role="group" aria-label={block.title} className="flex shrink-0 flex-col">
          {block.title && <p className={at === 0 ? "px-2 pt-1 pb-1 text-label text-muted-foreground" : "px-2 pt-3 pb-1 text-label text-muted-foreground"}>{block.title}</p>}
          {block.note && <MenuNote>{block.note}</MenuNote>}
          {block.rows.map((row) => {
            const here = index++;
            const option = options[here]!;
            return (
              <ComposerMenuOption
                key={row.key}
                ref={(element) => option.setRefElement(element)}
                // The id Lexical's aria-activedescendant names.
                id={`typeahead-item-${here}`}
                selected={selectedIndex === here}
                disabled={row.type === "command" && row.command.disabled}
                onMouseMove={(event) => {
                  if (!moved(event) || selectedIndex === here) return;
                  pointed.current = true;
                  setHighlightedIndex(here);
                }}
                onClick={() => (steps(row) ? onStep(row) : menu.selectOptionAndCleanUp(option))}
              >
                <RowContent row={row} query={query} />
              </ComposerMenuOption>
            );
          })}
        </div>
      ))}
    </ComposerMenu>,
    anchor,
  );
}

/**
 * The `/` and `@` menus: a few likely picks, then a row for each section. → or Enter steps into one, ← or Backspace
 * back out; typing searches everything, or the section stepped into. A pick goes in as its chip for the `/` or `@` and
 * what's typed; a command that's `instant` runs, and Message directly only says who the next message goes to.
 */
export function StepMenu({ char, commands, mentions }: { char: "/" | "@"; commands?: Commands; mentions?: Mentions }) {
  const [editor] = useLexicalComposerContext();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const asked = useRef<string | null>(null);
  const selected = useRef<number | null>(null);
  const all = commands?.commands ?? null;
  const picks = commands?.picks;
  const results = mentions?.results?.rest.query === query ? mentions.results : null;
  // A path is looked for among the files: a moment for them to come first, so they land above nothing already marked.
  const holding = useSlow(open && !!results && !results.files && pathLike(query));
  const now = useMemo(() => {
    if (char === "/") return all && slashView(all, picks ?? [], at, query);
    if (!results || (!results.files && pathLike(query) && !holding)) return null;
    return mentionView(results.rest, results.files, all, at, query);
  }, [char, all, picks, results, at, query, holding]);

  // Until what's typed is answered the last view stays, but Enter picks nothing from it; long enough, it says so.
  const kept = useRef<Drawn | null>(null);
  const ready = !!now && !now.waiting;
  if (ready) kept.current = { view: now, query, at };
  const slow = useSlow(open && !ready);
  const waits = slow && !ready && (!kept.current || !!now);
  const waiting = useMemo((): Drawn => ({ view: { blocks: [{ rows: [], note: char === "/" ? MENU_NOTES.loading : MENU_NOTES.searching }], section: now?.section, waiting: true }, query, at }), [char, now, query, at]);
  const drawn = waits ? waiting : kept.current;
  const options = useMemo(() => drawn?.view.blocks.flatMap((block) => block.rows.map((row) => new Option(row))) ?? [], [drawn?.view]);

  const step = (row: Step) => {
    if (row.type !== "section") return setAt(null);
    if (!row.named || !query) return setAt(row.id);
    // Found by its own name: what's typed named the section, and searches nothing in it.
    editor.update(
      () => {
        const selection = $getSelection();
        const node = $isRangeSelection(selection) ? selection.anchor.getNode() : null;
        if ($isRangeSelection(selection) && $isTextNode(node)) node.spliceText(selection.anchor.offset - query.length, query.length, "", true);
      },
      { onUpdate: () => setAt(row.id) },
    );
  };
  const back = () => setAt(null);

  /** The keys the menu needs, before the field and Lexical's own menu: true, this one was. The rest move the caret, delete and send as ever. */
  const press = useEffectEvent((key: "in" | "out" | "erase" | "pick", event: KeyboardEvent | null): boolean => {
    if (!event || event.isComposing || event.shiftKey || (key !== "pick" && (event.altKey || event.ctrlKey || event.metaKey))) return false;
    const row = selected.current === null ? undefined : options[selected.current]?.row;
    const inside = !!drawn?.view.section;
    const act = () => {
      if (key === "out") return inside ? (back(), true) : !query;
      if (key === "erase") return inside && !query && (back(), true);
      // Nothing of a view left behind; with nothing drawn but a note, Enter is the field's.
      if (!ready || asked.current !== query) return key === "pick" && !(waits && options.length === 0);
      return !!row && steps(row) && (step(row), true);
    };
    if (!act()) return false;
    event.preventDefault();
    return true;
  });
  useEffect(() => {
    if (!open) return;
    return mergeRegister(
      editor.registerCommand(KEY_ARROW_RIGHT_COMMAND, (event) => press("in", event), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ARROW_LEFT_COMMAND, (event) => press("out", event), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_BACKSPACE_COMMAND, (event) => press("erase", event), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_ENTER_COMMAND, (event) => press("pick", event), COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_TAB_COMMAND, (event) => press("pick", event), COMMAND_PRIORITY_CRITICAL),
    );
  }, [editor, open]);

  const pick = (row: Step, replacing: TextNode | null) => {
    if (row.type === "command") {
      const { command } = row;
      if (command.disabled) return false;
      if (!command.instant) $putWithSpace(new ChipNode({ kind: "command", id: command.id, type: command.kind, label: command.chip ?? command.label }), replacing);
      else {
        replacing?.remove();
        // After the pick's update, so the command sees the text without its `/`.
        queueMicrotask(() => commands?.onRun(command));
      }
    } else if (row.type === "mention") {
      const { id, type, label } = row.item;
      // Message directly leaves no mention in the text: only the To: chip.
      if (type === "direct") {
        replacing?.remove();
        mentions?.onDirect?.(id);
      } else $putWithSpace(new ChipNode({ kind: "mention", id, type, label }), replacing);
    }
    const picked = pickOf(row);
    if (picked) queueMicrotask(() => commands?.onPicked(picked));
    return true;
  };

  const ask = (next: string | null) => {
    if (next === asked.current) return;
    asked.current = next;
    mentions?.onQuery(next);
  };
  const column = useColumn();
  if (!column) return null;
  return (
    <LexicalTypeaheadMenuPlugin<Option>
      parent={column}
      anchorClassName="contents!"
      triggerFn={TRIGGERS[char]}
      commandPriority={COMMAND_PRIORITY_HIGH}
      options={options}
      onQueryChange={(next) => {
        setQuery(next ?? "");
        ask(next);
      }}
      onOpen={() => {
        setOpen(true);
        commands?.onMenu();
      }}
      onClose={() => {
        kept.current = null;
        setOpen(false);
        setAt(null);
        ask(null);
      }}
      onSelectOption={(option, replacing, close) => {
        if (steps(option.row)) step(option.row);
        else if (pick(option.row, replacing)) close();
      }}
      menuRenderFn={(anchor, menu) => anchor.current && drawn && <Steps anchor={anchor.current} column={column} drawn={drawn} options={options} menu={menu} selected={selected} onStep={step} onBack={back} />}
    />
  );
}
