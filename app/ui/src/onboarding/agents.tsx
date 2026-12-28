import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { useDaemon } from "../daemon";
import { ArrowUpRight, Plug, Spinner, Terminal, Warning } from "../icons";
import { type Agent, checkAll, checkOne, errorText, run, store, useAgents } from "./api";
import { HERE, PILL, RAISED_BUTTON, StepFooter, StepHeader } from "./parts";
import { DeviceCode, SetupCode, TestFailed, type TestFailure } from "./setup-code";
import { type Run, type State, runFailure, stateOf } from "../../../shared/accounts";

export { DeviceCode, SetupCode, type Run, runFailure, stateOf };

/** How often an agent is checked again while its install or sign-in runs. */
const RECHECK_MS = 2000;

/** Connected first, then found on this computer, then the rest. */
const RANK: Record<State, number> = { ready: 0, noModel: 1, signIn: 1, running: 2, install: 2, error: 3, checking: 4 };

type SetupAction = "install" | "sign-in" | "update";
/** Each agent whose run was asked for and hasn't answered yet, with which: one window-wide, so a view drawn again (the sidebar collapsed) or another of the same agent still knows. */
const startingRuns = store<Readonly<Record<string, SetupAction>>>({});
/** Each agent whose updater ended well and whose new version is still being checked, window-wide as above. */
const verifyingRuns = store<Readonly<Record<string, boolean>>>({});
// Window-wide poll & close dedup so dual-mounted `UpdatesRow` + Settings/Onboarding never fire duplicate 2s polls or closes.
const pollRefs = new Map<string, { refs: number; timer: number }>();
/** Each agent whose run is being closed, and whether the user cancelled it or it was over. */
type Closing = "cancelled" | "over";
const closingRuns = store<Readonly<Record<string, Closing>>>({});

/**
 * What drives an agent's card: its install or sign-in run, checked again while it goes and closed once it ends well,
 * and why one failed; a finished install waits for its Sign in to be pressed. Onboarding's step and the model picker's Set up share it.
 */
export function useAgentSetup(list: Agent[] | undefined, online: unknown) {
  const starting = startingRuns.use();
  const verifying = verifyingRuns.use();
  const closing = closingRuns.use();
  const [failed, setFailed] = useState<Record<string, string>>({});

  // While a run goes its agent is checked again (deduped window-wide); one that ended well goes by itself.
  const runningNames = list?.filter((agent) => agent.setup?.running).map((agent) => agent.name).join(" ") ?? "";
  useEffect(() => {
    const names = runningNames.split(" ").filter(Boolean);
    if (!names.length || !online) return;
    for (const name of names) {
      const held = pollRefs.get(name);
      if (held) held.refs++;
      // Poll cached setup state while running so we don't live-probe the CLI binary while it's being overwritten.
      else pollRefs.set(name, { refs: 1, timer: window.setInterval(() => void checkOne(name, true), RECHECK_MS) });
    }
    return () => {
      for (const name of names) {
        const held = pollRefs.get(name);
        if (!held) continue;
        if (--held.refs === 0) {
          clearInterval(held.timer);
          pollRefs.delete(name);
        }
      }
    };
  }, [runningNames, online]);
  const endedWell = list?.filter((agent) => agent.setup && !agent.setup.running && agent.setup.code === 0);
  const endedKey = endedWell?.map((agent) => `${agent.name}:${agent.setup!.action}`).join(" ");
  useEffect(() => {
    for (const agent of endedWell ?? []) void close(agent.name, agent.setup!.action === "update");
    // endedKey names exactly what endedWell holds.
  }, [endedKey]);

  // Closed, then the agent is checked again, live; `verify`: it counts as verifying until that check is in.
  const close = (name: string, verify = false, why: Closing = "over") => {
    if (closingRuns.get()[name]) return Promise.resolve();
    closingRuns.set({ ...closingRuns.get(), [name]: why });
    if (verify) verifyingRuns.set({ ...verifyingRuns.get(), [name]: true });
    return run(["setup", name, "close"])
      .then(
        () => checkOne(name),
        (cause) => setFailed((all) => ({ ...all, [name]: errorText(cause) })),
      )
      .finally(() => {
        const { [name]: _c, ...restClosing } = closingRuns.get();
        closingRuns.set(restClosing);
        const { [name]: _, ...rest } = verifyingRuns.get();
        verifyingRuns.set(rest);
      });
  };

  const begin = async (agent: Agent, action: SetupAction) => {
    setFailed(({ [agent.name]: _, ...rest }) => rest);
    startingRuns.set({ ...startingRuns.get(), [agent.name]: action });
    try {
      // Wide, so a link it prints stays on one line; fewer rows than its pane, as a picker drawn taller and then
      // shrunk to the pane shows its top lines twice, while one grown redraws clean.
      await run(["setup", agent.name, action, "--cols", "500", "--rows", "10"]);
      await checkOne(agent.name, true);
      return true;
    } catch (cause) {
      setFailed((all) => ({ ...all, [agent.name]: errorText(cause) }));
      return false;
    } finally {
      const { [agent.name]: _, ...rest } = startingRuns.get();
      startingRuns.set(rest);
    }
  };

  return { starting, verifying, closing, failed, begin, close };
}

