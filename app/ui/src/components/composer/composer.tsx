import { Button as BaseButton } from "@base-ui/react/button";
import { type ComponentProps, type MouseEvent, type ReactNode, useLayoutEffect, useRef } from "react";

import { Plus } from "../../icons";
import { cx } from "../cx";
import { TooltipIconButton, type TooltipIconButtonProps } from "../icon-button";
import { Kbd } from "../kbd";
import { ComposerRail } from "./rail";
import { COMPOSER_WORDS } from "../../../../shared/session/composer";

/**
 * The column, the thread's rows and the composer alike, so their edges line up: 736 of text inside 16 each side,
 * centred (box-content, so the reading width is the text's) [D84].
 */
export const COLUMN = "mx-auto box-content max-w-reading px-4";

/**
 * The composer's column under the thread (below its scroller, not over it): the thread's column, its card's edges on
 * the thread's text edges [D208], its bottom as far up the page's panel as the panel is in the frame
 * [D55 D823]. What sits above the card (the rail, a decision) stacks in it too.
 */
function Composer({ className, isolated, ...props }: ComponentProps<"div"> & { isolated?: boolean }) {
  // A block in a full-width box inside the thread's scrollbar gutters, as the thread's rows are, so its box-content column
  // fills the same width theirs does.
  // Raised over the thread's bottom fade and jump button: the reading column's translate (summary-column) makes the
  // column a layer of its own, which would draw its `@` and `/` menus under them [D332].
  // In a thread (`isolated`), a backdrop root over `ground-fill` stops the strips' 38px glass blur from sampling the thread tail above.
  return (
    <div className={cx("w-full shrink-0 px-scrollbar pb-3", isolated && "@container/composer relative z-20 isolate ground-fill")}>
      <div data-slot="composer" className={cx(COLUMN, "relative z-20 flex flex-col", className)} {...props} />
    </div>
  );
}

/** A click in the card's empty space puts the cursor in its field, as a click in the text would. */
function focusField(event: MouseEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement;
  if (target !== event.currentTarget && target.dataset["slot"] !== "composer-footer") return;
  event.preventDefault();
  event.currentTarget.querySelector<HTMLElement>("[contenteditable]")?.focus();
}

/** The card: the field over its footer. */
function ComposerCard({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-card"
      onMouseDown={focusField}
      className={cx("relative flex w-full cursor-text flex-col gap-1 rounded-composer p-2 glass", className)}
      {...props}
    />
  );
}

/**
 * The field and its buttons. `line`: one row, + (`tools`) then the field, then its buttons (`children`), till the words
 * take a second line. Then the field has the card's full width over a row of them, until it's empty again. Its height
 * eases from one to the next (composer-row). Else the field over its footer. One tree for both, so a chat moved from its
 * tab to the Mockups canvas keeps its field, caret and dictation. In a narrow split, buttons that don't fit go under the tools.
 */
function FieldRow({ line, field, tools, children }: { line: boolean; field: ReactNode; tools: ReactNode; children: ReactNode }) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!line) return;
    const at = row.current!;
    const [box, buttons] = at.children as unknown as [HTMLElement, HTMLElement];
    const words = box.querySelector<HTMLElement>("[contenteditable]")!;
    const fit = () => {
      const style = getComputedStyle(words);
      const tall = words.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) > parseFloat(style.lineHeight) * 1.5;
      const grown = tall || (at.dataset["grown"] !== undefined && Boolean(words.textContent || words.querySelector("[data-lexical-decorator]")));
      if ((at.dataset["grown"] !== undefined) !== grown) at.toggleAttribute("data-grown", grown);
      const next = String(grown ? box.offsetHeight + buttons.offsetHeight : Math.max(box.offsetHeight, buttons.offsetHeight));
      if (at.dataset["height"] !== next) at.dataset["height"] = next;
    };
    fit();
    // Eased only from here on: mounting, it takes its height at once, not from nothing (the style read first fixes it).
    void at.offsetHeight;
    at.toggleAttribute("data-ready", true);
    // ResizeObserver catches wrapping to a second line; MutationObserver catches clearing back to empty while grown.
    const typed = new MutationObserver(() => {
      if (at.dataset["grown"] !== undefined) fit();
    });
    typed.observe(words, { childList: true, characterData: true, subtree: true });
    const sized = new ResizeObserver(fit);
    sized.observe(words);
    return () => {
      typed.disconnect();
      sized.disconnect();
      for (const name of ["data-grown", "data-height", "data-ready"]) at.removeAttribute(name);
    };
  }, [line]);
  return (
    <div ref={row} className={line ? "composer-row" : "contents"}>
      <div className={line ? "min-w-0" : "contents"}>{field}</div>
      <div data-slot="composer-footer" className={cx(!line && "relative flex items-center gap-1")}>
        <div className={line ? "flex items-center" : "flex min-w-0 flex-1 flex-wrap items-center gap-0.5 @max-card-narrow/composer:max-w-full @max-card-narrow/composer:flex-none"}>{tools}</div>
        <div className={line ? "col-start-3 flex items-center gap-1" : "contents @max-card-narrow/composer:ms-auto @max-card-narrow/composer:flex @max-card-narrow/composer:min-w-0 @max-card-narrow/composer:items-center @max-card-narrow/composer:gap-1"}>{children}</div>
      </div>
    </div>
  );
}

