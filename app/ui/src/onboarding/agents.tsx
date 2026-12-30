import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { useDaemon } from "../daemon";
import { AgentCard, type Answer } from "./agent-card";
import { type Agent, checkAll, checkOne, errorText, run, store, useAgents } from "./api";
import { HERE, RAISED_BUTTON, StepFooter, StepHeader } from "./parts";
import { DeviceCode, SetupCode, type SetupAction, startingRuns, startSetup } from "./setup-code";
import { type Run, type State, runFailure, stateOf } from "../../../shared/accounts";

export { AgentCard, DeviceCode, SetupCode, type Run, runFailure, stateOf };

/** How often an agent is checked again while its install or sign-in runs. */
const RECHECK_MS = 2000;

/** Connected first, then found on this computer, then the rest. */
const RANK: Record<State, number> = { ready: 0, noModel: 1, signIn: 1, running: 2, install: 2, error: 3, checking: 4 };

/** Each agent whose updater ended well and whose new version is still being checked, window-wide as above. */
const verifyingRuns = store<Readonly<Record<string, boolean>>>({});
// Window-wide poll & close dedup so dual-mounted `UpdatesRow` + Settings/Onboarding never fire duplicate 2s polls or closes.
const pollRefs = new Map<string, { refs: number; timer: number }>();
/** Each agent whose run is being closed, and whether the user cancelled it or it was over. */
export type Closing = "cancelled" | "over";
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
    setFailed(({ [name]: _, ...rest }) => rest);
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

  const begin = async (agent: Agent, action: SetupAction, byCode = false) => {
    setFailed(({ [agent.name]: _, ...rest }) => rest);
    try {
      await startSetup(agent.name, action, byCode);
      return true;
    } catch (cause) {
      setFailed((all) => ({ ...all, [agent.name]: errorText(cause) }));
      return false;
    }
  };

  return { starting, verifying, closing, failed, begin, close };
}

/**
 * Connecting the agents, as the old app drew it [D43, D45]: a card each, two to a row, connected
 * ones first. Each card says how its agent stands and offers the one thing it needs next: Install
 * (the vendor's own installer) or Sign in (its own, in the browser), the card
 * waiting meanwhile; both run unseen on a host. Every word on a card comes from its adapter;
 * nothing here names a provider. Connected is only said once its test prompt was answered; Continue needs
 * one such agent, and Skip for now needs none.
 */
