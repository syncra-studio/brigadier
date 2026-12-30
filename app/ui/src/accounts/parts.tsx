import { useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ExclamationMarkCircle, Spinner, Terminal } from "../icons";
import { Reload } from "../icons/review";
import { planName, setupWords } from "../../../shared/accounts";
import { type Run, SetupCode, runFailure } from "../onboarding/agents";
import { type Agent, errorText } from "../onboarding/api";
import { TerminalPane } from "../terminal/terminal";

/*
 * The parts Settings › Providers is built from, the old app's [D2053]: a row's title and line, an agent's mark,
 * Check again, and an install or sign-in's line under its agent. Every word about an agent comes from its adapter [D43].
 */

/** A row's text: its title over its line, each in the Settings rows' type. */
export const ROW_TITLE = "text-label font-medium";
export const ROW_LINE = "text-xs text-quiet-foreground";

export { OVERVIEW_ROWS, hasEmail, maskEmails, planName, standing, versionText } from "../../../shared/accounts";

/** What an action failed with, by key, and a way to run one that records it. */
export function useFailed() {
  const [failed, setFailed] = useState<Record<string, string>>({});
  const act = async (key: string, work: () => Promise<unknown>) => {
    setFailed(({ [key]: _, ...rest }) => rest);
    try {
      await work();
    } catch (cause) {
      setFailed((all) => ({ ...all, [key]: errorText(cause) }));
    }
  };
  return { failed, act };
}

/** An agent's mark on a soft tile: `lg` beside its page's title; `idle` outlines one not set up, `dim` fades one off. */
export function AgentMark({ agent, size = "md", idle = false, dim = false }: { agent: Agent; size?: "md" | "lg"; idle?: boolean; dim?: boolean }) {
  return (
    <span
      aria-hidden
      className={cx(
        "flex shrink-0 items-center justify-center rounded-nav",
        size === "lg" ? "size-11" : "size-8.5",
        idle ? "border border-divider text-muted-foreground" : "bg-fill text-strip-foreground",
        dim && "opacity-disabled",
      )}
    >
      {agent.mark ? (
        // Its mark, from its adapter (trusted, built in).
        <span className={cx("grid place-items-center svg:size-full", size === "lg" ? "size-5.5" : "size-4.25")} dangerouslySetInnerHTML={{ __html: agent.mark }} />
      ) : (
        <Terminal className={size === "lg" ? "size-5.5" : "size-4.25"} />
      )}
    </span>
  );
}

/** An agent's plan ("Max"), beside its name, cut short where the row has no room; `large` beside an agent page's title. */
export function PlanChip({ plan, large = false }: { plan: string; large?: boolean }) {
  return (
    <span className="flex min-w-0">
      <Badge variant="secondary" className={cx("max-w-full", !large && "text-2xs font-normal")}>
        <span className="truncate">{planName(plan)}</span>
      </Badge>
    </span>
  );
}

/** Check again, at the top of the page and of an agent's page. */
export function CheckAgainButton({ busy, label, onClick }: { busy: boolean; label: string; onClick: () => void }) {
  return (
    <Button variant="soft" size="sm" disabled={busy} aria-label={label} onClick={onClick}>
      <Reload aria-hidden className={busy ? "animate-spin motion-reduce:animate-none" : undefined} />
      Check again
    </Button>
  );
}

/**
 * A run's line while it goes, or why it failed, as the old app's Connect line and sign-in row drew it [D27, D29]: a
 * spinner (or the error mark), its words, Show output, then Cancel while it runs, Try again and Close once it failed;
 * under it, a sign-in's code field or device code. Its output stays folded unless asked for, the run fails without a
 * reason in words, or the agent's sign-in asks in its own prompt. `run` is the agent's own unless an added `account`'s
 * is given. Nothing while neither runs nor failed.
 */
export function SetupLine({
  agent,
  run = agent.setup,
  account,
  failed,
  onRetry,
  onCancel,
  className,
}: {
  agent: Agent;
  run?: Run | null;
  account?: string;
  failed?: string;
  onRetry: () => void;
  onCancel: () => void;
  className?: string;
}) {
  const [shown, setShown] = useState<boolean | null>(null);
  const label = agent.label;
  const problem = failed ?? runFailure(run, label);
  const text = problem ?? (run?.running ? setupWords(run, label) : null);
  if (!text) return null;
  const output = run && (shown ?? (Boolean(run.prompts) || (problem !== null && !run.running && !run.reason && !run.error)));
  return (
    <div className={cx("flex min-w-0 flex-col gap-2", className)}>
      <div className="flex min-w-0 items-center gap-2">
        {problem ? (
          <ExclamationMarkCircle className="size-icon-sm shrink-0 text-destructive" />
        ) : (
          <Spinner className="size-icon-sm shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" />
        )}
        <span role="status" className="min-w-0 flex-1 text-xs text-balance text-muted-foreground">
          {text}
        </span>
        {run && (
          <Button size="xs" variant="ghost" onClick={() => setShown(!output)}>
            {output ? "Hide output" : "Show output"}
          </Button>
        )}
        {problem && (
          <Button size="xs" variant="ghost" onClick={onRetry}>
            Try again
          </Button>
        )}
        <Button size="xs" variant="ghost" onClick={onCancel}>
          {problem ? "Close" : "Cancel"}
        </Button>
      </div>
      <SetupCode agent={agent} run={run} account={account} />
      {output && (
        <div className="flex h-64 overflow-hidden rounded-surface border border-divider">
          <TerminalPane id={run.id} />
        </div>
      )}
    </div>
  );
}
