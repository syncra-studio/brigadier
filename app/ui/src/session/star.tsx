// The one ask for a star on GitHub, under the reply that ended the 25th job. When it's due, and what was done till then,
// are Rust's (`star`), which answers it once ever; here it's shown till it's answered or the chat goes on.
import { type KeyboardEvent, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import type { Row } from "../daemon";
import { StarFilled } from "../icons";
import { run, store } from "../onboarding/api";
import { focusComposer } from "./files";

type Job = { title: string; ms: number };
type Star = { count: number; ms: number; jobs: Job[] };

const REPO = "https://github.com/syncra-studio/brigadier";
/** After a job ends, before asking: what carries it on by itself has started by then. */
const SETTLE_MS = 1000;
/** The shortest bar still seen as one, in hundredths of the tallest. */
const SHORTEST = 6;

const asked = store<{ id: string; star: Star } | undefined>(undefined);
const close = () => asked.set(undefined);

/** Whether chat `id` shows the ask: from its job ending here, while it's open, till it goes on. `busy`: more is on its way. */
export function useStar(id: string, row: Row | undefined, busy: boolean): boolean {
  const here = asked.use()?.id === id;
  const goes = busy || row?.running === true;
  const waits = goes || !row || !!row.ask || row.mark === "working" || !!row.worker;
  const finished = row?.finished;
  const from = useRef<{ id: string; finished: number }>(undefined);
  useEffect(() => {
    if (finished === undefined) return;
    if (from.current?.id !== id) from.current = { id, finished };
    if (waits || finished <= from.current.finished) return;
    const timer = setTimeout(() => {
      from.current = { id, finished };
      // Refused or offline, it isn't asked: a later job's end tries again.
      run(["star", id]).then(({ star }) => star && asked.set({ id, star }), (cause: unknown) => console.error(cause));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [id, finished, waits]);
  useEffect(() => {
    if (here && goes) close();
  }, [here, goes]);
  return here && !goes;
}

/** "19 min", "1 h 13 min", "2 h". */
function time(ms: number): string {
  const [h, min] = hours(ms);
  return [h > 0 && `${h} h`, (min > 0 || h === 0) && `${min} min`].filter(Boolean).join(" ");
}
/** Whole hours and the minutes over, a minute at least. */
function hours(ms: number): [number, number] {
  const min = Math.max(1, Math.round(ms / 60_000));
  return [Math.floor(min / 60), min % 60];
}

export function StarAsk() {
  const now = asked.use();
  return now ? <Ask id={now.id} {...now.star} /> : null;
}

function Ask({ id, count, ms, jobs }: Star & { id: string }) {
  const last = jobs.length - 1;
  const [at, setAt] = useState(last);
  // GitHub opens over the chat, so the thanks stays till the chat goes on: it's there on coming back.
  const [thanked, setThanked] = useState(false);
  const [h, min] = hours(ms);
  const tallest = Math.max(...jobs.map((job) => job.ms));
  const job = jobs[at]!;
  const now = `${job.title}, ${time(job.ms)}`;
  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowLeft: at - 1, ArrowDown: at - 1, ArrowRight: at + 1, ArrowUp: at + 1, Home: 0, End: last }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setAt(Math.min(last, Math.max(0, to)));
  };
  return (
    <section className="jobs" data-yes={thanked || undefined} aria-label={`Your ${count > jobs.length ? "latest" : "first"} ${jobs.length} jobs`}>
      <h2>
        {h > 0 && <>{h.toLocaleString("en")}<small>h</small> </>}
        {(min > 0 || h === 0) && <>{min}<small>min</small> </>}
        <span>of work done for you in {count.toLocaleString("en")} jobs</span>
      </h2>
      {/* One stop for the keyboard: the arrows go from job to job. */}
      <div
        className="jobs-bars focus-visible:focus-ring"
        role="slider"
        tabIndex={0}
        aria-label="Job"
        aria-valuemin={1}
        aria-valuemax={jobs.length}
        aria-valuenow={at + 1}
        aria-valuetext={now}
        onKeyDown={onKeyDown}
        onPointerLeave={() => setAt(last)}
        onBlur={() => setAt(last)}
      >
        {jobs.map((each, i) => (
          <span key={i} data-on={i === at || undefined} onPointerEnter={() => setAt(i)}>
            <i data-tall={Math.max(SHORTEST, (each.ms / tallest) * 100)} data-at={i} />
          </span>
        ))}
      </div>
      <div className="jobs-foot">
        <p aria-live="polite">{thanked ? "Thank you. Your star helps the next person find Brigadier." : "Brigadier is free and open source. Has it earned a star?"}</p>
        <span className="jobs-now">
          <span>{job.title}</span>, {time(job.ms)}
        </span>
      </div>
      <div className="jobs-answers" inert={thanked}>
        <Button nativeButton={false} render={<a href={REPO} target="_blank" rel="noreferrer" />} onClick={() => setThanked(true)}>
          <StarFilled />
          Star on GitHub
        </Button>
        <Button variant="ghost" onClick={() => (close(), focusComposer(id))}>No, thanks</Button>
      </div>
    </section>
  );
}
