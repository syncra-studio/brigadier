import { type ReactNode, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ArrowUpRight, Plug, Spinner, Terminal, Warning } from "../icons";
import { type Agent, planName, runFailure, type State, stateOf } from "../../../shared/accounts";
import type { Closing } from "./agents";
import { HERE, PILL } from "./parts";
import { LINK, SetupCode } from "./setup-code";

/** A test prompt's answer: `why` it didn't pass in plain words, what `kind` of problem it is, and its CLI's own words. */
export type Answer = { passed: boolean; kind?: string; why?: string; reason?: string | null };

/** A card's button: solid, so it reads on any agent's surface. */
const CARD_BUTTON = cx(PILL, "gap-1.75 border border-border bg-background px-3 text-foreground enabled:hover:bg-muted");

/** What stands in an agent's way: in one short line (its card names it, and the button sits beside it), its CLI's own under them, and the one next step: its `run` again, a new `sign-in`, or a `check`. `code`: a one-time code may do without the browser. */
type Problem = { text: string; code?: boolean; raw?: string | null; next: "run" | "sign-in" | "check" };

function problemOf(agent: Agent, label: string, state: State, failed: string | undefined, answer: Answer | undefined): Problem | null {
  const { setup } = agent;
  // A sign-in that ended badly yet left the agent signed in is no problem: its test prompt says whether it works.
  const ended = state === "ready" && setup?.action === "sign-in" ? null : runFailure(setup, label);
  if (failed !== undefined ? state === "install" : ended && setup?.action === "install")
    return { text: "Couldn't be installed.", raw: failed ?? setup?.reason, next: "run" };
  if (failed !== undefined ? state === "signIn" : ended && setup?.action === "sign-in")
    return { text: "Sign-in failed.", code: true, raw: failed ?? setup?.reason ?? setup?.error, next: "run" };
  if (failed !== undefined || state === "error") return { text: "Couldn't be checked.", raw: failed ?? agent.error, next: "check" };
  if (ended) return { text: ended, next: "check" };
  if (agent.refused) return { text: agent.refused, next: "sign-in" };
  if (state === "noModel") return { text: "This account has no AI models.", next: "sign-in" };
  if (state !== "ready" || !answer || answer.passed) return null;
  const { kind, why = "Couldn't answer.", reason } = answer;
  return { text: why, raw: reason, next: kind === "access" || kind === "sign-in" ? "sign-in" : "check" };
}

/**
 * An agent's card, our shape [D616]: its mark at the top, then its name (with its docs) over how it
 * stands, and the one thing it needs next. Installed, it takes its own surface, by the name its adapter gives.
 */
