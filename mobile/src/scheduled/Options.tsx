// What a schedule rarely needs changed, as the desktop's More options (scheduled/options.tsx): its model and login, its
// permissions, where a run works, and what holds it. Read here as the desktop's draft is, changed a flag at a time.
import { useEffect, useState } from "react";
import { accountId } from "../../../app/shared/accounts";
import { aheadBehind, baseBranches, type RepoInfo } from "../../../app/shared/rows";
import { flagValue, limitOptions, optionsLine, SCHEDULE_WORDS as W, waitOptions, withBase, withFlags, withModel } from "../../../app/shared/scheduled";
import type { Schedule } from "../../../app/shared/schedules";
import { LEVEL_WORDS, MODEL_WORDS, type PermissionLevel } from "../../../app/shared/session/composer";
import { latestOf, type ModelChoice, startModel } from "../../../app/shared/session/model";
import { confirm, pick } from "../ask";
import { ModelSheet } from "../compose/ModelSheet";
import { forMac } from "../compose/state";
import type { computers } from "../mac/mac";
import { FULL_ACCESS } from "../powers/Level";
import { Card } from "../kit";
import { useStartAgent } from "../start/agent";
import { Choice, PickRow } from "./parts";

type Lists = ReturnType<typeof computers.get>[string];

/** What `start` says of its model, login and permissions, and what a new chat there would start on where it says nothing. */
export function useForm(pc: string, ready: boolean, start: string[], { rows, projects }: Pick<Lists, "rows" | "projects">) {
  const { run, models } = forMac(pc);
  const id = flagValue(start, "--project");
  const project = projects.find((each) => each.id === id);
  // Only read: its own `pick` would change what the next chat starts on.
  const { groups, choice, account, accounts, logins, on, blocked } = useStartAgent(run, ready, project, latestOf(rows, id ?? null));
  const provider = flagValue(start, "--backend");
  const own: ModelChoice | null = provider ? { provider, model: flagValue(start, "--model") ?? "", effort: flagValue(start, "--effort") ?? null, ...(start.includes("--fast") && { fast: true }) } : null;
  const value = own ?? choice;
  const group = groups?.find((each) => each.provider === value?.provider);
  const model = group?.models.find((each) => each.id === value?.model);
  const levels = models.levelsOf(group?.levels ?? [], value?.provider, value?.model, groups ?? undefined);
  const flag = flagValue(start, "--level") as PermissionLevel | undefined;
  const usual = group?.level && levels.includes(group.level) ? group.level : (levels[0] ?? "ask");
  const held = group?.held === true;
  const level = !group ? flag : held ? "ask" : !flag ? usual : levels.includes(flag) ? flag : "ask";
  const login = flagValue(start, "--account");
  return {
    project, groups, value, model, levels: held ? (["ask"] as const) : levels, level, accounts, logins,
    modelName: model?.name ?? (value ? value.model || group?.label || value.provider : groups ? "No models yet" : "Reading models…"),
    on: (each: string) => (each === provider && login !== undefined ? accountId(accounts.find((agent) => agent.name === each), login) : on(each)),
    blocked: own ? undefined : blocked,
    /** `start` whole, on the model and login shown; null till there is one. */
    args: own ? (login === undefined && account !== undefined && provider === choice?.provider ? withFlags(start, { "--account": account }) : start) : choice && !blocked ? withFlags(withModel(start, choice), { "--account": account }) : null,
  };
}
export type Form = ReturnType<typeof useForm>;

type Set = Pick<Schedule, "same" | "limit" | "decide">;
export const optionsOf = (form: Form, set: Set) => optionsLine({ model: form.value ? form.modelName : undefined, effort: form.value?.effort, level: form.level, same: set.same, limit: set.limit, decide: set.decide });

