import { useCallback, useEffect, useMemo, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { useDaemon } from "../daemon";
import { Check, Compare, Reload, Sun } from "../icons";
import { run } from "../onboarding/api";
import { openReview } from "../panel/open";
import { duration, hhmm } from "../thread/words";
import {
  type MorningRun,
  RECEIPT_WORDS,
  type ReceiptVerdict,
  VERDICT_LABEL,
} from "../../../shared/overnight";
import { morningOutcome } from "../../../shared/thread";
import { BlockersList, HeroShot, InvariantRow, ReviewTally, TryFirstList, VerdictBadge } from "./receipt-parts";

type Mode = "summary" | "compare";
type Filter = "all" | ReceiptVerdict;

function openChat(id: string): void {
  window.location.hash = `#thread/${encodeURIComponent(id)}`;
}

function reviewNight(runItem: MorningRun): void {
  openChat(runItem.id);
  openReview(runItem.id, undefined, `night:${runItem.since}-${runItem.at}`);
}

function RunCard({
  item,
  focused,
  selected,
  onToggleCompare,
}: {
  item: MorningRun;
  focused: boolean;
  selected: boolean;
  onToggleCompare: () => void;
}) {
  const r = item.receipt;
  return (
    <SettingsCard
      split={false}
      className={cx("flex flex-col rounded-overlay pb-3", focused && "ring-1 ring-ring")}
    >
      <div className="sunrise flex flex-col gap-2.5 px-4 pt-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate font-display text-base font-medium text-foreground">{item.title}</p>
              <VerdictBadge receipt={r} />
              {item.state === "night" && <Badge variant="outline">Running</Badge>}
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
              {[
                item.project?.name,
                item.branch,
                `${hhmm(item.at)} · ${duration(item.ms)}`,
                item.total_count > 0 ? `${item.done_count}/${item.total_count} parts` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <Button
            size="xs"
            variant={selected ? "soft" : "outline"}
            onClick={onToggleCompare}
            aria-pressed={selected}
          >
            {selected ? (
              <>
                <Check /> {RECEIPT_WORDS.inCompare}
              </>
            ) : (
              <>
                <Compare /> {RECEIPT_WORDS.addToCompare}
              </>
            )}
          </Button>
        </div>
        {item.summary && <p className="text-label text-timeline-title">{morningOutcome(item.summary)}</p>}
      </div>

      <div className="flex flex-1 flex-col gap-3 px-4 pt-3">
        <HeroShot session={item.id} receipt={r} compact />
        <BlockersList receipt={r} />
        <TryFirstList receipt={r} />
        <InvariantRow receipt={r} />
        <ReviewTally receipt={r} />
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" onClick={() => openChat(item.id)}>
            {RECEIPT_WORDS.openChat}
          </Button>
          <Button size="sm" variant="outline" onClick={() => reviewNight(item)}>
            {RECEIPT_WORDS.reviewChanges}
          </Button>
          {r.urls.report && (
            <Button
              size="sm"
              variant="ghost"
              nativeButton={false}
              render={<a href={r.urls.report} target="_blank" rel="noreferrer" />}
            >
              Try it
            </Button>
          )}
        </div>
      </div>
    </SettingsCard>
  );
}

function CompareColumns({
  runs,
  picked,
  onToggle,
}: {
  runs: MorningRun[];
  picked: string[];
  onToggle: (id: string) => void;
}) {
  const chosen = useMemo(
    () => picked.map((id) => runs.find((r) => r.id === id)).filter((r): r is MorningRun => Boolean(r)),
    [runs, picked],
  );
  const viewports = useMemo(() => {
    const names = new Set<string>(["hero"]);
    for (const item of chosen) {
      for (const shot of item.receipt.viewport_shots ?? []) names.add(shot.viewport);
    }
    return [...names];
  }, [chosen]);
  const [viewport, setViewport] = useState("hero");
  const activeViewport = viewports.includes(viewport) ? viewport : "hero";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-row border border-divider bg-fill-faint p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="me-1 text-xs font-medium text-muted-foreground">Runs (2–3):</span>
          {runs.map((each) => {
            const on = picked.includes(each.id);
            return (
              <Button
                key={each.id}
                size="xs"
                variant={on ? "soft" : "outline"}
                onClick={() => onToggle(each.id)}
              >
                {on && <Check />}
                <span className="max-w-44 truncate">{each.title}</span>
              </Button>
            );
          })}
        </div>
        {viewports.length > 1 && (
          <Segmented
            label="Viewport"
            value={activeViewport}
            onChange={setViewport}
            options={viewports.map((v) => ({ value: v, label: v === "hero" ? "Hero" : v }))}
          />
        )}
      </div>

      {chosen.length < 2 ? (
        <EmptyState
          variant="centered"
          icon={Compare}
          title={RECEIPT_WORDS.pickToCompare}
          detail="Choose at least two overnight runs above to compare screenshots, verdicts, invariants, and review tallies side by side."
        />
      ) : (
        <div className={cx("grid gap-4", chosen.length >= 3 ? "grid-cols-1 @reading:grid-cols-2 @settings:grid-cols-3" : "grid-cols-1 @reading:grid-cols-2")}>
          {chosen.map((item) => {
            const r = item.receipt;
            return (
              <SettingsCard key={item.id} split={false} className="flex flex-col gap-3 rounded-overlay p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-display text-base font-medium text-foreground">{item.title}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {[item.project?.name, item.branch, duration(item.ms)].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <VerdictBadge receipt={r} />
                </div>
                <HeroShot session={item.id} receipt={r} viewport={activeViewport} />
                <BlockersList receipt={r} />
                <InvariantRow receipt={r} />
                <ReviewTally receipt={r} />
                <TryFirstList receipt={r} />
                <div className="mt-auto flex flex-wrap gap-2 pt-1">
                  <Button size="xs" onClick={() => openChat(item.id)}>
                    {RECEIPT_WORDS.openChat}
                  </Button>
                  <Button size="xs" variant="outline" onClick={() => reviewNight(item)}>
                    {RECEIPT_WORDS.reviewChanges}
                  </Button>
                </div>
              </SettingsCard>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** Morning Summary & Comparison page rendered inside the app's glass Sheet (`#morning`). */
export function MorningPage({ focused }: { focused: string }) {
  const { daemon, rows } = useDaemon();
  const [runs, setRuns] = useState<MorningRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState<Mode>("summary");
  const [filter, setFilter] = useState<Filter>("all");
  const [picked, setPicked] = useState<string[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const reply = (await run(["overnight", "summary"])) as { ok?: boolean; runs?: MorningRun[]; error?: string };
      if (!reply?.ok) {
        setError(reply?.error ?? "Could not load morning summary.");
        return;
      }
      const list = reply.runs ?? [];
      setRuns(list);
      setPicked((prev) => {
        const kept = prev.filter((id) => list.some((r) => r.id === id));
        if (kept.length >= 2) return kept;
        const seed = focused && list.some((r) => r.id === focused) ? [focused] : [];
        for (const item of list) {
          if (seed.length >= 2) break;
          if (!seed.includes(item.id)) seed.push(item.id);
        }
        return seed;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [focused]);

  // Reload on daemon reconnect or when overnight rows change.
  const overnightStamp = useMemo(
    () => (rows ?? []).map((r) => `${r.id}:${r.overnight?.state ?? ""}:${r.overnight?.done ?? 0}`).join("|"),
    [rows],
  );
  useEffect(() => {
    if (daemon) void load();
  }, [daemon, overnightStamp, load]);

  const togglePick = (id: string) => {
    setPicked((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev.slice(-2), id],
    );
  };

  const filtered = useMemo(
    () => (runs ?? []).filter((r) => filter === "all" || r.receipt.verdict === filter),
    [runs, filter],
  );

  return (
    <div className="page-card flex min-h-0 flex-1 flex-col">
      <header className="flex h-panel-header shrink-0 items-center justify-between gap-3 border-b border-divider ps-5 pe-12">
        <div className="flex items-center gap-2.5">
          <Sun className="size-icon-md text-foreground" />
          <h1 className="font-display text-base font-medium text-foreground">{RECEIPT_WORDS.title}</h1>
          {runs && <Badge variant="secondary">{runs.length}</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <Segmented
            label="View mode"
            value={mode}
            onChange={setMode}
            options={[
              { value: "summary", label: RECEIPT_WORDS.summaryTab },
              { value: "compare", label: `${RECEIPT_WORDS.compareTab}${picked.length > 0 ? ` (${picked.length})` : ""}` },
            ]}
          />
          <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={() => void load()}>
            <Reload className="size-icon-sm" />
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        {error && <ErrorLine error={error} className="mb-3" />}
        {loading && runs === null ? (
          <div className="grid grid-cols-1 gap-4 @reading:grid-cols-2">
            <Skeleton className="h-64 rounded-overlay" />
            <Skeleton className="h-64 rounded-overlay" />
          </div>
        ) : !runs || runs.length === 0 ? (
          <EmptyState variant="centered" icon={Sun} title={RECEIPT_WORDS.noRuns} detail={RECEIPT_WORDS.noRunsDetail} />
        ) : mode === "compare" ? (
          <CompareColumns runs={runs} picked={picked} onToggle={togglePick} />
        ) : (
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-1.5">
              {(["all", "ready", "fine", "needs_work"] as Filter[]).map((v) => {
                const count = v === "all" ? runs.length : runs.filter((r) => r.receipt.verdict === v).length;
                return (
                  <Button
                    key={v}
                    size="xs"
                    variant={filter === v ? "soft" : "ghost"}
                    onClick={() => setFilter(v)}
                  >
                    {v === "all" ? "All" : VERDICT_LABEL[v]} ({count})
                  </Button>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-4 @reading:grid-cols-2">
              {filtered.map((item) => (
                <RunCard
                  key={item.id}
                  item={item}
                  focused={focused === item.id}
                  selected={picked.includes(item.id)}
                  onToggleCompare={() => togglePick(item.id)}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
