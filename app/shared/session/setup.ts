// The worktree setup a thread draws while its agent starts.
import type { Session, Setup, Turn } from "../thread";

/**
 * While the session's agent is on its way and Rust has no word of its launch yet, its step shows starting under the
 * worktree, so the start reads in its order and its row runs on till the agent is up.
 */
export function launching(setup: Setup, cli: string | null): Setup {
  if (setup.state === "failed" || setup.steps.some((step) => step.kind === "cli" || (step.kind !== "background" && !(step.kind === "build" && step.beside) && step.state !== "done"))) return setup;
  return { ...setup, state: "running", steps: [...setup.steps, { kind: "cli", state: "running", cli, error: null }] };
}

/** Only its own turn can keep a setup open while the agent launches. */
export function threadSetup(setup: Session["setup"], items: Session["items"] | undefined, last: Turn | undefined, cli: string | null) {
  if (setup?.after == null || last?.status !== "running" || last.quiet) return setup;
  const input = items?.findLast((item) => item.kind === "message" && item.role === "user");
  return setup.after === input?.id ? launching(setup, cli) : setup;
}

/** The requested branch until Rust reports its first setup step. */
export function pendingSetup(base: string): Setup {
  return { state: "running", after: null, steps: [{ kind: "worktree", state: "running", branch: null, base, error: null }] };
}