/**
 * Connecting the agents, as the old app drew it [D43, D45]: a card each, two to a row, connected
 * ones first. Each card says how its agent stands and offers the one thing it needs next: Install
 * (the vendor's own installer) or Sign in (its own, in the browser), the card
 * waiting meanwhile; both run unseen on a host. Every word on a card comes from its adapter;
 * nothing here names a provider. Continue needs one agent with a model to pick.
 */
/**
 * Each agent's test prompt and its answer, by how it stood when asked: kept for the rest of onboarding, so Back then
 * Continue doesn't ask it again; a new install, sign-in or account asks again [D626].
 */
type Answer = { passed: boolean; reason?: unknown; login?: unknown };
const asked = new Map<string, { standing: string; answer: Promise<Answer> }>();
const standing = (agent: Agent) => JSON.stringify([agent.path, agent.version, agent.signed_in, agent.how, agent.plan, agent.logins, agent.models?.map((m) => m.id)]);

export function AgentsStep({
  plain = false,
  finishing = false,
  finishError = null,
  onBack,
  onContinue,
}: {
  plain?: boolean;
  finishing?: boolean;
  finishError?: string | null;
  onBack: () => void;
  onContinue: () => void;
}) {
  const { daemon } = useDaemon();
  const { list, checking, error } = useAgents();
  // Set once every agent has finished its live check, so cards don't freeze on stale cache or jump.
  const [order, setOrder] = useState<string[] | null>(null);
  const online = Boolean(daemon);
  const { starting, closing, failed, begin, close } = useAgentSetup(list, daemon);
  const [testing, setTesting] = useState<ReadonlySet<string>>(new Set());
  const [retried, setRetried] = useState<ReadonlySet<string>>(new Set());
  const [waiting, setWaiting] = useState(false);
  const [untested, setUntested] = useState<Record<string, TestFailure>>({});
  const [thenSignIn, setThenSignIn] = useState<ReadonlySet<string>>(new Set());
  const lastFocusCheck = useRef(0);

  useEffect(() => {
    if (daemon) void checkAll(true);
  }, [daemon]);

  // Installed some other way meanwhile (a terminal): recheck on focus, throttled and never during an active setup run.
  const missing = list?.some((agent) => stateOf(agent) === "install");
  const anyRunning = Boolean(list?.some((agent) => starting[agent.name] || agent.setup?.running));
  useEffect(() => {
    if (!missing || anyRunning) return;
    const onFocus = () => {
      if (Date.now() - lastFocusCheck.current < 10_000) return;
      lastFocusCheck.current = Date.now();
      void checkAll();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [missing, anyRunning]);

  // An agent turned off in Settings › Providers isn't offered here [D2079].
  const agents = (list ?? []).filter((agent) => agent.enabled);
  const allChecked = list !== undefined && !checking.has("*") && agents.every((agent) => stateOf(agent) !== "checking");
  useEffect(() => {
    if (allChecked && order === null) {
      setOrder(agents.toSorted((a, b) => RANK[stateOf(a)] - RANK[stateOf(b)]).map((agent) => agent.name));
    }
  }, [allChecked, order, agents]);
  const rankOf = (name: string) => {
    const idx = order?.indexOf(name) ?? -1;
    return idx === -1 ? 999 : idx;
  };
  const sorted = order ? agents.toSorted((a, b) => rankOf(a.name) - rankOf(b.name)) : agents;
  const displayName = (agent: Agent) => (plain ? agent.plain_label : null) ?? agent.label;
  // Counted as its card reads: one signing in, installing or failed isn't Connected.
  const handingOff = (agent: Agent) => thenSignIn.has(agent.name) && !failed[agent.name] && !runFailure(agent.setup, displayName(agent));
  const running = agents.filter((agent) => starting[agent.name] || agent.setup?.running || handingOff(agent));
  // A run still going when the step is left (Back or Continue) is cancelled, never left behind on a step not shown.
  const left = useRef<string[]>([]);
  left.current = running.map((agent) => agent.name);
  const closeOnce = (name: string, tries = 0) => {
    if (startingRuns.get()[name] && tries < 20) setTimeout(closeOnce, 200, name, tries + 1);
    else void close(name);
  };
  useEffect(() => () => left.current.forEach((name) => closeOnce(name)), []);
  // So is a sign-in the app was quit on: its run outlives the app, and would hide an agent that's ready without it.
  const swept = useRef(false);
  useEffect(() => {
    if (!online || !list || swept.current) return;
    swept.current = true;
    for (const { name, setup } of list) if (setup?.running && setup.action === "sign-in" && !starting[name]) void close(name);
  }, [online, list]);
  const ready = agents.filter((agent) => agent.models?.length && !untested[agent.name] && !failed[agent.name] && !running.includes(agent));

  useEffect(() => {
    if (waiting || finishing) return;
    for (const agent of agents) {
      // Until a Retry's run has answered, the list still holds the failure it follows.
      if (!thenSignIn.has(agent.name) || starting[agent.name]) continue;
      const state = stateOf(agent);
      if (failed[agent.name] || runFailure(agent.setup, displayName(agent))) {
        setThenSignIn((names) => new Set([...names].filter((name) => name !== agent.name)));
        continue;
      }
      if (agent.setup || state === "checking" || state === "install") continue;
      setThenSignIn((names) => new Set([...names].filter((name) => name !== agent.name)));
      if (state === "signIn" && !agent.sign_in_prompts) void begin(agent, "sign-in");
    }
  }, [list, thenSignIn, starting, failed, waiting, finishing]);

  const forget = (agent: Agent, showTesting = false) => {
    setUntested(({ [agent.name]: _, ...rest }) => rest);
    if (showTesting) setRetried((names) => new Set(names).add(agent.name));
    // Its answer goes, but a test still out is waited on by the next: both use its one test folder.
    const was = asked.get(agent.name);
    if (was) asked.set(agent.name, { standing: "", answer: was.answer.then(() => ({ passed: true })) });
  };

  const act = (agent: Agent, action: "install" | "sign-in") => {
    forget(agent);
    // This step shows no terminal, so a sign-in that asks in one would wait unseen: Settings has it. Here it's checked again.
    if (action === "sign-in" && agent.sign_in_prompts) return void checkOne(agent.name);
    if (action === "install") setThenSignIn((names) => new Set(names).add(agent.name));
    void begin(agent, action);
  };

  const cancel = (name: string) => {
    setThenSignIn((names) => new Set([...names].filter((each) => each !== name)));
    void close(name, false, "cancelled");
  };

  // Its test prompt, once for how it stands now; one that didn't answer says why on its card, this step drawn again too.
  const ask = (agent: Agent) => {
    const now = standing(agent);
    const was = asked.get(agent.name);
    if (was?.standing !== now) {
      // After any test of it still out: both use its one test folder.
      const answer: Promise<Answer> = (was?.answer ?? Promise.resolve())
        .then(() => run(["agents", "test", agent.name]))
        .then(
          (reply) => reply as Answer,
          (cause) => ({ passed: false, reason: errorText(cause), login: null }),
        );
      asked.set(agent.name, { standing: now, answer });
    }
    const { answer } = asked.get(agent.name)!;
    setTesting((names) => new Set(names).add(agent.name));
    void answer.then((reply) => {
      setTesting((names) => new Set([...names].filter((name) => name !== agent.name)));
      setRetried((names) => new Set([...names].filter((name) => name !== agent.name)));
      if (!reply.passed && asked.get(agent.name)?.answer === answer)
        setUntested((all) => ({ ...all, [agent.name]: { label: displayName(agent), reason: String(reply.reason ?? ""), login: (reply.login as string | null) ?? null } }));
    });
    return answer;
  };

  // Each agent is asked as soon as its live check settles and it reads Connected, so Continue seldom waits on it.
  const readyKey = checking.has("*") ? "" : ready.map((agent) => `${agent.name}:${standing(agent)}`).join(" ");
  useEffect(() => {
    if (online && readyKey) for (const agent of ready) void ask(agent);
    // readyKey names exactly what ready holds.
  }, [readyKey, daemon]);

  // All answered goes on, else their cards say why, and Continue again goes on with those that did.
  const testThenContinue = async () => {
    setWaiting(true);
    const answers = await Promise.all(ready.map(ask));
    setWaiting(false);
    if (answers.every((reply) => reply.passed)) onContinue();
  };

  const description =
    list === undefined && error
      ? "The agents couldn't be checked."
      : "Pick one you already use, or start free. You can add more later.";
  const connectedNote = ready.find((agent) => agent.connected_note)?.connected_note;

  return (
    <div className="onboarding-step flex min-h-0 flex-1 flex-col">
      <StepHeader title="Choose your AI" description={description} />
      <div className="scroll-gutter-both mt-12 min-h-0 flex-1 overflow-y-auto px-6 pb-2">
        <div className="mx-auto flex w-full max-w-onboarding flex-col gap-3">
          {!online && <p className="text-sm text-muted-foreground">Brigadier isn't answering · reconnecting…</p>}
          {error && (
            <div className="flex items-center gap-3 text-sm">
              <ErrorLine size="sm" error={error} />
              <Button variant={null} size={null} className={RAISED_BUTTON} disabled={!online || checking.has("*")} onClick={() => void checkAll()}>
                Try again
              </Button>
            </div>
          )}
          {list?.length === 0 ? (
            <p className="rounded-settings border border-border bg-card px-4 py-6 text-center text-sm text-muted-foreground">No agents are available in this build.</p>
          ) : (
            <ul className="onboarding-agent-grid">
              {sorted.map((agent) => (
                <AgentCard
                  key={agent.name}
                  agent={agent}
                  online={online}
                  plain={plain}
                  starting={Boolean(agent && starting[agent.name])}
                  closing={closing[agent.name]}
                  settingUp={handingOff(agent)}
                  retrying={Boolean(agent && checking.has(agent.name))}
                  failed={failed[agent.name] ?? (untested[agent.name] && "Didn't answer its test prompt")}
                  testing={(waiting || retried.has(agent.name)) && testing.has(agent.name)}
                  onAction={(action) => act(agent, action)}
                  onCancel={() => agent && cancel(agent.name)}
                  onRetry={() => agent && void checkOne(agent.name)}
                  onRetest={untested[agent.name] && !untested[agent.name].login ? () => forget(agent, true) : undefined}
                  glass
                />
              ))}
            </ul>
          )}
          <TestFailed failures={Object.values(untested)} />
          <ErrorLine size="sm" error={finishError} />
          <p className="text-xs text-setup-hint">{connectedNote ?? "You can connect more accounts anytime in Settings."}</p>
        </div>
      </div>
      <StepFooter
        onBack={onBack}
        count={waiting ? "Sending a test prompt…" : list && `${ready.length} of ${agents.length} connected`}
        primary={{ label: "Continue", onClick: () => void testThenContinue(), busy: waiting || finishing, disabled: ready.length === 0 || finishing }}
      />
    </div>
  );
}

/** A card's button: solid, so it reads on any agent's surface. */
const CARD_BUTTON = cx(PILL, "gap-1.75 border border-border bg-background px-3 text-foreground enabled:hover:bg-muted");

/**
 * An agent's card, our shape [D616]: its mark at the top, then its name (with its docs) over how it
 * stands, and the one thing it needs next. Installed, it takes its own surface, by the name its adapter gives.
 */
export function AgentCard({ agent, online, plain = false, starting, closing, settingUp = false, retrying, failed, testing = false, glass = false, onAction, onCancel, onRetry, onRetest }: {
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
  /** Its test prompt is out [D617]. */
  testing?: boolean;
  /** Over the onboarding glow: unbranded (loading, installing) it's see-through, like the other steps' cards. */
  glass?: boolean;
  onAction: (action: "install" | "sign-in") => void;
  onCancel: () => void;
  onRetry: () => void;
  /** Its test prompt failed other than by its sign-in: Retry asks it again. */
  onRetest?: () => void;
}) {
  const state = stateOf(agent);
  const setup = agent?.setup;
  const label = (plain ? agent?.plain_label : null) ?? agent?.label ?? "";
  const waiting = starting || settingUp || state === "running";
  // A sign-in that ended badly yet left the agent signed in is no problem: its test prompt says whether it works.
  const signedInAnyway = state === "ready" && setup?.action === "sign-in";
  const problem = failed ?? (state === "error" ? agent?.error : null) ?? (signedInAnyway ? null : runFailure(setup, label));
  const installing = (starting && state === "install") || setup?.action === "install" || (settingUp && state !== "signIn");
  const updating = setup?.action === "update";
  const connected = state === "ready" && !waiting && !problem;
  const brand = agent?.brand && state !== "install" && state !== "checking" && !installing ? agent.brand : null;

  const line = problem ? (
    <>
      <Warning className="size-icon-sm shrink-0" />
      <span className="truncate">{problem}</span>
    </>
  ) : testing ? (
    <>
      <Spinner className="size-icon-sm shrink-0 animate-spin" />
      <span className="truncate">Testing connection…</span>
    </>
  ) : connected ? (
    <>
      <Plug className="size-icon-md shrink-0" />
      <span className="truncate font-medium">Connected</span>
      {(agent?.plan || agent?.how) && (
        <span className="truncate opacity-70">· {agent.plan ? `${agent.plan.charAt(0).toUpperCase()}${agent.plan.slice(1)}` : agent.how}</span>
      )}
    </>
  ) : (
    <span className="truncate opacity-70">
      {waiting
        ? installing
          ? glass
            ? "Setting up…"
            : `Installing ${label}…`
          : updating
            ? `Updating ${label}…`
            : glass
              ? "Finish signing in in your browser"
              : "Complete sign-in in your browser"
        : state === "checking"
          ? "Checking…"
          : state === "install"
            ? (glass && agent?.requirement) || "Not installed"
            : state === "signIn"
              ? glass
                ? `Found on ${HERE}`
                : `Found on ${HERE} · Not signed in`
              : state === "noModel"
                ? `${agent?.how || "Signed in"} · No model available`
                : agent?.signed_in === false
                  ? "No sign-in needed"
                  : "Signed in"}
    </span>
  );

  const action = agent && state !== "checking" && (state === "install" ? (agent.install ? "install" : null) : agent.sign_in ? "sign-in" : null);
  return (
    <li
      data-state={waiting ? "waiting" : state}
      data-brand={brand ?? undefined}
      className={cx(
        "agent-card flex min-h-36 min-w-0 flex-col gap-4 rounded-settings border p-5",
        brand ? "border-transparent" : glass ? "border-border bg-fill-subtle" : "border-border bg-card",
        !online && "opacity-disabled",
      )}
    >
      <span className={cx("grid size-8 place-items-center", state === "checking" && "animate-pulse")}>
        {agent?.mark ? (
          // Its mark, from its adapter (trusted, built in).
          <span aria-hidden className="grid size-full place-items-center svg:size-full" dangerouslySetInnerHTML={{ __html: agent.mark }} />
        ) : (
          <Terminal className="size-full" />
        )}
      </span>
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
          <p role={problem ? "alert" : undefined} title={problem ?? agent?.path ?? undefined} className={cx("flex min-w-0 items-center gap-1.5 text-xs", problem && !brand && "text-destructive")}>
            {line}
          </p>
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
                {closing === "cancelled" ? "Cancelling…" : installing ? (glass ? "Setting up…" : "Installing…") : updating ? "Updating…" : "Signing in…"}
              </span>
              <span aria-hidden className="invisible col-start-1 row-start-1 group-enabled:group-hover:visible">
                Cancel
              </span>
            </span>
          </Button>
        ) : state === "error" || onRetest ? (
          <Button variant={null} size={null} className={CARD_BUTTON} disabled={!online || retrying} onClick={onRetest ?? onRetry}>
            {retrying && <Spinner className="size-icon-md animate-spin" />}
            Retry
          </Button>
        ) : (
          action &&
          !connected && (
            <Button variant={null} size={null} className={CARD_BUTTON} disabled={!online || testing} onClick={() => onAction(action)}>
              {problem ? "Retry" : glass ? "Connect" : action === "install" ? "Install" : agent?.sign_in}
            </Button>
          )
        )}
      </div>
      {/* A device code to enter on its page; or, when the browser couldn't hand the sign-in back, the code its page shows goes in here. */}
      {state === "running" && agent && <SetupCode agent={agent} label={label} run={setup} />}
    </li>
  );
}
