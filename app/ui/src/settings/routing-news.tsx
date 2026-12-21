import type { ReactNode } from "react";

import type { Entry, Routing } from "../../../shared/routing";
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
type Item = { row: Row; from?: Entry; entry: Entry };

/** What just happened, said once: an account out of use, or a better model and the jobs it touches. */
export function News({ rows, table, groups, does }: { rows: Row[]; table: Routing; groups: ModelGroup[]; does: Does }) {
  const rowOf = (id: string) => rows.find((row) => row.job.id === id);
  // One card for each model that is now ahead, and for each that left.
  const cards = new Map<string, { about: Entry; gone: boolean; items: Item[] }>();
  const tell = (about: Entry, gone: boolean, item: Item) => {
    const key = `${gone} ${keyOf(about)}`;
    cards.set(key, { about, gone, items: [...(cards.get(key)?.items ?? []), item] });
  };
  for (const { job, from, to } of table.news.moved) {
    const row = rowOf(job);
    if (!row || row.shown.yours) continue;
    const gone = isGone(groups, table.rules, from);
    tell(gone ? from : to, gone, { row, from, entry: to });
  }
  for (const { job, entry } of table.news.offers) {
    const row = rowOf(job);
    if (row?.shown.yours && row.shown.entries[0]) tell(entry, false, { row, entry });
  }
  return (
    <>
      {outOf(rows, groups).map((line) => (
        <p key={line} role="status" className="flex items-center gap-2.5 rounded-settings bg-fill-subtle px-4 py-3 text-label">
          <StateDot tone="needs" />
          {line}
        </p>
      ))}
      {[...cards].map(([key, { about, gone, items }]) => {
        const name = nameOf(groups, about);
        return (
          <div key={key} role="status" data-slot="routing-news" className="flex flex-col gap-3 rounded-settings bg-fill-subtle p-4">
            <p className="flex items-center gap-3 text-label font-medium">
              <ProviderMark mark={markOf(groups, about)} className="size-5" />
              {gone ? `${name} can't be used any more.` : `${name} is now rated clearly higher.`}
            </p>
            {items.map(({ row, from, entry }) =>
              from ? (
                <Line key={row.job.id} text={gone ? `${row.job.name} switched to ${nameOf(groups, entry)}.` : `${row.job.name} switched to it from ${nameOf(groups, from)}.`}>
                  {!gone && (
                    <Button variant="soft" size="xs" aria-label={`Switch ${row.job.name} back`} onClick={() => does.back(row, from)}>
                      Switch back
                    </Button>
                  )}
                  <Button variant="ghost" size="xs" aria-label={`OK, ${row.job.name}`} onClick={() => does.read(row)}>
                    OK
                  </Button>
                </Line>
              ) : (
                <Line key={row.job.id} text={`${row.job.name} is your order, so it stays with ${nameOf(groups, row.shown.entries[0]!)}.`}>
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
