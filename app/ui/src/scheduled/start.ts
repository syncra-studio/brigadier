import type { PermissionLevel } from "../components/composer/pickers";
import type { HomeDraft } from "../home/start";
import { activeSpace } from "../sidebar/active";
import { flagValue, withBase, withFlags, withModel, withProject } from "../../../shared/scheduled";

/* A schedule's start arguments, read as Home's draft and changed a flag at a time, so what isn't touched stays as it was. */

/** The draft a schedule's start arguments say: its project, place, model, level and account, as Home would send them. */
export function draftOfStart(start: string[]): HomeDraft {
  const arg = (flag: string) => flagValue(start, flag);
  const has = (flag: string) => start.includes(flag);
  const at = arg("--project") ?? null;
  const [provider, model, account] = [arg("--backend"), arg("--model"), arg("--account")];
  return {
    project: at,
    pickedModel: provider && model ? { provider, model, effort: arg("--effort") ?? null, ...(has("--fast") && { fast: true }) } : undefined,
    focus: 0,
    accounts: provider && account !== undefined ? { [provider]: account } : undefined,
    level: arg("--level") as PermissionLevel | undefined,
    overnight: has("--overnight") || undefined,
    spot: at ? { project: at, base: arg("--base") } : undefined,
    scratch: at && has("--scratch") ? at : undefined,
  };
}

/** `start` with what was picked in the draft. */
export function withPicks(start: string[], change: Partial<HomeDraft>): string[] {
  const provider = change.pickedModel?.provider ?? flagValue(start, "--backend");
  let next = start;
  if ("project" in change) next = withProject(next, change.project ?? null, activeSpace());
  if (change.spot) next = withBase(next, change.spot.base ?? undefined);
  if (change.scratch) next = withBase(next, null);
  if (change.pickedModel) next = withModel(next, change.pickedModel);
  if ("accounts" in change) next = withFlags(next, { "--account": provider ? change.accounts?.[provider] : undefined });
  if (change.level) next = withFlags(next, { "--level": change.level });
  return next;
}
