import { ask } from "../daemon";
import type { ModelChoice } from "../components/composer/model-picker";
import { sessionId } from "../../../shared/session/side";

/**
 * A new chat opened while its first message is typed in Home (Codex's: its turns name their folder), so Enter finds its agent ready [D186, D202]:
 * Rust's `warm` makes the session (listed nowhere) and opens Codex in the project's folder; Enter's start takes
 * it by its id, its worktree made then. A change of project, agent or account opens another; leaving Home or a
 * few idle minutes deletes it.
 */
type Warm = { id: string; key: string; at: number; ready: boolean; dropped?: boolean; refused?: boolean };

let warm: Warm | null = null;
let idle: ReturnType<typeof setTimeout> | undefined;
/** Idle this long after the last keystroke, it goes. */
const IDLE_MS = 3 * 60_000;
/** Older than this it isn't taken: Rust's sweep deletes one at 10 minutes. */
const TAKE_MS = 8 * 60_000;

const keyOf = (project: string, model: ModelChoice, level?: string, account?: string) =>
  JSON.stringify([project, model.provider, model.model, model.effort ?? null, Boolean(model.fast), level ?? null, account ?? null]);

function drop(): void {
  clearTimeout(idle);
  const was = warm;
  warm = null;
  if (!was) return;
  // One still opening is deleted once its reply comes.
  was.dropped = true;
  if (was.ready && !was.refused) ask({ op: "run", args: ["delete", was.id] }, () => {});
}

/** Called as Home's words change: opens one for a new worktree's chat, else drops any; Rust refuses an agent that can't. */
export function warmFor(project: string | null, worktree: boolean, model: ModelChoice | undefined, level?: string, account?: string): void {
  if (!project || !worktree || !model) return drop();
  const key = keyOf(project, model, level, account);
  if (warm?.key !== key) open(key, project, model, level, account);
  clearTimeout(idle);
  idle = setTimeout(drop, IDLE_MS);
}

function open(key: string, project: string, model: ModelChoice, level?: string, account?: string): void {
  drop();
  const id = sessionId();
  const one: Warm = { id, key, at: Date.now(), ready: false };
  warm = one;
  const args = ["warm", id, "--backend", model.provider, "--project", project, "--model", model.model];
  if (model.effort) args.push("--effort", model.effort);
  if (account !== undefined) args.push("--account", account);
  if (model.fast) args.push("--fast");
  if (level) args.push("--level", level);
  ask({ op: "run", args }, (reply) => {
    one.ready = true;
    if (one.dropped) ask({ op: "run", args: ["delete", id] }, () => {});
    else if (reply.ok !== true) {
      // Refused (a setup script, a sign-in): what it made goes, and it isn't asked again for this
      // project, agent and account; the start goes as before.
      one.refused = true;
      ask({ op: "run", args: ["delete", id] }, () => {});
    }
  });
}

/** Enter's start: the id of the one opened for this project, model, level and account, ready and fresh; else none, any other dropped. */
export function takeWarm(project: string | null, model: ModelChoice, level?: string, account?: string): string | undefined {
  const one = warm;
  if (one && project && one.ready && !one.refused && one.key === keyOf(project, model, level, account) && Date.now() - one.at < TAKE_MS) {
    clearTimeout(idle);
    warm = null;
    return one.id;
  }
  drop();
  return undefined;
}

/** Leaving Home. */
export const dropWarm = drop;
