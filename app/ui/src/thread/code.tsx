import type { ReactNode } from "react";

import { codeFileName, copyWords, FOLDED_LINES, wrapWords, foldWords, isPage, isProse, languageName, LONG_LINES, linesWords, previewWords } from "../../../shared/code";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { ArrowCurvedLeft, ChevronDown, ChevronUp, Code, Eye } from "../icons";
import { CodeFile, CodePage } from "./code-tools";
import { useFindSearching } from "./find-text";
import { useHighlight } from "../../../shared/highlight";
import { foldedCode } from "../../../shared/markdown";
import { useKept } from "./kept";
import "./code.css";

const PRESSED = "aria-pressed:bg-fill-subtle aria-pressed:text-foreground";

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
 * `live`: still being written, so it offers no tool for half its text, and folded it shows its last lines as they come.
 */
export function CodeBlock({
  code,
  language,
  keep,
  title,
  name,
  look = "code",
  live = false,
}: {
  code: string;
  language: string;
  keep: string;
  title?: ReactNode;
  /** The words after its language, which name its file. */
  name?: string;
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
  const shown = folded ? foldedCode(code, FOLDED_LINES, tail) : code;
  const lit = useHighlight(shown, language, live);
  const html = lit.prefix === shown ? lit.html : null;
  // A plain-text block, like a draft to copy, wraps instead of scrolling sideways [D248]; code wraps when asked [D525].
  const prose = isProse(language);
  const [wrap, setWrap] = useKept(`${keep}:wrap`);
  const reply = look === "code" && !live;
  const [page, setPage] = useKept(`${keep}:page`);
  const paged = page && reply && isPage(language, code);
  const canWrap = !prose && look === "code" && !paged;
  return (
    <div data-look={look} className={cx("group/code relative overflow-clip", frame.border, frame.card)}>
      <div className={cx("flex items-center", frame.head)}>
        {title ?? (
          <>
            <Code className="size-icon-sm" />
            <span className="font-medium">{languageName(language)}</span>
          </>
        )}
        {long && <span className="font-normal text-muted-foreground">{linesWords(count)}</span>}
        <div className="ms-auto flex shrink-0 items-center">
          {reply && <CodeFile code={code} name={codeFileName(language, name)} size={frame.button} />}
          {reply && isPage(language, code) && (
            <TooltipIconButton tooltip={previewWords(page)} pressed={page} size={frame.button} className={PRESSED} onClick={() => setPage(!page)}>
              <Eye />
            </TooltipIconButton>
          )}
          {canWrap && (
            <TooltipIconButton tooltip={wrapWords(wrap)} pressed={wrap} size={frame.button} className={PRESSED} onClick={() => setWrap(!wrap)}>
              <ArrowCurvedLeft />
            </TooltipIconButton>
          )}
          {!live && <CopyButton text={code} tooltip={copyWords(false)} copiedTooltip={copyWords(true, long ? count : undefined)} size={frame.button} />}
        </div>
      </div>
      {paged ? <CodePage code={code} /> : <div className="relative">
        <pre data-find-clip={cut || undefined} className={cx("overflow-x-auto font-mono", (prose || wrap) && "break-words whitespace-pre-wrap", frame.pre, cut && "max-h-code-folded overflow-y-hidden")}>
          {html === null ? <code>{shown}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
        </pre>
        {long && !open && <div aria-hidden className={cx("pointer-events-none absolute inset-x-0 h-11.5", tail ? "top-0 bg-linear-to-b" : "bottom-0 bg-linear-to-t", frame.fade)} />}
      </div>}
      {long && !paged && (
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
