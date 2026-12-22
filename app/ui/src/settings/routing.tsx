import { useEffect, useState } from "react";

import { CODE_ID, type Entry, IMAGES_ID, isSystemJob, type Job, MAX_JOBS, type News as NewsOf, ROUTING_ROWS, type Routing, routingArgs } from "../../../shared/routing";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import type { ModelGroup } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { showToast } from "../components/toast";
import { useDaemon } from "../daemon";
import { Plus, Shuffle } from "../icons";
import { errorText, run } from "../onboarding/api";
import { asGroups } from "../session/model";
import { SettingsPage, SettingsSection } from "./parts";
import { Choice } from "./routing-choice";
import { JobDialog, type Words } from "./routing-job";
import { Orders } from "./routing-jobs";
import { News } from "./routing-news";
import { keyOf, nameOf, type Row, rowsOf } from "./routing-now";
import { Picture } from "./routing-picture";
import { Rules } from "./routing-rules";
import { openSettingsRoute } from "./shell";

export { ROUTING_ROWS } from "../../../shared/routing";

// The last table and models read, so the page paints at once and refreshes quietly [D262, D321].
const kept: { table: Routing | null; groups: ModelGroup[] | null } = { table: null, groups: null };
/** Changes go one after another, each made on the table Rust gave back for the one before, whichever page (or Undo) sent it. */
const saving = { chain: Promise.resolve() as Promise<unknown>, latest: 0, saved: 0 };
/** Reads the table and keeps it; the app calls it at launch and after each model-list refresh. */
export const readRouting = async (): Promise<Routing> => {
  const { latest, saved } = saving;
  const table = (await run(["routing"])) as Routing;
  // Read before a change landed, it's old: keeping it would let the next change put that one back.
  if (latest === saving.latest && saved === saving.saved) kept.table = table;
  return table;
};
const readModels = () => run(["models", "--all"]).then((models) => (kept.groups = asGroups(models.groups)));
/** At launch: the table and the models the page names, kept for its first paint [D321]. */
export const preloadRouting = () => void Promise.all([readRouting(), readModels()]).catch(() => {});

/** The other windows' model pickers list again at once, without what a rule now bars or caps: as a model hidden in Providers does. */
const relist = () => kept.groups?.[0] && localStorage.setItem("agentChanged", `${kept.groups[0].provider} ${Date.now()}`);

type Patch = (table: Routing) => Partial<Routing>;
/** What a change says once it shows, with its Undo; `news`: it answers a job's news, not the table. */
type Said = { said?: string; news?: { job: string; answer: "back" | "ok" | "take" | "dismiss" | "undo" } };

const without = (news: NewsOf, id: string): NewsOf => ({ moved: news.moved.filter((each) => each.job !== id), offers: news.offers.filter((each) => each.job !== id) });
const first = (entry: Entry, entries: Entry[]) => [entry, ...entries.filter((each) => keyOf(each) !== keyOf(entry))];
/** Brigadier's order for the job is Rust's to say: none until it has. */
const AUTO = { mode: "auto", entries: [] as Entry[] } as const;

/** The table and models with live refresh; a change shows at once, then settles on Rust's reply or goes back [D30]. */
function useRouting() {
  const { daemon, usage, routing } = useDaemon();
  const online = Boolean(daemon);
  const [value, setValue] = useState(kept.table);
  /** The table as the user's changes leave it, while one saves. */
  const [ahead, setAhead] = useState<Routing | null>(null);
  const [groups, setGroups] = useState(kept.groups);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => {
    const at = saving.latest;
    void saving.chain
      .then(() => Promise.all([readRouting(), readModels()]))
      .then(
        ([table, models]) => {
          if (at !== saving.latest) return;
          setValue(table);
          setGroups(models);
          setError(null);
        },
        (cause) => (kept.table && kept.groups) || setError(errorText(cause)),
      );
  };

  // On opening and reconnecting; then on usage ticks, remote/CLI routing edits, or Providers agent/model toggles.
  useEffect(() => {
    if (online) refresh();
  }, [online, usage, routing]);
  useEffect(() => {
    if (!online) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === "agentChanged") refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [online]);

  const change = (patch: Patch, { said, news }: Said = {}): Promise<boolean> => {
    const n = ++saving.latest;
    let before = kept.table;
    setAhead((now) => {
      const table = now ?? kept.table;
      return table && { ...table, ...patch(table) };
    });
    if (said) {
      // Only what this changed goes back, to as Rust had it right before.
      const back: Patch = () => {
        if (!before) return {};
        const old = before;
        const keys = Object.keys(patch(old)) as (keyof Routing)[];
        const jobs = old.jobs.map((job) => ({ ...job, instructions: job.instructions ?? "" }));
        return Object.fromEntries(keys.map((key) => [key, key === "jobs" ? jobs : old[key]]));
      };
      const undo = () => void change(back, news && { news: { ...news, answer: "undo" } });
      showToast(said, { id: "routing", actions: [{ label: "Undo", run: undo }] });
    }
    const sent = saving.chain.then(async () => {
      const table = kept.table;
      if (!table) throw new Error("Routing hasn't loaded yet.");
      before = table;
      const next = patch(table);
      kept.table = (await run(news ? ["routing", "news", news.job, news.answer] : routingArgs(table, next))) as Routing;
      saving.saved++;
      if (JSON.stringify(kept.table.rules) !== JSON.stringify(table.rules)) relist();
    });
    const settle = () => {
      if (n !== saving.latest) return;
      setValue(kept.table);
      setAhead(null);
    };
    const done = sent.then(
      () => (settle(), true),
      (cause: unknown) => {
        settle();
        showToast(news ? errorText(cause) : `Not saved, so it's as it was. ${errorText(cause)}`, { id: "routing", tone: "error" });
        refresh();
        return false;
      },
    );
    saving.chain = done;
    return done;
  };

  return { value, shown: ahead ?? value, saving: ahead !== null, groups, error, online, change };
}

