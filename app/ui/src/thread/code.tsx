import { type ReactNode, useEffect, useState } from "react";

import { copyWords, FOLDED_LINES, wrapWords, foldWords, isProse, languageName, LONG_LINES, linesWords } from "../../../shared/code";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { ArrowCurvedLeft, ChevronDown, ChevronUp, Code } from "../icons";
import { useFindSearching } from "./find-text";
import { highlight, highlightSync } from "../../../shared/highlight";
import { useKept } from "./kept";
import "./code.css";

/** A reply's code block, a card [D92], or a file change's diff card: the same drawing, each in its own frame. */
export const LOOKS = {
  code: {
    card: "my-4.5 rounded-thread bg-code-card first:mt-0 last:mb-0",
    head: "h-12 gap-2 ps-5 pe-1.5 text-sm text-chat-foreground",
    pre: "px-5 pb-3 text-code",
    fade: "from-code-card",
    border: "border border-code-card-edge",
    button: "icon-code",
  },
  diff: {
    card: "mt-1 rounded-shell",
    head: "min-h-8 gap-2 bg-fill-subtle ps-3 pe-1 text-sm text-action-hover",
    pre: "px-3 text-diff",
    fade: "from-background",
    border: "border border-border",
    button: "icon-xs",
  },
} as const;

/**
 * A fenced code block: its language and copy over the code, coloured once it settles, folded when long.
 * `title` stands in for the language's icon and name; `look` "diff" draws it as a file change's diff card.
 * `live`: still being written, so it offers no copy of half its text, and folded it shows its last lines as they come.
 */
export function CodeBlock({
  code,
  language,
  keep,
  title,
  look = "code",
  live = false,
}: {
  code: string;
  language: string;
  keep: string;
  title?: ReactNode;
  look?: keyof typeof LOOKS;
  live?: boolean;
}) {
  const frame = LOOKS[look];
  const [open, setOpen] = useKept(keep);
  const count = code.split("\n").length;
  const long = count > LONG_LINES;
  // Folded, only the lines on show are drawn and coloured, so a huge block costs no more than a short one; while
  // find searches, all of them, cut to the fold, so they are found (find.tsx opens it to go to one).
  const searched = useFindSearching();
  const cut = long && !open && searched;
  const folded = long && !open && !searched;
  // While it streams, the fold keeps to its newest lines so the writing stays in view; settled, to its first.
  const tail = folded && live;
  const shown = !folded ? code : tail ? code.split("\n").slice(-FOLDED_LINES).join("\n") : code.split("\n", FOLDED_LINES).join("\n");
  const html = useHighlight(shown, language, live);
  // A plain-text block, like a draft to copy, wraps instead of scrolling sideways [D248]; code wraps when asked [D525].
  const prose = isProse(language);
  const [wrap, setWrap] = useKept(`${keep}:wrap`);
  const canWrap = !prose && look === "code";
  return (
    <div data-look={look} className={cx("relative overflow-clip", frame.border, frame.card)}>
      <div className={cx("flex items-center", frame.head)}>
        {title ?? (
          <>
            <Code className="size-icon-sm" />
            <span className="font-medium">{languageName(language)}</span>
          </>
        )}
        {long && <span className="font-normal text-muted-foreground">{linesWords(count)}</span>}
        {canWrap && (
          <TooltipIconButton
            tooltip={wrapWords(wrap)}
            pressed={wrap}
            size={frame.button}
            className="ms-auto aria-pressed:bg-fill-subtle aria-pressed:text-foreground"
            onClick={() => setWrap(!wrap)}
          >
            <ArrowCurvedLeft />
          </TooltipIconButton>
        )}
        {!live && <CopyButton text={code} tooltip={copyWords(false)} copiedTooltip={copyWords(true, long ? count : undefined)} size={frame.button} className={canWrap ? undefined : "ms-auto"} />}
      </div>
      <div className="relative">
        <pre data-find-clip={cut || undefined} className={cx("overflow-x-auto font-mono", (prose || wrap) && "break-words whitespace-pre-wrap", frame.pre, cut && "max-h-code-folded overflow-y-hidden")}>
          {html === null ? <code>{shown}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
        </pre>
        {long && !open && <div aria-hidden className={cx("pointer-events-none absolute inset-x-0 h-11.5", tail ? "top-0 bg-linear-to-b" : "bottom-0 bg-linear-to-t", frame.fade)} />}
      </div>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          data-kept={keep}
          onClick={() => setOpen(!open)}
          className="flex h-control-md w-full cursor-pointer items-center gap-1.5 border-t border-divider px-3 text-xs text-muted-foreground transition-colors hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring"
        >
          {open ? <ChevronUp className="size-icon-sm" /> : <ChevronDown className="size-icon-sm" />}
          {foldWords(open, count, tail)}
        </button>
      )}
    </div>
  );
}

/** The highlighter's escaped HTML for `code`: instant when cached/loaded (and short while live), async otherwise. */
function useHighlight(code: string, language: string, live: boolean): string | null {
  const immediate = !live || code.length <= 4000 ? highlightSync(code, language) : undefined;
  const [done, setDone] = useState<{ code: string; language: string; html: string | null } | null>(null);
  useEffect(() => {
    if (!language || immediate !== undefined) return;
    let active = true;
    const run = () => {
      void highlight(code, language).then(
        (html) => active && setDone({ code, language, html }),
        () => active && setDone({ code, language, html: null }),
      );
    };
    if (!live) {
      run();
      return () => {
        active = false;
      };
    }
    const timer = window.setTimeout(run, 120);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [code, language, live, immediate]);
  if (immediate !== undefined) return immediate;
  return done?.code === code && done.language === language ? done.html : null;
}