/** The + button that opens the add menu (Files and more). */
export function PlusButton(props: Omit<TooltipIconButtonProps, "tooltip" | "size" | "children">) {
  return (
    // A white + [D207].
    <TooltipIconButton tooltip={COMPOSER_WORDS.add} look="bar" {...props}>
      <Plus />
    </TooltipIconButton>
  );
}

/**
 * A picker's trigger or a chip in the footer: muted words and an icon on a capsule that fills on hover or open. `shrinks`:
 * one with a long name (where, the model) gives way to its neighbours, its words cut, rather than spilling over them.
 */
export function ComposerPill({ className, shrinks, ...props }: Omit<BaseButton.Props, "className"> & { className?: string; shrinks?: boolean }) {
  return (
    <BaseButton
      type="button"
      className={cx(
        "inline-flex h-control-xs min-w-0 cursor-pointer items-center gap-1 rounded-capsule px-2 text-xs text-muted-foreground @max-card-narrow/composer:px-1.5",
        "transition hover:bg-fill aria-expanded:bg-fill focus-visible:focus-ring motion-safe:active:scale-press-button",
        "disabled:cursor-not-allowed disabled:opacity-disabled svg:size-icon-sm svg:shrink-0",
        !shrinks && "shrink-0",
        className,
      )}
      {...props}
    />
  );
}

/** The hairline between the footer's pills. */
export function PillDivider() {
  return <span aria-hidden className="mx-1 h-icon-md w-px shrink-0 bg-input @max-card-narrow/composer:hidden" />;
}

/**
 * The one composer Home and a session mount [D2108]: the rail over the card, the card's tiles over
 * its field (`children`), and the footer in the old app's order: + and the permission pill side by side, then
 * `status`, the model, the mic and Send [D2106, D2111, D152]. `above` (an approval) takes the card's place
 * while `hidden`; `after` holds its dialogs. With `line` (Home's, and the Mockups canvas's with nothing in it), the card is
 * one row till its words wrap (FieldRow), and `line` goes under it.
 */
export function SharedComposer({
  rail,
  above,
  hidden,
  tiles,
  plus,
  level,
  status,
  model,
  voice,
  send,
  after,
  shell,
  isolated,
  line,
  children,
  ...card
}: Pick<ComponentProps<"div">, "onDragOver" | "onDrop" | "children"> & Partial<Record<"rail" | "above" | "tiles" | "plus" | "level" | "status" | "model" | "voice" | "send" | "after" | "line", ReactNode>> & { hidden?: boolean; /** A shell command is typed: nothing attached, no permission or model pick. */ shell?: boolean; /** Thread composer on an opaque ground: isolates its glass strips from the thread tail above. */ isolated?: boolean }) {
  return (
    <Composer isolated={isolated}>
      <ComposerRail>{rail}</ComposerRail>
      {above}
      <ComposerCard className={cx(hidden && "hidden", shell && "ring-1 ring-link", !line && "pill-only:hidden")} {...card} {...(shell && { onDragOver: undefined, onDrop: undefined })}>
        {tiles}
        <FieldRow
          line={Boolean(line)}
          field={children}
          tools={
            shell ? (
              <span className="flex h-control-sm min-w-0 items-center gap-2 px-2 text-sm">
                <span className="truncate text-link">{COMPOSER_WORDS.shell}</span>
                <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                  <Kbd>Esc</Kbd> to exit
                </span>
              </span>
            ) : (
              <>
                {plus}
                {level}
              </>
            )
          }
        >
          {status}
          {!shell && model}
          {!shell && voice}
          {send}
        </FieldRow>
      </ComposerCard>
      {line}
      {after}
    </Composer>
  );
}
