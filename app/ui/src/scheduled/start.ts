import type { PermissionLevel } from "../components/composer/pickers";
import type { HomeDraft } from "../home/start";
import { activeSpace } from "../sidebar/active";
import { flagValue } from "../../../shared/scheduled";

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

const ALONE = ["--scratch", "--fast", "--overnight", "--carry-changes", "--local"];
/** `start` with each flag named in `flags` set to its value, true for one that stands alone, undefined for none. */
function withFlags(start: string[], flags: Record<string, string | true | undefined>): string[] {
  const kept: string[] = [];
  for (let at = 0; at < start.length; at++) {
    const flag = start[at]!;
    const own = ALONE.includes(flag) || at + 1 === start.length ? [flag] : [flag, start[++at]!];
    if (!(flag in flags)) kept.push(...own);
  }
  for (const [flag, value] of Object.entries(flags)) if (value !== undefined) kept.push(flag, ...(value === true ? [] : [value]));
  return kept;
}

/** Other words: the draft kept with the old ones (its mentions) goes. */
export const withText = (start: string[], text: string) => withFlags(start, { "--text": text, "--parts": undefined });

/** `start` with what was picked in the draft. */
export function withPicks(start: string[], change: Partial<HomeDraft>): string[] {
  const provider = change.pickedModel?.provider ?? flagValue(start, "--backend");
  let next = start;
  if ("project" in change)
    next = withFlags(next, change.project ? { "--project": change.project, "--base": undefined, "--scratch": undefined, "--space": undefined } : { "--project": undefined, "--base": undefined, "--scratch": true, "--space": activeSpace() });
  if (change.spot) next = withFlags(next, { "--base": change.spot.base ?? undefined, "--scratch": undefined });
  if (change.scratch) next = withFlags(next, { "--base": undefined, "--scratch": true });
  if (change.pickedModel) {
    const { model, effort, fast } = change.pickedModel;
    // Another agent has its own logins and levels.
    const other = provider !== flagValue(start, "--backend");
    next = withFlags(next, { "--backend": provider, "--model": model, "--effort": effort ?? undefined, "--fast": fast || undefined, ...(other && { "--account": undefined, "--level": undefined }) });
  }
  if ("accounts" in change) next = withFlags(next, { "--account": provider ? change.accounts?.[provider] : undefined });
  if (change.level) next = withFlags(next, { "--level": change.level });
  return next;
}
