import { useEffect, useRef, useState } from "react";

import { type Job, ROUTING_LINE, ROUTING_ROWS, type Routing, routingArgs } from "../../../shared/routing";
import type { ModelGroup } from "../components/composer/model-picker";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { SettingsRow } from "../components/settings-row";
import { Skeleton } from "../components/skeleton";
import { useDaemon } from "../daemon";
import { errorText, run } from "../onboarding/api";
import { asGroups } from "../session/model";
import { SettingsPage } from "./parts";
import { Jobs } from "./routing-jobs";
import { Rules } from "./routing-rules";

export type { Entry, Job, Now } from "../../../shared/routing";
export { ROUTING_ROWS } from "../../../shared/routing";

// The last table and models read, so the page paints at once and refreshes quietly [D262, D321].
const kept: { table: Routing | null; groups: ModelGroup[] } = { table: null, groups: [] };
/** Reads the table and keeps it; the app calls it at launch and after each model-list refresh. */
export const readRouting = (): Promise<Routing> => run(["routing"]).then((table) => (kept.table = table as Routing));
const readModels = () => run(["models", "--all"]).then((models) => (kept.groups = asGroups(models.groups)));
/** At launch: the table and the models the page names, kept for its first paint [D321]. */
export const preloadRouting = () => void Promise.all([readRouting(), readModels()]).catch(() => {});

/** The other windows' model pickers list again at once, without what a rule now bars or caps: as a model hidden in Providers does. */
const relist = (groups: ModelGroup[]) => groups[0] && localStorage.setItem("agentChanged", `${groups[0].provider} ${Date.now()}`);

type RoutingPatch = (current: Routing) => Partial<Pick<Routing, "jobs" | "rules" | "review">>;

/**
 * Settings › Routing: Work jobs, System jobs (Adversarial review + Images) and Rules.
 * Pure props for routing state; optimistic edits settle on Rust's reply or roll back with inline errors [D30].
 */
function RoutingPage({
  value,
  groups,
  onChange,
  error,
  offline = false,
}: {
  value: Routing | null;
  groups: ModelGroup[];
  onChange: (patch: RoutingPatch) => Promise<Routing>;
  error?: string | null;
  offline?: boolean;
}) {
  const [mine, setMine] = useState<{ base: Routing; shown: Routing } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<Job | null>(null);
  const [failed, setFailed] = useState<{ text: string; target: string } | null>(null);
  const ops = useRef(0);
  const shown = mine && mine.base === value ? mine.shown : value;

  const change = (patch: RoutingPatch, target: string, optimistic = true): Promise<boolean> => {
    if (!value || !shown) return Promise.resolve(false);
    const op = ++ops.current;
    const base = value;
    if (optimistic) setMine({ base, shown: { ...shown, ...patch(shown) } });
    setFailed(null);
    return onChange(patch).then(
      (back) => {
        if (op === ops.current) setMine({ base, shown: back });
        return true;
      },
      (cause: unknown) => {
        if (op === ops.current) {
          if (optimistic) setMine(null);
          setFailed({ text: errorText(cause), target });
        }
        return false;
      },
    );
  };

  return (
    <SettingsPage title="Routing" description={ROUTING_LINE}>
      {!shown ? (
        <SettingsCard className="settings-rows-flush">
          {error ? (
            <SettingsRow label={ROUTING_ROWS.jobs.label} error={error} />
          ) : (
            [0, 1, 2, 3].map((n) => (
              <div key={n} className="flex items-center gap-3.5 px-4 py-3">
                <Skeleton className="size-8 rounded-nav" />
                <Skeleton className="h-4 flex-1" />
              </div>
            ))
          )}
        </SettingsCard>
      ) : (
        <div className={cx("flex flex-col gap-10", offline && "pointer-events-none opacity-disabled")}>
          <ErrorLine error={error ?? (failed?.target === "work" ? failed.text : null)} />
          <Jobs
            jobs={shown.jobs}
            now={shown.now}
            review={shown.review}
            reviewNote={shown.notes.review}
            groups={groups}
            failed={failed}
            editing={editing}
            draft={draft}
            onEditing={(id) => {
              setEditing(id);
              if (failed?.target === id) setFailed(null);
            }}
            onDraft={(next) => {
              setDraft(next);
              if (failed?.target === "draft") setFailed(null);
            }}
            onSave={(apply, target, optimistic = true) => change((cur) => ({ jobs: apply(cur.jobs) }), target, optimistic)}
            onReview={(on) => change(() => ({ review: on }), "review")}
          />
          <Rules
            rules={shown.rules}
            groups={groups}
            error={failed?.target === "rules" ? failed.text : null}
            onSave={(rules) => change(() => ({ rules }), "rules").then((ok) => (ok && relist(groups), ok))}
          />
        </div>
      )}
    </SettingsPage>
  );
}

/** Daemon-wired Settings › Routing container with cross-window live refresh. */
export function RoutingSettings() {
  const { daemon, usage, routing } = useDaemon();
  const online = Boolean(daemon);
  const [value, setValue] = useState<Routing | null>(kept.table);
  const [groups, setGroups] = useState<ModelGroup[]>(kept.groups);
  const [error, setError] = useState<string | null>(null);

  const saving = useRef({ chain: Promise.resolve() as Promise<unknown>, latest: 0, kept: null as Routing | null });

  const refresh = () => {
    const mine = saving.current;
    const at = mine.latest;
    void mine.chain
      .then(() => Promise.all([readRouting(), readModels()]))
      .then(
        ([table, models]) => {
          if (at !== mine.latest) return;
          setValue(table);
          setGroups(models);
        },
        () => undefined,
      );
  };

  useEffect(() => {
    if (!online) return;
    setError(null);
    Promise.all([readRouting(), readModels()]).then(
      ([table, models]) => {
        setValue(table);
        setGroups(models);
      },
      (cause) => setError(errorText(cause)),
    );
  }, [online]);

  // Live refresh on usage ticks, remote/CLI routing edits, or Providers agent/model toggles.
  const seen = useRef({ usage, routing });
  useEffect(() => {
    if (!online) return;
    if (usage === seen.current.usage && routing === seen.current.routing) return;
    seen.current = { usage, routing };
    refresh();
  }, [online, usage, routing]);

  useEffect(() => {
    if (!online) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key === "agentChanged") refresh();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [online]);

  const send = (patch: RoutingPatch) => {
    const mine = saving.current;
    const n = ++mine.latest;
    const sent = mine.chain.then(() => {
      const current = kept.table ?? value;
      if (!current) throw new Error("Routing table not loaded");
      return run(routingArgs(current, patch(current))).then((back) => (kept.table = back as Routing));
    });
    mine.chain = sent.then(
      (back) => (mine.kept = back),
      () => undefined,
    );
    void mine.chain.then(() => n === mine.latest && mine.kept && setValue(mine.kept));
    return sent;
  };

  return (
    <RoutingPage
      value={value}
      groups={groups}
      onChange={send}
      error={error}
      offline={!online}
    />
  );
}
