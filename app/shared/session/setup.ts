// The worktree setup a thread draws while its agent starts.
import { workKey } from "../blocks";
import type { Line } from "../lines";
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

/**
 * The worktree's setup row under its input, first in that turn [D70]: folded away with its turn's work, and under its
 * header opened [D77]. Until the input's row is in, the footer draws setup below the pending message.
 */
export function withSetup(rows: Line[], id: string, setup: Setup | null | undefined, open: ReadonlySet<string>): Line[] {
  const at = setup?.after ? rows.findIndex((row) => row.id === setup.after) : -1;
  if (!setup || at < 0) return rows;
  let next = rows[at + 1];
  // Over a turn that folds nothing else, the header opens and shuts the setup alone.
  if (next?.type === "work" && next.fold && next.open === null) {
    const key = next.toggleKey!;
    next = { ...next, open: key.startsWith("shut:") ? !open.has(key) : open.has(key) };
    rows = [...rows.slice(0, at + 1), next, ...rows.slice(at + 2)];
  }
  if (next?.type === "work" && next.open === false && (next.fold || setup.state === "done")) return rows;
  const input = rows[at]!;
  const turn = input.type === "item" ? input.turn : undefined;
  const line: Line = { type: "setup", id: `${id}:setup`, gap: next?.type === "work" || turn ? "part" : "turn", setup };
  if (next?.type === "work") return [...rows.slice(0, at + 2), line, ...rows.slice(at + 2)];
  // Its header is further down, under a row that came before its work: never a second one.
  if (!turn || rows.some((row, i) => i > at && row.type === "work" && row.turn.id === turn.id)) return [...rows.slice(0, at + 1), line, ...rows.slice(at + 1)];
  // The header is there before the turn's first step, under the id that step's header has, so nothing moves when it comes [D85].
  const head: Line = { type: "work", id: workKey(turn.id), gap: "turn", turn, work: undefined, open: null };
  return [...rows.slice(0, at + 1), head, line, ...rows.slice(at + 1)];
}
