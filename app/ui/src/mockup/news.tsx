// Over the composer, what the user would miss of the newest round, or of a build, while its cards are out of view.
import { useEffect, useState } from "react";

import { type Board, directionsOf } from "../../../shared/mockup";
import { hasLook, hasRow, type News, newsOf, newsWords, stillOf } from "../../../shared/rounds";
import type { Worker } from "../../../shared/workers";
import { Button } from "../components/button";
import { RailItem } from "../components/composer/rail";
import { cx } from "../components/cx";
import { ExclamationMarkCircle, SidebarSpinner } from "../icons";
import { Stop } from "../icons/thread";
import { useWorkers } from "../workers/live";
import { useFeaturesOf } from "./board";
import { Since } from "./card";
import { openRound, useRoundDesigns, useSight } from "./round-cards";

/** How long a chat just opened has to draw its cards, before they count as out of view. */
const OPEN_MS = 400;

const works = ({ now }: News) => now === "drawing" || now === "building";

/** The one area with news: what's made now, before what's done. None of what a worker's row over the composer says. */
const newsOfAll = (all: Board[], workers: readonly Worker[]) => {
  const open = all.filter((board) => { const news = newsOf(board); return news && !hasRow(board, news, workers); });
  return open.find((board) => works(newsOf(board)!)) ?? open[0];
};

export function MockupNews({ session }: { session: string }) {
  const workers = useWorkers(session);
  const board = useFeaturesOf(session, (all) => newsOfAll(all, workers));
  const news = board && newsOf(board);
  const sight = useSight(session, board, news?.round ?? 0);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!news || settled) return;
    const timer = setTimeout(() => setSettled(true), OPEN_MS);
    return () => clearTimeout(timer);
  }, [!news, settled]);
  const shown = !!news && settled && !sight;
  // What it said, while it folds away.
  const [kept, keep] = useState<{ board: Board; news: News } | null>(null);
  if (shown && (kept?.board !== board || kept.news.now !== news.now)) keep({ board, news });
  const now = shown ? { board, news } : kept;
  return now && <RailItem label="Mockups" shown={shown}><Row session={session} {...now} /></RailItem>;
}

function Row({ session, board, news }: { session: string; board: Board; news: News }) {
  const { round, now } = news;
  const designs = useRoundDesigns(board, round);
  const seen = directionsOf(board, round).filter(hasLook);
  const one = designs.length === 1;
  const working = works(news);
  const doing = designs.find(({ is }) => is === "building");
  const at = doing?.at ?? board.rounds?.find((each) => each.round === round)?.at;
  return (
    <div className="relative flex h-11 items-center gap-3 ps-2.5 pe-2 text-sm">
      {working ? <SidebarSpinner className="mx-1 size-icon-sm shrink-0 motion-safe:animate-row-spin" /> : seen.length > 0 ? (
        <span className="flex shrink-0 -space-x-5">
          {seen.slice(0, 3).map((frame) => <img key={frame.id} src={stillOf(frame)} alt="" draggable={false} className="relative h-7 w-11 rounded-sm bg-card object-cover object-top ring-2 ring-card" />)}
        </span>
      ) : now === "failed" ? <ExclamationMarkCircle className="mx-1 size-icon-md shrink-0 text-destructive" /> : <Stop className="mx-1 size-icon-md shrink-0" />}
      <span role="status" className="flex min-w-0 items-center gap-1.5">
        <span className={cx("truncate", now === "ready" ? "font-medium" : working && "shimmer")} data-shimmer={working ? "" : undefined}>{newsWords(board, news, designs)}</span>
        {now === "ready" && <span aria-hidden className="size-1.5 shrink-0 rounded-capsule bg-link" />}
        {now === "drawing" && !one && <span className="shrink-0 text-muted-foreground tabular-nums">{seen.length} of {designs.length}</span>}
        {working && !!at && <Since at={at} />}
      </span>
      <span className="flex-1" />
      <Button size="xs" variant={now === "ready" ? "default" : "ghost"} className="rounded-capsule after:absolute after:inset-0" onClick={() => openRound(session, board, round, doing?.frame.name)}>{now === "ready" ? (one ? "See it" : "See them") : "Open"}</Button>
    </div>
  );
}
