import { Fragment, type ReactNode } from "react";

import { briefFacts } from "../../../shared/review";
import { NO_TURN_WORDS } from "../../../shared/words";
import { cx } from "../components/cx";
import { plural, type Tone } from "../panel/words";
import { Counts } from "./hunks";
import type { FileFlag, NoTurn, Review } from "./types";

/**
 * Review's brief (D1188): what changed, which files want a look first, and the session's last test or build run, as
 * facts, never verdicts: "finished without errors", never "tests pass". Rust sends the structure, these write the words (D65), and
 * the card uses the same ones, so the two never disagree (D1199). A `name` in backticks is drawn as
 * code by `Ticks`.
 */

/** A flagged file's own fact, beside its name: "lost 12 lines", "lock file". */
export function fileFact(flag: FileFlag): string {
  if (flag.kind === "test") return flag.deleted ? "test deleted" : `test lost ${plural(flag.removed, "line")}`;
  return { lock: "lock file", manifest: "dependency manifest", build: "CI or build config", migration: "migration" }[flag.kind];
}

/** Last turn or a night with nothing to compare: Rust's reason in words (D30). */
export function noTurnWords(why: NoTurn): string {
  return NO_TURN_WORDS[why];
}

/** Words with `name`s drawn as code. */
function Ticks({ text }: { text: string }) {
  return text.split("`").map((part, index) => (index % 2 === 1 ? <code key={index} className="font-mono">{part}</code> : <Fragment key={index}>{part}</Fragment>));
}

const TONE: Record<Tone, string> = { quiet: "", good: "text-success", warn: "text-warning", bad: "text-destructive" };

/**
 * The strip at the top of the Review tab (D1188), as w67's summary drew it: one fact a line. Its loading, error and
 * disconnected states are the tab's (D30).
 */
export function BriefStrip({ review }: { review: Review }) {
  const line = (key: string, tone: Tone, children: ReactNode) => (
    <span key={key} className={cx("flex min-w-0 items-center gap-1.5", TONE[tone])}>
      {children}
    </span>
  );
  return (
    <div data-slot="review-brief" className="flex shrink-0 flex-col gap-1 border-b border-divider bg-fill-faint px-3 py-2.5 text-xs text-muted-foreground">
      {line(
        "size",
        "quiet",
        <>
          {plural(review.files.length, "file")} · <Counts insertions={review.insertions} deletions={review.deletions} />
        </>,
      )}
      {briefFacts(review).map((fact, index) => line(String(index), fact.tone, <span className="truncate"><Ticks text={fact.text} /></span>))}
    </div>
  );
}
