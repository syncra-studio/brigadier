import { useRef } from "react";
import { flushSync } from "react-dom";

import { cx } from "../components/cx";
import { ArrowRight, Branch } from "../icons";
import { runTime, SCHEDULE_WORDS as W, tookWords } from "../../../shared/scheduled";
import { endName, type Held, Mark, type Ran } from "./state";

/** What sets a run apart from one that simply finished. */
export const RunMarks = ({ end, unmerged }: { end: Ran["end"]; unmerged: boolean }) => (
  <>
    {unmerged && (
      <span role="img" aria-label="Unmerged work" className="flex shrink-0">
        <Branch className="size-icon-sm text-muted-foreground" />
      </span>
    )}
    {end !== "done" && <Mark end={end} />}
  </>
);

/** Whether its chat holds unmerged work; in a chat its runs share, the last one says it. */
export const unmergedIn = (held: Held[] | null, ran: Ran[], each: Ran) =>
  Boolean(held?.some((one) => one.chat === each.run.session && one.unmerged)) && ran.find((one) => one.run.session === each.run.session) === each;

/** A run's own key: a chat's runs share its id. */
export const runKey = ({ run }: Ran) => `${run.due} ${run.ran}`;

const LATEST = 5;
const ROW = "flex w-full items-center gap-4 rounded-control px-2 py-1.5 text-start text-label";
/** Its runs, newest first: what each said, then when. A run has a mark only where it didn't simply finish. */
export function RunList({ ran, held, all, onAll, onOpen }: { ran: Ran[]; held: Held[] | null; all: boolean; onAll: () => void; onOpen: (run: Ran) => void }) {
  const list = useRef<HTMLUListElement>(null);
  const showAll = () => {
    flushSync(onAll);
    list.current?.querySelectorAll<HTMLElement>("li")[LATEST]?.querySelector("button")?.focus({ preventScroll: true });
  };
  return (
    <div className="-mx-2">
      <ul ref={list} aria-label={W.runs} className="flex flex-col gap-px">
        {(all ? ran : ran.slice(0, LATEST)).map((each) => {
          const { run, at, end, said, row } = each;
          const unmerged = unmergedIn(held, ran, each);
          const words = (
            <>
              <span className="min-w-0 flex-1 truncate">{said}</span>
              <span className="flex shrink-0 items-center gap-1.5 text-xs text-quiet-foreground">
                <RunMarks end={end} unmerged={unmerged} />
                {/* Both in one place, as wide as the wider, so nothing moves as they swap. */}
                <span className="grid justify-items-end *:col-start-1 *:row-start-1">
                  <span className={cx("whitespace-nowrap tabular-nums", row && "group-hover/run:opacity-0 group-focus-visible/run:opacity-0")}>{runTime(at)}</span>
                  <span aria-hidden={!row || undefined} className={cx("flex items-center gap-1 whitespace-nowrap text-foreground opacity-0", row && "group-hover/run:opacity-100 group-focus-visible/run:opacity-100")}>
                    Open
                    <ArrowRight className="size-icon-xs" />
                  </span>
                </span>
              </span>
            </>
          );
          const tip = [said, [endName(end), run.took !== undefined && `took ${tookWords(run.took)}`, unmerged && "unmerged work", run.session && !row && W.chatGone.toLowerCase()].filter(Boolean).join(", ")].join("\n");
          return (
            <li key={runKey(each)}>
              {row ? (
                <button type="button" data-run={runKey(each)} title={tip} onClick={() => onOpen(each)} className={cx(ROW, "group/run cursor-pointer hover:bg-fill focus-visible:focus-ring")}>
                  {words}
                </button>
              ) : (
                <div title={tip} className={ROW}>
                  {words}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {!all && ran.length > LATEST && (
        <button type="button" onClick={showAll} className={cx(ROW, "mt-px cursor-pointer text-quiet-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring")}>
          Show all {ran.length}
        </button>
      )}
    </div>
  );
}
