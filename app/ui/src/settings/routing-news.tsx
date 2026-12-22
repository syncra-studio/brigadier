import type { ReactNode } from "react";

import { type Entry, REVIEW_ID, type Routing } from "../../../shared/routing";
import { Button } from "../components/button";
import { type ModelGroup, ProviderMark } from "../components/composer/model-picker";
import { StateDot } from "../components/state-dot";
import { isGone, keyOf, markOf, nameOf, outOf, type Row } from "./routing-now";

type Does = {
  back: (row: Row, from: Entry) => void;
  read: (row: Row) => void;
  take: (row: Row, entry: Entry) => void;
  dismiss: (row: Row) => void;
};
type Item = { row: Row; from?: Entry; back?: boolean; entry: Entry };
/** What a card says of its model: it's ahead, it's cheaper, it can't be used, or it stayed on after a rule that moved the job went. */
const SAYS = { ahead: "is now rated clearly higher.", cheaper: "is almost as good and costs less.", gone: "can't be used any more.", moved: "is in use now." };
type Kind = keyof typeof SAYS;

/** What just happened, said once: an account out of use, or a better model and the jobs it touches. */
export function News({ rows, table, groups, does }: { rows: Row[]; table: Routing; groups: ModelGroup[]; does: Does }) {
  const rowOf = (id: string) => rows.find((row) => row.job.id === id);
  // One card for each model that is now ahead, and for each that left.
  const cards = new Map<string, { about: Entry; kind: Kind; items: Item[] }>();
  const tell = (about: Entry, kind: Kind, item: Item) => {
    const key = `${kind} ${keyOf(about)}`;
    cards.set(key, { about, kind, items: [...(cards.get(key)?.items ?? []), item] });
  };
  for (const { job, from, to, back } of table.news.moved) {
    const row = rowOf(job);
    if (!row || row.shown.yours) continue;
    const gone = isGone(groups, table.rules, from);
    // Review may run another than its first, never one of the coder's company: only a move that shows is told.
    if (!gone && job === REVIEW_ID && row.shown.now && keyOf(row.shown.now) !== keyOf(to)) continue;
    const points = (entry: Entry) => row.shown.states[keyOf(entry)]?.points;
    const [old, now] = [points(from), points(to)];
    tell(gone ? from : to, gone ? "gone" : old != null && now != null && now <= old ? "moved" : "ahead", { row, from, back, entry: to });
  }
  for (const { job, entry, cheaper } of table.news.offers) {
    const row = rowOf(job);
    if (row?.shown.yours && row.job.entries[0]) tell(entry, cheaper ? "cheaper" : "ahead", { row, entry });
  }
  return (
    <>
      {outOf(rows, groups).map((line) => (
        <p key={line} role="status" className="flex items-center gap-2.5 rounded-settings bg-fill-subtle px-4 py-3 text-label">
          <StateDot tone="needs" />
          {line}
        </p>
      ))}
      {[...cards].map(([key, { about, kind, items }]) => {
        const gone = kind === "gone";
        const name = nameOf(groups, about);
        return (
          <div key={key} role="status" data-slot="routing-news" className="flex flex-col gap-3 rounded-settings bg-fill-subtle p-4">
            <p className="flex items-center gap-3 text-label font-medium">
              <ProviderMark mark={markOf(groups, about)} className="size-5" />
              {name} {SAYS[kind]}
            </p>
            {items.map(({ row, from, back, entry }) =>
              from ? (
                <Line key={row.job.id} text={gone ? `${row.job.name} switched to ${nameOf(groups, row.shown.now ?? entry)}.` : `${row.job.name} switched to it from ${nameOf(groups, from)}.`}>
                  {!gone && back && (
                    <Button variant="soft" size="xs" aria-label={`Switch ${row.job.name} back`} onClick={() => does.back(row, from)}>
                      Switch back
                    </Button>
                  )}
                  <Button variant="ghost" size="xs" aria-label={`OK, ${row.job.name}`} onClick={() => does.read(row)}>
                    OK
                  </Button>
                </Line>
              ) : (
                <Line key={row.job.id} text={`${row.job.name} is your order, so it stays with ${nameOf(groups, row.job.entries[0]!)}.`}>
                  <Button variant="soft" size="xs" aria-label={`Use ${name} for ${row.job.name}`} onClick={() => does.take(row, entry)}>
                    Use {name}
                  </Button>
                  <Button variant="ghost" size="xs" aria-label={`No thanks, ${row.job.name}`} onClick={() => does.dismiss(row)}>
                    No thanks
                  </Button>
                </Line>
              ),
            )}
          </div>
        );
      })}
    </>
  );
}

function Line({ text, children }: { text: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 ps-8">
      <span className="min-w-0 flex-1 basis-56 text-xs text-foreground">{text}</span>
      <span className="flex shrink-0 items-center gap-1">{children}</span>
    </div>
  );
}
