// The session's Mockups tab: every mockup set drawn in it, newest first, with what was picked from each (Rust's, from
// the Build message sent), going back to its card in the chat or into its Compare tab.
import { useState } from "react";

import { type Mockup, MOCKUPS_WORDS as WORDS, mockupTarget, optionCount } from "../../../shared/mockup";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { useDaemon, useThread } from "../daemon";
import { ArrowUpRight, Check } from "../icons";
import { Grid } from "../icons/tab";
import { ago } from "../panel/words";
import { CHAT, openTab, selectTab } from "../shell/tab-store";
import { showRow } from "../thread/place";
import { OptionPicture } from "./card";
import { rememberMockup, useSessionMockups } from "./store";

type Filter = "all" | "open" | "picked";
const FILTERS = [
  { value: "all", label: WORDS.all },
  { value: "open", label: WORDS.toPick },
  { value: "picked", label: WORDS.pickedFilter },
] as const;

function MockupSet({ owner, mockup }: { owner: string; mockup: Mockup }) {
  const single = mockup.items.length === 1;
  const open = (key?: string) => {
    rememberMockup(mockup);
    openTab(owner, "mockup", mockupTarget(mockup.id, key));
  };
  const n = mockup.n;
  return (
    <section aria-label={mockup.title} className="@container flex min-w-0 flex-col gap-2.5 rounded-surface border border-border bg-fill-subtle p-3">
      <div className="flex min-w-0 items-center gap-2">
        <Grid className="size-icon-sm shrink-0 text-muted-foreground" />
        <span className="min-w-0 truncate text-sm font-medium text-foreground">{mockup.title}</span>
        <span className="shrink-0 text-xs text-muted-foreground">
          · {optionCount(mockup.items.length)} · {ago(mockup.at, Date.now())}
        </span>
        <span className={cx("flex shrink-0 items-center gap-1 text-xs", mockup.picked ? "text-foreground" : "text-muted-foreground")}>
          {mockup.picked && <Check className="size-icon-xs" />}
          {mockup.picked ? WORDS.picked(mockup.picked) : WORDS.toPick}
        </span>
        <span className="flex-1" />
        {n !== undefined && (
          <Button size="xs" variant="ghost" onClick={() => (selectTab(owner, CHAT), showRow(owner, n))}>
            {WORDS.showInChat}
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={() => open(single ? mockup.items[0]?.key : undefined)}>
          {single ? WORDS.open : WORDS.compare}
          <ArrowUpRight className="size-icon-xs" />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-2.5 @card-narrow:grid-cols-3">
        {mockup.items.map((option) => (
          <div key={option.key} className="flex min-w-0 flex-col gap-1.5">
            <OptionPicture mockup={mockup} option={option} onOpen={() => open(option.key)} />
            <span className={cx("flex min-w-0 items-center gap-1 px-0.5 text-xs", mockup.picked === option.key ? "text-foreground" : "text-muted-foreground")}>
              {mockup.picked === option.key && <Check className="size-icon-xs shrink-0" />}
              <span className="truncate">{option.name ? `${option.key} · ${option.name}` : option.key}</span>
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}

export function MockupsTab({ owner }: { owner: string }) {
  const list = useSessionMockups(owner);
  const { daemon } = useDaemon();
  const thread = useThread();
  const [filter, setFilter] = useState<Filter>("all");
  const sets = list
    .filter((each) => filter === "all" || (filter === "picked") === Boolean(each.picked))
    .toSorted((a, b) => b.at - a.at);
  const failed = thread?.id === owner && thread.status === "error" ? (thread.error ?? "") : null;
  const loading = list.length === 0 && (thread?.id !== owner || thread.status === "loading");
  return (
    <div data-slot="mockups-tab" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-192 flex-col gap-4 px-5 pt-6 pb-10">
        <div className="flex min-w-0 items-center gap-2">
          <Grid className="size-icon-sm shrink-0 text-muted-foreground" />
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
            {WORDS.name}
            {list.length > 0 && ` · ${list.length}`}
          </h2>
          {list.length > 0 && <Segmented label={WORDS.name} value={filter} options={FILTERS} onChange={setFilter} />}
        </div>
        {failed !== null ? (
          <ErrorLine error={WORDS.error(failed)} size="sm" />
        ) : list.length === 0 && daemon === null ? (
          <p role="status" className="text-sm text-muted-foreground">
            {WORDS.reconnecting}
          </p>
        ) : loading ? (
          <p role="status" className="text-sm text-muted-foreground">
            {WORDS.loading}
          </p>
        ) : list.length === 0 ? (
          <EmptyState variant="centered" icon={Grid} title={WORDS.empty} detail={WORDS.emptyDetail} className="py-16" />
        ) : sets.length === 0 ? (
          <EmptyState title={WORDS.none} />
        ) : (
          sets.map((mockup) => <MockupSet key={mockup.id} owner={owner} mockup={mockup} />)
        )}
      </div>
    </div>
  );
}
