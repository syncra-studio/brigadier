import { useEffect, useRef } from "react";

import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../components/dialog";
import { useOnline } from "../daemon";
import { AgentCard, stateOf, useAgentSetup } from "../onboarding/agents";
import { checkAll, checkOne, useAgents } from "../onboarding/api";

/**
 * "Set up {Agent}" from the model picker [D219]: onboarding's card for that one agent, in a kit dialog, running its
 * CLI's own install or sign-in right away. It closes once the agent has a model to pick, and the picker then lists them.
 */
export function SetUpAgentDialog({ name, onClose }: { name: string | null; onClose: () => void }) {
  const online = useOnline();
  const { list, checking } = useAgents();
  const { starting, failed, begin, close } = useAgentSetup(list, online);
  const agent = list?.find((each) => each.name === name);
  const autoStarted = useRef<string | null>(null);
  const chained = useRef(false);
  // Asked afresh as it opens: it may have been set up some other way meanwhile.
  useEffect(() => {
    if (!name) {
      autoStarted.current = null;
      chained.current = false;
      return;
    }
    if (online) void (list ? checkOne(name) : checkAll());
  }, [name, online]);
  const st = stateOf(agent);
  // Picking "Set up <Agent>" already asked to set it up: start install or sign-in at once, and chain install into sign-in.
  useEffect(() => {
    if (!name || !online || !agent || starting[name] || failed[name]) return;
    if (autoStarted.current !== name) {
      if (st === "install") {
        autoStarted.current = name;
        chained.current = true;
        void begin(agent, "install");
      } else if (st === "signIn") {
        autoStarted.current = name;
        void begin(agent, "sign-in");
      } else if (st === "running" || st === "ready") {
        autoStarted.current = name;
      }
      return;
    }
    if (chained.current && st === "signIn") {
      chained.current = false;
      void begin(agent, "sign-in");
    }
  }, [name, online, agent, st, starting, failed]);
  const ready = name !== null && st === "ready";
  useEffect(() => {
    if (ready) onClose();
  }, [ready]);
  return (
    <Dialog open={name !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set up {agent?.label ?? name}</DialogTitle>
        </DialogHeader>
        <ul className="flex min-w-0 flex-col">
          <AgentCard
            agent={agent}
            online={Boolean(online)}
            starting={Boolean(name && starting[name])}
            retrying={Boolean(name && checking.has(name))}
            failed={name ? failed[name] : undefined}
            onAction={(action) => agent && void begin(agent, action)}
            onCancel={() => {
              chained.current = false;
              if (name) void close(name);
            }}
            onRetry={() => name && void checkOne(name)}
          />
        </ul>
      </DialogContent>
    </Dialog>
  );
}
