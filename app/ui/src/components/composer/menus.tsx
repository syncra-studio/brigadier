import { type ComponentProps, type ReactNode, useLayoutEffect, useState } from "react";

import { Plus } from "../../icons";
import { openExtensions } from "../../settings/plugins-nav";
import { cx } from "../cx";
import { itemClasses, MenuRow } from "../menu";
import { spacingPx } from "../tooltip";
import { CommandKindIcon, MentionKindIcon } from "./kind-icons";
import { ToolIcon } from "./tools";
import { matchedRuns } from "../../../../shared/session/composer";
import { type CommandKind, fuzzyMatch, type Mention, type MentionAnswer } from "../../../../shared/menus";
export { fuzzyMatch };
export type { Mention };

/**
 * What the `@` menu shows: Rust's latest replies, echoing the query they answer, asked for as the query changes
 * (`onQuery(null)`: the menu closed). A reply to an older query is dropped. `files` comes on its own: null, still listing.
 */
export type Mentions = {
  results: { rest: MentionAnswer; files: MentionAnswer | null } | null;
  onQuery: (query: string | null) => void;
  /** A "Message directly" row was picked: the next message goes to that worker. */
  onDirect?: (worker: string) => void;
};

/** A command of the `/` menu, from the agent's adapter. PROPOSED. */
export type SlashCommand = {
  id: string;
  label: string;
  /** Its name on its row when it isn't its label's: a plugin's own (`/figma-use`), a server's ("Google Drive"). */
  title?: string;
  name?: string;
  /** The plugin it's from, at its row's end. */
  plugin?: string;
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

/**
 * `commands` null: not listed yet (the menu says it's loading, never "No commands"). `onMenu`: a menu of them opened.
 * `picks`: the user's latest in the `/` and `@` menus, newest first; `onPicked` keeps one more.
 */
export type Commands = { commands: SlashCommand[] | null; onRun: (command: SlashCommand) => void; onMenu: () => void; picks: readonly string[]; onPicked: (pick: string) => void };

/** A row's name in white, the letters the query matched in bold (`hit`: their class, a model chip's also bright). */
export function MatchedText({ text, query, hit: hitClass = "font-semibold" }: { text: string; query: string; hit?: string }) {
  const runs = matchedRuns(text, query);
  if (!runs) return text;
  return runs.map((each) => (
    <span key={each.from} className={cx(each.hit && hitClass)}>
      {each.text}
    </span>
  ));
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
  const [place, setPlace] = useState<Record<`data-${string}`, string | number | undefined> | null>(null);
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
        "data-side": below ? "bottom" : "top",
        "data-left": at.left - column.left,
        "data-width": at.width,
        "data-room": room,
        "data-top": below ? at.bottom - column.top + gap : undefined,
        "data-bottom": below ? undefined : column.bottom - at.top + gap,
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

const menusOver = new WeakMap<HTMLElement, number>();

/**
 * The three composer menus' panel (`@`, `/` and +): the app's glass, as wide as the card and 4px from it, above it or
 * below as `usePlace` says (over the rail, hidden meanwhile); its rows scroll past 10.5, `top` (+'s filter) and
 * `footer` (Browse and add) stay put. `steps`: `@`'s and `/`'s, taller, `top` and `footer` edge to edge. Headings and notes are `MenuHeading` and `MenuNote`.
 */
export function ComposerMenu({ column, children, top, footer, list, steps }: { column: HTMLElement; steps?: boolean; children: ReactNode; top?: ReactNode; footer?: ReactNode; list?: ComponentProps<"div"> }) {
  const place = usePlace(column);
  const over = (place?.["data-side"] ?? "top") === "top";
  useLayoutEffect(() => {
    if (!over) return;
    menusOver.set(column, (menusOver.get(column) ?? 0) + 1);
    column.setAttribute("data-menu-over", "");
    return () => {
      const left = (menusOver.get(column) ?? 1) - 1;
      if (left > 0) menusOver.set(column, left);
      else {
        menusOver.delete(column);
        column.removeAttribute("data-menu-over");
      }
    };
  }, [column, over]);
  return (
    <div
      data-slot="composer-menu"
      data-side="top"
      data-steps={steps || undefined}
      {...place}
      // A press anywhere but its filter keeps the keyboard where it is (the field, or the filter).
      onMouseDown={(event) => event.target instanceof HTMLInputElement || event.preventDefault()}
      // Unlabelled inside Lexical's anchor, which is the listbox the field's aria-controls names.
      // Measured before it's first painted, so it's never hidden: the + menu's filter takes the keyboard as it mounts.
      className={cx("absolute z-popup composer-menu-at flex cursor-default flex-col overflow-hidden rounded-menu text-foreground glass outline-none", !steps && "p-1")}
    >
      {top}
      <div data-slot="composer-menu-list" {...list} className={cx("flex min-h-0 flex-col overflow-y-auto", steps && "max-h-96 scroll-py-1 p-1")}>
        {children}
      </div>
      {footer}
    </div>
  );
}

// The rows' size, 8px above a heading and 4px under it, 4px above the list's first [D332].
export const MenuHeading = ({ children }: { children: ReactNode }) => <p className="px-2 pt-2 pb-1 text-label text-muted-foreground list-top:pt-1">{children}</p>;
export const MenuNote = ({ children }: { children: ReactNode }) => <p className="flex min-h-menu-item items-center px-2 text-label text-muted-foreground">{children}</p>;


/** A mention's row: its kind's icon, the name (matched letters bright), its folder in grey after it; a chat, tagged. */
export function MentionRow({ item, query }: { item: Mention; query: string }) {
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
export function CommandRow({ command, query }: { command: SlashCommand; query: string }) {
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
export function ComposerMenuOption({ selected, disabled, className, ...props }: ComponentProps<"div"> & { selected: boolean; disabled?: boolean }) {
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
export const BROWSE = <MenuRow icon={<Plus />} title="Browse and add" detail="Services, skills, MCP servers and extensions" />;
export const browse = () => openExtensions("catalog");
export function BrowseFooter({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col">
      <div role="separator" className="mx-1 my-1 h-px bg-border" />
      {children}
    </div>
  );
}
/** Where the pointer last moved over a menu row. */
const pointer = { x: -1, y: -1 };
/** A move, as the old app's rows, and a real one: a list scrolled by the arrows under a still pointer keeps the
 * arrows' row, though the browser says the pointer moved onto another [D2105]. */
export function moved(event: { clientX: number; clientY: number }): boolean {
  if (event.clientX === pointer.x && event.clientY === pointer.y) return false;
  Object.assign(pointer, { x: event.clientX, y: event.clientY });
  return true;
}