/**
 * Each agent's test prompt and its answer, by how it stood when asked: kept for the rest of onboarding, so Back
 * doesn't ask it again; a new install, sign-in or account asks again [D626].
 */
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
  const [answers, setAnswers] = useState<Record<string, { standing: string; answer: Answer }>>({});
  const [thenSignIn, setThenSignIn] = useState<ReadonlySet<string>>(new Set());
  // Installers that ended well, and those whose agent still wasn't found after.
  const installed = useRef(new Set<string>());
  const [missed, setMissed] = useState<ReadonlySet<string>>(new Set());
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
  // A newcomer sees those that work without paying first.
  const byCost = (a: Agent, b: Agent) => (plain ? Number(!a.works_free) - Number(!b.works_free) : 0);
  const agents = (list ?? []).filter((agent) => agent.enabled).toSorted(byCost);
  const allChecked = list !== undefined && !checking.has("*") && agents.every((agent) => stateOf(agent) !== "checking");
  useEffect(() => {
    if (allChecked && order === null) {
      setOrder(agents.toSorted((a, b) => byCost(a, b) || RANK[stateOf(a)] - RANK[stateOf(b)]).map((agent) => agent.name));
    }
  }, [allChecked, order, agents]);
  const rankOf = (name: string) => {
    const idx = order?.indexOf(name) ?? -1;
    return idx === -1 ? 999 : idx;
  };
  const sorted = order ? agents.toSorted((a, b) => rankOf(a.name) - rankOf(b.name)) : agents;
  const displayName = (agent: Agent) => (plain ? agent.plain_label : null) ?? agent.label;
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
  const failure = (name: string) => failed[name] ?? (missed.has(name) ? "The installer finished, but the program wasn't found." : undefined);
  // Its test prompt's answer, for how it stands now.
  const answerOf = (agent: Agent) => (answers[agent.name]?.standing === standing(agent) ? answers[agent.name]!.answer : undefined);
  const usable = agents.filter((agent) => stateOf(agent) === "ready" && !agent.refused && !failure(agent.name) && !running.includes(agent));
  const passed = usable.filter((agent) => answerOf(agent)?.passed);
  // Its sign-in ended well, or it's being closed or checked again: how it stands is only known after.
  const settling = (agent: Agent) => agent.setup?.code === 0 || Boolean(closing[agent.name]) || checking.has(agent.name);
  const testing = (agent: Agent) => {
    if (failure(agent.name) || running.includes(agent)) return false;
    if (usable.includes(agent)) return !answerOf(agent);
    const state = stateOf(agent);
    if (state === "signIn") return agent.setup?.code === 0 || closing[agent.name] === "over";
    return (state === "error" || state === "noModel") && settling(agent);
  };

  useEffect(() => {
    if (finishing) return;
    for (const agent of agents) {
      // Until a Retry's run has answered, the list still holds the failure it follows.
      if (!thenSignIn.has(agent.name) || starting[agent.name]) continue;
      const state = stateOf(agent);
      if (agent.setup?.action === "install" && agent.setup.code === 0) installed.current.add(agent.name);
      if (failed[agent.name] || runFailure(agent.setup, displayName(agent))) {
        setThenSignIn((names) => new Set([...names].filter((name) => name !== agent.name)));
        continue;
      }
      if (agent.setup || state === "checking") continue;
      if (state === "install") {
        if (!installed.current.has(agent.name) || closing[agent.name] || checking.size) continue;
        setMissed((names) => new Set(names).add(agent.name));
      }
      setThenSignIn((names) => new Set([...names].filter((name) => name !== agent.name)));
      if (state === "signIn" && !agent.sign_in_prompts) void begin(agent, "sign-in");
    }
  }, [list, thenSignIn, starting, closing, checking, failed, finishing]);

  const forget = ({ name }: Agent) => {
    installed.current.delete(name);
    setMissed((names) => new Set([...names].filter((each) => each !== name)));
    setAnswers(({ [name]: _, ...rest }) => rest);
    // Its answer goes, but a test still out is waited on by the next: both use its one test folder.
    const was = asked.get(name);
    if (was) asked.set(name, { ...was, standing: "" });
  };

  // From the start: its run closed, its account and models checked again, then its test prompt asked anew.
  const retry = (agent: Agent) => {
    void (failed[agent.name] || agent.setup ? close(agent.name) : checkOne(agent.name));
    forget(agent);
  };

  const act = (agent: Agent, action: "install" | "sign-in", byCode?: boolean) => {
    // This step shows no terminal, so a sign-in that asks in one would wait unseen: Settings has it. Here it's checked again.
    if (action === "sign-in" && agent.sign_in_prompts) return retry(agent);
    forget(agent);
    if (action === "install") setThenSignIn((names) => new Set(names).add(agent.name));
    void begin(agent, action, byCode);
  };

  const cancel = (name: string) => {
    setThenSignIn((names) => new Set([...names].filter((each) => each !== name)));
    void close(name, false, "cancelled");
  };

  // Its test prompt, once for how it stands now, this step drawn again too.
  const ask = ({ name }: Agent, now: string) => {
    const was = asked.get(name);
    if (was?.standing !== now) {
      // After any test of it still out: both use its one test folder.
      const answer: Promise<Answer> = (was?.answer ?? Promise.resolve())
        .then(() => run(["agents", "test", name]))
        .then(
          (reply) => reply as Answer,
          (cause) => ({ passed: false, reason: errorText(cause) }),
        );
      asked.set(name, { standing: now, answer });
    }
    const { answer } = asked.get(name)!;
    void answer.then((reply) => {
      if (asked.get(name)?.answer === answer && asked.get(name)?.standing === now) setAnswers((all) => ({ ...all, [name]: { standing: now, answer: reply } }));
    });
  };

  // Each agent is asked as soon as its live check settles and it can be used.
  const toAsk = checking.has("*") ? [] : usable.filter((agent) => !answerOf(agent) && !settling(agent));
  const askKey = toAsk.map((agent) => `${agent.name}:${standing(agent)}`).join(" ");
  useEffect(() => {
    if (online) for (const agent of toAsk) ask(agent, standing(agent));
    // askKey names exactly what toAsk holds.
  }, [askKey, online]);

  const description =
    list === undefined && error
      ? "The agents couldn't be checked."
      : "Pick one you already use, or start free. You can add more later.";
  // Another that works without paying, for one this account can't use.
  const freeInstead = (agent: Agent) => {
    const other = sorted.find((each) => each !== agent && each.works_free && !failure(each.name) && answerOf(each)?.passed !== false);
    return other && displayName(other);
  };
  const connectedNote = passed.find((agent) => agent.connected_note)?.connected_note;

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
                  starting={Boolean(starting[agent.name])}
                  closing={closing[agent.name]}
                  settingUp={handingOff(agent)}
                  retrying={checking.has(agent.name)}
                  failed={failure(agent.name)}
                  testing={testing(agent)}
                  answer={answerOf(agent)}
                  instead={freeInstead(agent)}
                  onAction={(action, byCode) => act(agent, action, byCode)}
                  onCancel={() => cancel(agent.name)}
                  onRetry={() => retry(agent)}
                  glass
                />
              ))}
            </ul>
          )}
          <ErrorLine size="sm" error={finishError} />
          <p className="text-xs text-setup-hint">{connectedNote ?? (missing ? `Connect adds the small program an AI needs to work on ${HERE}.` : "You can connect more accounts anytime in Settings.")}</p>
          {passed.length === 0 && (
            <Button variant="ghost" size="sm" disabled={finishing} onClick={onContinue} className="self-center text-muted-foreground">
              Skip for now
            </Button>
          )}
        </div>
      </div>
      <StepFooter
        onBack={onBack}
        count={list && (passed.length === 0 && agents.some(testing) ? "Testing connection…" : `${passed.length} of ${agents.length} connected`)}
        primary={{ label: "Continue", onClick: onContinue, busy: finishing, disabled: passed.length === 0 || finishing }}
      />
    </div>
  );
}