export function AgentCard({ agent, online, plain = false, starting, closing, settingUp = false, retrying, failed, testing = false, answer, glass = false, onAction, onCancel, onRetry }: {
  agent: Agent | undefined;
  online: boolean;
  /** First-run newcomer mode: use each provider's plain name where it has one. */
  plain?: boolean;
  starting: boolean;
  closing?: Closing | undefined;
  /** Install ended cleanly and onboarding is handing straight over to sign-in. */
  settingUp?: boolean;
  retrying: boolean;
  failed: string | undefined;
  /** Its test prompt is out, or about to be [D617]: it doesn't read Connected yet. */
  testing?: boolean;
  /** Its test prompt's answer, where one was asked. */
  answer?: Answer;
  /** Onboarding's: it says what Connect does and what the agent needs. Over the glow, unbranded (loading, installing) it's see-through, like the other steps' cards. */
  glass?: boolean;
  onAction: (action: "install" | "sign-in", byCode?: boolean) => void;
  onCancel: () => void;
  onRetry: () => void;
}) {
  const state = stateOf(agent);
  const setup = agent?.setup;
  // The sign-in run whose code goes in here, once asked for: by when it started, as every run of an agent has the same id.
  const [pasting, setPasting] = useState<number>();
  const label = (plain ? agent?.plain_label : null) ?? agent?.label ?? "";
  const waiting = starting || settingUp || state === "running";
  const problem = agent && !waiting && !testing ? problemOf(agent, label, state, failed, answer) : null;
  const installing = (starting && state === "install") || setup?.action === "install" || (settingUp && state !== "signIn");
  const updating = setup?.action === "update";
  const connected = state === "ready" && !waiting && !testing && !problem;
  const brand = agent?.brand && state !== "install" && state !== "checking" && !installing ? agent.brand : null;
  const browser = agent?.sign_in && !agent.sign_in_prompts;

  const page = state === "running" && setup?.action === "sign-in" ? setup.code_page : null;
  const useCode = (
    <button type="button" disabled={!online || starting || Boolean(closing)} onClick={() => onAction("sign-in", true)} className={cx(LINK, "cursor-pointer disabled:cursor-default")}>
      use a code
    </button>
  );
  // Its page can end in a code without being asked: the field alone, no second page.
  const pasteCode = (
    <button type="button" onClick={() => setPasting(setup!.created)} className={cx(LINK, "cursor-pointer")}>
      paste a code
    </button>
  );
  const pageLink = (text: string, onClick?: () => void) => (
    <a href={page!} target="_blank" rel="noreferrer" onClick={onClick} className={LINK}>
      {text}
    </a>
  );

  // Two lines at most, so every card keeps one height.
  const words: ReactNode = waiting
    ? installing
      ? glass
        ? `Installing ${agent?.label}. This takes a minute or two.`
        : `Installing ${label}…`
      : updating
        ? `Updating ${label}…`
        : !page || !agent
          ? "Your browser opens a sign-in page. Sign in, then come back."
          : setup?.device_code
            ? `Enter this code in your browser${agent.code_minutes ? ` within ${agent.code_minutes} minutes` : ""}.`
            : agent.code_minutes
              ? <>Sign in with your browser. {pageLink("Open the page")} or {useCode}</>
              : agent.code_only
                ? <>Sign in with your browser, then paste the code it shows. {pageLink("Open the page")}</>
                : <>Sign in with your browser. {pageLink("Open the page", () => setPasting(setup!.created))} or {pasteCode}</>
    : testing
      ? "Testing connection… This can take up to a minute."
      : state === "checking"
        ? "Checking…"
        : state === "install"
          ? glass && agent?.install
            ? `Connect installs ${agent.label}${agent.about ? `, ${agent.about}` : ""}.`
            : "Not installed"
          : glass
            ? `Found on ${HERE}.${browser ? " Connect opens its sign-in page in your browser." : ""}`
            : `Found on ${HERE} · Not signed in`;

  const action = agent && state !== "checking" && (state === "install" ? (agent.install ? "install" : null) : agent.sign_in ? "sign-in" : null);
  const again = problem && (problem.next === "check" || !action || (problem.next === "sign-in" && !browser));
  return (
    <li
      data-state={waiting ? "waiting" : state}
      data-brand={brand ?? undefined}
      className={cx(
        "agent-card flex min-h-39 min-w-0 flex-col gap-4 rounded-settings border p-5",
        brand ? "border-transparent" : glass ? "border-border bg-fill-subtle" : "border-border bg-card",
        !online && "opacity-disabled",
      )}
    >
      <div className="flex min-w-0 items-start justify-between gap-3">
        <span className={cx("grid size-8 shrink-0 place-items-center", state === "checking" && "animate-pulse")}>
          {agent?.mark ? (
            // Its mark, from its adapter (trusted, built in).
            <span aria-hidden className="grid size-full place-items-center svg:size-full" dangerouslySetInnerHTML={{ __html: agent.mark }} />
          ) : (
            <Terminal className="size-full" />
          )}
        </span>
        {glass && agent?.requirement && <span className="text-end text-xs text-muted-foreground">{agent.requirement}</span>}
      </div>
      <div className="mt-auto flex min-w-0 items-end gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <p className="flex min-w-0 items-center gap-1.5 text-lg font-medium">
            <span className="truncate">{label || " "}</span>
            {agent?.docs && (
              <a href={agent.docs} target="_blank" rel="noreferrer" aria-label={glass ? `Open ${label}` : `Open ${label} docs`} className="shrink-0 opacity-50 hover:opacity-100">
                <ArrowUpRight className="size-icon-md" />
              </a>
            )}
          </p>
          {problem ? (
            <div role="alert" className="flex min-w-0 flex-col text-xs">
              <p className={cx("flex min-w-0 gap-1.5", !brand && "text-destructive")}>
                <Warning className="mt-0.5 size-icon-sm shrink-0" />
                <span className="min-w-0 break-words">
                  <span className="sr-only">{label}: </span>
                  {problem.text}
                  {problem.code && agent?.code_minutes ? <> Retry or {useCode}</> : null}
                </span>
              </p>
              {problem.raw && (
                <p title={problem.raw} className="truncate text-muted-foreground">
                  Details: {problem.raw}
                </p>
              )}
            </div>
          ) : connected ? (
            <p title={agent?.path ?? undefined} className="flex min-w-0 items-center gap-1.5 text-xs">
              <Plug className="size-icon-md shrink-0" />
              <span className="truncate font-medium">Connected</span>
              {(agent?.plan || agent?.how) && <span className="truncate opacity-70">· {agent.plan ? planName(agent.plan) : agent.how}</span>}
            </p>
          ) : (
            <p role={waiting || testing ? "status" : undefined} title={agent?.path ?? undefined} className="flex min-w-0 gap-1.5 text-xs">
              {testing && <Spinner className="mt-0.5 size-icon-sm shrink-0 animate-spin" />}
              <span className="min-w-0 break-words opacity-70">{words}</span>
            </p>
          )}
        </div>
        {waiting ? (
          // While it runs: a spinner, which reads Cancel under the pointer [D616].
          <Button
            variant={null}
            size={null}
            aria-label={glass ? `Cancel connecting ${label}` : `Cancel ${installing ? "installing" : "signing in to"} ${label}`}
            disabled={starting || Boolean(closing)}
            onClick={onCancel}
            className={cx(CARD_BUTTON, "group")}
          >
            <span className="grid">
              <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.75 group-enabled:group-hover:invisible">
                <Spinner className="size-3.25 animate-spin" />
                {closing === "cancelled" ? "Cancelling…" : installing ? "Installing…" : updating ? "Updating…" : "Signing in…"}
              </span>
              <span aria-hidden className="invisible col-start-1 row-start-1 group-enabled:group-hover:visible">
                Cancel
              </span>
            </span>
          </Button>
        ) : again ? (
          <Button variant={null} size={null} className={CARD_BUTTON} disabled={!online || retrying} onClick={onRetry}>
            {retrying && <Spinner className="size-icon-md animate-spin" />}
            Retry
          </Button>
        ) : (
          action &&
          !connected &&
          !testing && (
            <Button variant={null} size={null} className={CARD_BUTTON} disabled={!online || retrying || Boolean(closing)} onClick={() => onAction(action)}>
              {problem ? (problem.next === "run" ? "Retry" : "Sign in") : glass ? "Connect" : action === "install" ? "Install" : agent?.sign_in}
            </Button>
          )
        )}
      </div>
      {/* A code to enter on its page; or, always needed or asked for when the browser couldn't hand the sign-in back, the code its page shows goes in here. */}
      {page && agent && <SetupCode agent={agent} label={label} run={setup} card pasting={agent.code_only || (pasting !== undefined && pasting === setup?.created)} />}
    </li>
  );
}
