import { useThread } from "../../daemon";
import { Lightbulb, Mcp } from "../../icons";
import type { Item, StepKind, Turn, Work, WorkFold } from "../../thread/item";
import { type Group, shutKey, workKey } from "../../thread/lines";
import { groupWords, ORDER, useSecond } from "../../thread/words";
import { workHeaderWords } from "../../../../shared/words";
import { cx } from "../cx";
import { Markdown } from "../../thread/markdown";
import { AnswerRefs } from "../../thread/refs";
import { Chevron, OpeningRow, ROW, StepIcon, TOGGLE, Words } from "./activity-row";
import { finished, reviewer } from "../../workers/chip";
import { useWorkers } from "../../workers/live";

const RULE = "flex w-fit max-w-full items-center";
// One line at any width: a ticking label that wraps would change the row's height every second.
const LABEL = "min-w-0 truncate text-sm leading-5.25 text-faint-foreground tabular-nums";

/**
 * Over a turn's work, with no hairline [D93]: "Working for 12s" ticking from the turn's start, never reset [D128], with what it
 * waits on, a count per kind: "· 2 workers · 1 subagent running", "· 1 worker paused" [D67, D550, D553], and
 * "· waiting for you" while it waits on the user's answer, a worker's or subagent's too [D551]; held 30 minutes with no
 * word from any of them, "· no activity for 30 min" [D552]. Then "Worked for 3m 4s ›" (with "· waited for 1m 2s" when
 * it waited), which opens and shuts the turn's folded work; while it runs, a click shuts its work away till it ends [D93].
 */
export function WorkHeader({ turn, work, fold, toggleKey, open, onToggle }: { turn: Turn; work: Work | undefined; fold?: WorkFold; toggleKey?: string; open: boolean | null; onToggle: (id: string) => void }) {
  const live = turn.status === "running" || Boolean(turn.held);
  const now = useSecond(live);
  const all = useWorkers(useThread()?.id ?? "").filter((worker) => !reviewer(worker));
  const workers = all.filter((worker) => !finished(worker));
  const paused = all.filter((worker) => worker.kind === "paused").length;
  const heard = Math.max(turn.heardAt ?? turn.endedAt ?? now, ...workers.map((worker) => worker.heardAt ?? 0));
  const label = workHeaderWords(turn, work, now, workers.length, paused, heard, fold);
  if (open === null) {
    return (
      <p className={RULE}>
        <span className={LABEL}>{label}</span>
      </p>
    );
  }
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => onToggle(toggleKey ?? (live ? shutKey(turn.id) : (fold?.id ?? workKey(turn.id))))}
      className={cx(RULE, "group cursor-pointer gap-1 rounded-control text-start focus-visible:focus-ring")}
    >
      <span className={cx(LABEL, "transition-colors group-hover:text-foreground group-focus-visible:text-foreground")}>{label}</span>
      <span className="flex shrink-0 text-faint-foreground">
        <Chevron always small />
      </span>
    </button>
  );
}

/**
 * Steps that came one after another, as one row saying what they did: "Read Calculator's window and listed Brigadier
 * sessions", with the first kind's icon [D697, D755]. It says only steps that ended; a running one draws under it (GroupLine).
 */
export function GroupRow({ item, members, open, onToggle }: { item: Group; members: readonly Item[]; open: boolean; onToggle: (id: string) => void }) {
  const kinds = members.map((m): StepKind | null => (m.kind === "fileChange" ? "edit" : m.kind === "childAgent" ? "agent" : m.kind === "tool" ? (m.step ?? "other") : null));
  const kind = ORDER.find((k) => kinds.includes(k));
  const mcp = kind === "other" && members.every((m) => m.kind !== "tool" || Boolean(m.server));
  return (
    <button type="button" aria-expanded={open} onClick={() => onToggle(item.id)} className={cx(ROW, TOGGLE)}>
      {/* Only MCP tools: the MCP glyph, as their own rows [D666]; only thoughts, the thought's. */}
      <StepIcon kind={kind} icon={!kind ? Lightbulb : mcp ? Mcp : undefined} />
      <Words verb={groupWords(members)} />
      <Chevron />
    </button>
  );
}

/** A thought's line: its heading or first words, opening to the whole thought [D752]. */
export function ThoughtRow({ item }: { item: Extract<Item, { kind: "reasoning" }> }) {
  const words = item.heading || item.text.replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim() || "Thought";
  // A thought the CLI sent without its words (Claude's) has nothing to open.
  if (!item.text.trim())
    return (
      <div className={ROW}>
        <StepIcon icon={Lightbulb} />
        <Words verb={words} />
      </div>
    );
  return (
    <OpeningRow keep={item.id} detail={<div className="ps-6"><AnswerRefs text={item.text} done><Markdown text={item.text} keep={item.id} /></AnswerRefs></div>}>
      <StepIcon icon={Lightbulb} />
      <Words verb={words} />
    </OpeningRow>
  );
}

const WORKING = {
  live: "shimmer",
  stalled: "text-muted-foreground",
  interrupted: "text-muted-foreground",
  disconnected: "text-muted-foreground",
} as const;

/**
 * A turn's live status under its rows. Only `live` moves: its motion claims the work is proven live.
 * `stalled`, `interrupted` and `disconnected` are muted and still, their words saying which; they switch at once.
 * `disconnected` names the last state known, whatever it was ("Unknown · last seen stalled 12s ago").
 */
export function WorkingLine({ state, children }: { state: keyof typeof WORKING; children: string }) {
  return (
    <p role="status" className="flex min-w-0 items-center gap-2">
      {/* Keyed by its words: each new line starts the sweep again. */}
      <span key={state === "live" ? children : undefined} className={cx("w-fit max-w-full truncate text-sm leading-5.25", WORKING[state])}>
        {children}
      </span>
    </p>
  );
}
