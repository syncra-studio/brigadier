import { useEffect, useRef, useState } from "react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../components/dialog";
import { useOnline } from "../daemon";
import { AgentCard, runFailure, stateOf, useAgentSetup } from "../onboarding/agents";
import { checkAll, checkOne, useAgents } from "../onboarding/api";

/**
 * "Set up {Agent}" from the model picker [D219]: onboarding's card for that one agent, in a kit dialog, running its
 * CLI's own install or sign-in right away. It closes once the agent has a model to pick, and the picker then lists them.
 */
export function SetUpAgentDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const online = useOnline();
  const { list, checking, error } = useAgents();
  const { starting, closing, failed, begin, close } = useAgentSetup(list, online);
  // The last one asked for, so the card stays as it was while the dialog closes.
  const last = useRef(name);
  if (name) last.current = name;
  const who = last.current;
  const agent = list?.find((each) => each.name === who);
  const [checked, setChecked] = useState<string | null>(null);
  const [chained, setChained] = useState<string | null>(null);
  const autoStarted = useRef<string | null>(null);
  // Asked afresh as it opens: it may have been set up some other way meanwhile.
  useEffect(() => {
    if (!name) {
      autoStarted.current = null;
      setChained(null);
      setChecked(null);
      return;
    }
    if (!online) return;
    let cancelled = false;
    setChecked(null);
    void (list ? checkOne(name) : checkAll()).then(() => {
      if (!cancelled) setChecked(name);
    });
    return () => {
      cancelled = true;
    };
  }, [name, online]);
  const st = stateOf(agent);
  // This card shows no terminal, so a sign-in that asks in one would wait unseen: Settings has it.
  const signsIn = agent?.sign_in && !agent.sign_in_prompts;
  // Picking "Set up <Agent>" already asked to set it up: once the fresh check answers, start install or sign-in and chain install into sign-in.
  useEffect(() => {
    if (!name || !online || !agent || checked !== name || error || starting[name]) return;
    if (autoStarted.current !== name) {
      if (failed[name]) return;
      if (st === "install" && agent.install) {
        autoStarted.current = name;
        setChained(name);
        void begin(agent, "install");
      } else if (st === "signIn" && signsIn) {
        autoStarted.current = name;
        void begin(agent, "sign-in");
      } else if (st === "running" || st === "ready") {
        autoStarted.current = name;
      }
      return;
    }
    if (chained !== name) return;
    if (failed[name] || runFailure(agent.setup, agent.label)) {
      setChained(null);
      return;
    }
    if (agent.setup || st === "checking" || st === "install") return;
    setChained(null);
    if (st === "signIn" && signsIn) void begin(agent, "sign-in");
  }, [name, online, agent, checked, error, st, starting, failed, chained]);
  const ready = name !== null && st === "ready";
  useEffect(() => {
    if (ready) onClose();
  }, [ready]);
  const shown = agent && name && online && checked !== name && !error && st !== "running" ? { ...agent, path: undefined } : agent;
  const handingOff = Boolean(name && agent && chained === name && !failed[name] && !runFailure(agent.setup, agent.label));
  return (
    <Dialog open={name !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set up {agent?.label ?? who}</DialogTitle>
        </DialogHeader>
        <ul className="flex min-w-0 flex-col">
          <AgentCard
            agent={shown}
            online={Boolean(online)}
            starting={Boolean(who && starting[who])}
            closing={who ? closing[who] : undefined}
            settingUp={handingOff}
            retrying={Boolean(who && checking.has(who))}
            failed={who ? failed[who] : undefined}
            onAction={(action, byCode) => {
              if (!agent) return;
              if (action === "sign-in" && !signsIn) return void checkOne(agent.name);
              if (action === "install") setChained(agent.name);
              void begin(agent, action, byCode);
            }}
            onCancel={() => {
              setChained(null);
              if (name) void close(name, false, "cancelled");
            }}
            onRetry={() => name && void checkOne(name)}
          />
        </ul>
      </DialogContent>
    </Dialog>
  );
}