/** Settings › Routing: who picks the models, what each job uses now or the user's orders, and the rules. */
export function RoutingSettings() {
  const { value, shown, saving, groups, error, online, change } = useRouting();
  const ready = value && shown && groups;
  return (
    <SettingsPage title="Routing" description="Which model does each kind of work.">
      <div aria-busy={!ready || saving} inert={Boolean(ready) && !online} className={cx("flex flex-col gap-6", ready && !online && "opacity-disabled")}>
        {!ready ? (
          error ? (
            <ErrorLine error={error} />
          ) : (
            <Loading />
          )
        ) : groups.some((group) => !group.unavailable && group.models.length > 0) ? (
          <RoutingPage table={shown} settled={value} groups={groups} change={change} />
        ) : (
          <div className="flex flex-col items-center">
            <EmptyState variant="centered" as="div" icon={Shuffle} title="No agents yet" detail="Set one up, and each kind of work gets its model here." />
            <Button variant="soft" size="sm" onClick={() => openSettingsRoute("providers")}>
              Open Providers
            </Button>
          </div>
        )}
      </div>
    </SettingsPage>
  );
}

function Loading() {
  return (
    <>
      <div className="grid grid-cols-2 gap-2.5">
        <Skeleton className="h-22 rounded-settings" />
        <Skeleton className="h-22 rounded-settings" />
      </div>
      <div className="flex flex-col gap-3">
        {[0, 1, 2, 3].map((n) => (
          <div key={n} className="flex items-center justify-between gap-10">
            <Skeleton className="h-4 w-38" />
            <Skeleton className="h-13 w-38 rounded-settings" />
          </div>
        ))}
      </div>
    </>
  );
}