export function Options({ pc, ready, form, start, same, limit = 0, decide = 0, onChange }: Set & { pc: string; ready: boolean; form: Form; start: string[]; onChange: (change: Partial<Set & Pick<Schedule, "start">>) => void }) {
  const [picking, setPicking] = useState(false);
  const { groups, value, project } = form;
  const setLevel = async (next: string) => {
    if (next === "full" && !(await confirm({ ...FULL_ACCESS, note: undefined }))) return;
    onChange({ start: withFlags(start, { "--level": next }) });
  };
  const onLogin = (provider: string, account: string, picked?: ModelChoice) => {
    const next = picked ?? (value?.provider === provider ? value : startModel(null, undefined, groups?.filter((each) => each.provider === provider), true));
    if (next) onChange({ start: withFlags(withModel(start, next), { "--account": account }) });
  };
  return (
    <>
      <Card>
        <PickRow label={MODEL_WORDS.title} shown={form.modelName} line={[value?.effort && `${value.effort} effort`, value?.fast && "Fast"].filter(Boolean).join(" · ")} disabled={!value || !groups} onPress={() => setPicking(true)} />
        {form.level ? (
          <Choice key="level" label={W.permissions} line={form.level === "ask" && W.asks} value={form.level} options={LEVEL_WORDS.filter((each) => (form.levels as readonly string[]).includes(each.level) || each.level === form.level).map((each) => ({ value: each.level, label: each.label, line: each.detail }))} onChange={(next) => void setLevel(next)} />
        ) : null}
        {/* A folder of repositories has no one branch: each run claims the copies it needs. */}
        {project && project.kind !== "folder" ? <WorksIn key={project.id} pc={pc} ready={ready} project={project.id} start={start} same={same} onStart={(next) => onChange({ start: next })} /> : null}
        <Choice key="same" label={W.eachRun} line={same && W.cleared} value={same ? "same" : "new"} options={[{ value: "same", label: W.sameChat }, { value: "new", label: W.newChat }]} onChange={(next) => onChange({ same: next === "same" })} />
        <Choice key="limit" label={W.limit} line={W.limitLine} value={String(limit)} options={limitOptions(limit)} onChange={(next) => onChange({ limit: Number(next) })} />
        <Choice key="decide" label={W.noAnswer} value={String(decide)} options={waitOptions(decide)} onChange={(next) => onChange({ decide: Number(next) })} />
      </Card>
      {picking && groups && value ? <ModelSheet groups={groups} value={value} accounts={form.accounts} logins={form.logins} on={form.on} onLogin={onLogin} onPick={(next) => onChange({ start: withModel(start, next) })} onClose={() => setPicking(false)} /> : null}
    </>
  );
}

/** Each run's own copy of a branch, or no checkout at all. */
function WorksIn({ pc, ready, project, start, same, onStart }: { pc: string; ready: boolean; project: string; start: string[]; same: boolean; onStart: (start: string[]) => void }) {
  const [repo, setRepo] = useState<RepoInfo | null>(null);
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    void forMac(pc).run(["projects", "branches", project]).then((reply) => !gone && reply.ok && setRepo(reply.repo));
    return () => void (gone = true);
  }, [pc, ready, project]);
  const scratch = start.includes("--scratch");
  const base = flagValue(start, "--base") ?? repo?.current;
  const open = async () => {
    const listed = repo ? baseBranches(repo) : [];
    const more = repo ? baseBranches(repo, "*").filter((each) => !listed.includes(each)) : [];
    const all = [W.noCheckout, ...listed, ...more];
    const at = await pick({ title: W.worksIn, options: [W.noCheckout, ...listed], more, lines: [same ? W.noCheckoutSame : W.noCheckoutTip, ...all.slice(1).map((each) => repo ? aheadBehind(repo, each) : undefined)], selected: scratch ? 0 : base ? all.indexOf(base, 1) : -1, note: "Each run works in a new copy of the branch you pick." });
    if (at !== null && all[at]) onStart(withBase(start, at === 0 ? null : all[at]));
  };
  return <PickRow label={W.worksIn} line={scratch && (same ? W.noCheckoutSame : W.noCheckoutTip)} shown={scratch ? W.noCheckout : base ? W.copyOf(base) : "Reading branches…"} onPress={() => void open()} />;
}