function RoutingPage({ table, settled, groups, change }: { table: Routing; settled: Routing; groups: ModelGroup[]; change: (patch: Patch, said?: Said) => Promise<boolean> }) {
  const [open, setOpen] = useState<string | null>(null);
  /** The words being written: a job's, or a new one's; they stay while the dialog closes. */
  const [words, setWords] = useState<{ job: Job | null; typed?: Words }>({ job: null });
  const [writing, setWriting] = useState(false);
  const [deleting, setDeleting] = useState<Job | null>(null);

  /** Changes one job; an order or a mode of its own also answers its news. */
  const edit = (job: Job, next: Partial<Job>, said: string) =>
    change(({ jobs, news }) => ({ jobs: jobs.map((each) => (each.id === job.id ? { ...each, ...next } : each)), ...(next.mode && { news: without(news, job.id) }) }), { said });
  const taken = (name: string, except?: string) => table.jobs.some((job) => job.id !== except && job.name.toLowerCase() === name.trim().toLowerCase());
  const write = (job: Job | null, typed?: Words) => {
    setWords({ job, typed });
    setWriting(true);
  };

  const brigadier = table.picks === "brigadier";
  const rows = rowsOf(table, settled, groups);
  const coder = rows.find((row) => row.job.id === CODE_ID)?.shown.now ?? null;
  // Rust counts every job but Images.
  const full = table.jobs.filter((job) => job.id !== IMAGES_ID).length >= MAX_JOBS;
  const review = (on: boolean) => void change(() => ({ review: on }), { said: on ? "Review is on" : "Review is off" });
  /** From the picture to a job's order; the pressed job left the page, so the focus goes on to it there. */
  const openJob = (id: string) => {
    setOpen(id);
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-slot=settings-page] [data-job="${CSS.escape(id)}"]`)?.focus());
  };

  const finish = async (typed?: Words) => {
    setWriting(false);
    if (!typed) return;
    const { job } = words;
    const made: Job = { ...typed, ...AUTO, id: `job-${crypto.randomUUID().slice(0, 8)}`, own: null, on: null };
    if (!job) setOpen(made.id);
    const saved = job
      ? edit(job, typed, `${typed.name} saved`)
      : change(({ jobs }) => ({ jobs: [...jobs.filter((each) => !isSystemJob(each)), made, ...jobs.filter(isSystemJob)] }), { said: `${typed.name} added` });
    // Refused, the words come back to change.
    if (!(await saved)) write(job, typed);
  };

  return (
    <>
      <Choice
        value={table.picks}
        onChange={(picks) => {
          if (picks === "me") {
            setOpen(open ?? table.jobs[0]?.id ?? null);
            return void change(() => ({ picks }));
          }
          const own = table.jobs.some((job) => job.mode === "yours");
          void change(({ jobs }) => ({ picks, jobs: jobs.map((job) => (job.mode === "yours" ? { ...job, entries: [] } : job)) }), { said: own ? "Brigadier picks for every job. Your orders are kept." : undefined });
        }}
      />
      <News
        rows={rows}
        table={table}
        groups={groups}
        does={{
          back: ({ job }, from) =>
            void change(({ jobs, news }) => ({ news: without(news, job.id), jobs: jobs.map((each) => (each.id === job.id ? { ...each, entries: first(from, each.entries), kept: true } : each)) }), {
              said: `${job.name} is back on ${nameOf(groups, from)}`,
              news: { job: job.id, answer: "back" },
            }),
          read: ({ job }) => void change(({ news }) => ({ news: without(news, job.id) }), { news: { job: job.id, answer: "ok" } }),
          take: ({ job }, entry) =>
            void change(({ jobs, news }) => ({ news: without(news, job.id), jobs: jobs.map((each) => (each.id === job.id ? { ...each, own: first(entry, each.own ?? each.entries) } : each)) }), {
              said: `${job.name} now starts with ${nameOf(groups, entry)}`,
              news: { job: job.id, answer: "take" },
            }),
          dismiss: ({ job }) => void change(({ news }) => ({ news: without(news, job.id) }), { said: `${job.name} stays as you set it`, news: { job: job.id, answer: "dismiss" } }),
        }}
      />
      <SettingsSection
        title={brigadier ? "Who does what now" : "Jobs"}
        setting={ROUTING_ROWS.jobs.label}
        actions={
          <Button variant="soft" size="sm" data-slot="new-job" disabled={full} onClick={() => write(null)}>
            {!full && <Plus aria-hidden />}
            {full ? `${MAX_JOBS} jobs is the most` : "New job"}
          </Button>
        }
      >
        {brigadier ? (
          <Picture
            rows={rows}
            groups={groups}
            coder={coder}
            does={{
              review,
              words: write,
              own: (job) => {
                void change(() => ({ picks: "me" }));
                openJob(job.id);
              },
              // Only this job becomes the user's; an order kept from before stays aside.
              pick: ({ job, shown }: Row, entry) => {
                const own = first(entry, shown.entries);
                void change(
                  ({ jobs, news }) => ({ picks: "me", news: without(news, job.id), jobs: jobs.map((each) => (each.id === job.id ? { ...each, own, mode: "yours" } : { ...each, mode: "auto" })) }),
                  { said: `${job.name} starts with ${nameOf(groups, entry)}. Brigadier still picks the rest.` },
                );
                openJob(job.id);
              },
            }}
          />
        ) : (
          <Orders
            rows={rows}
            groups={groups}
            rules={table.rules}
            open={open}
            onOpen={setOpen}
            does={{
              review,
              words: write,
              entries: ({ job, shown }, own) => void edit(job, { own, mode: "yours" }, shown.yours ? `${job.name} changed` : `${job.name} is your order now`),
              mode: (job, mode) => void edit(job, mode === "auto" ? AUTO : { mode }, mode === "auto" ? `Brigadier picks for ${job.name}` : `${job.name} is back to your order`),
            }}
          />
        )}
      </SettingsSection>
      {brigadier && (
        <p className="text-xs text-pretty text-quiet-foreground">
          Picks follow public benchmarks matched to each job, skipping much costlier models without a clear lead. When another model is clearly ahead, its jobs switch and you're told here. Work already running keeps its model.
        </p>
      )}
      <Rules rules={table.rules} groups={groups} onSave={(rules) => change(() => ({ rules }), { said: rules.length > table.rules.length ? "Rule added" : "Rule removed" })} />

      <JobDialog open={writing} {...words} taken={taken} onDone={(typed) => void finish(typed)} onDelete={() => setDeleting(words.job)} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        destructive
        title={deleting ? `Delete “${deleting.name}”?` : null}
        description="Work already started keeps running."
        confirm="Delete job"
        onConfirm={() => {
          if (deleting) void change(({ jobs }) => ({ jobs: jobs.filter((job) => job.id !== deleting.id) }), { said: `${deleting.name} deleted` });
          setDeleting(null);
          setWriting(false);
        }}
      />
    </>
  );
}
