import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { RowText, SettingsCard } from "../components/settings-card";
import { ChevronDown, Spinner } from "../icons";
import { errorText } from "../onboarding/api";
import type { Item, PluginActions } from "./plugins";

/** A device sign-in's one-time code and the page it's entered on (GitHub's). */
export type Device = { code: string; page: string };

/** A server only the agents sign in to: the agent that reaches it, else one Sign in through an agent the user can
 * switch, each agent's own step when none can run here, and the user's own app [D24, D38, D58]. Checked as it opens;
 * it takes a few seconds. */
export function Through({ item, name, actions, onOwnApp }: { item: Item; name: string; actions: PluginActions; onOwnApp?: () => void }) {
  const [found, setFound] = useState<Awaited<ReturnType<PluginActions["through"]>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [going, setGoing] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const live = useRef(true);
  // Each sign-in's own number: Cancel moves it on, so the one it stopped quietly ends.
  const run = useRef(0);
  // A Cancel still stopping its CLI: a retry waits for it, so it can't stop the retry's.
  const stopping = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    live.current = true;
    actions.through(item.key).then(
      (answer) => live.current && setFound(answer),
      (cause: unknown) => live.current && setError(errorText(cause)),
    );
    return () => void (live.current = false);
  }, [item.key]);
  const capable = found?.steps?.filter((step) => step.here) ?? [];
  const agent = capable.find((step) => step.agent === picked) ?? capable[0];
  // Its CLI's sign-in ends in the browser: the page checks again till it's reached, for 5 minutes [D72].
  const signIn = async (agent: string) => {
    const mine = ++run.current;
    const current = () => live.current && run.current === mine;
    setGoing(agent);
    setError(null);
    try {
      await stopping.current;
      const started = await actions.signInThrough(item.key, agent);
      if (started.open && current()) window.brigadier?.openLink(started.open);
      for (const end = Date.now() + 300_000; current() && Date.now() < end; ) {
        await new Promise((done) => setTimeout(done, 4000));
        if (!current()) break;
        const again = await actions.through(item.key);
        if (again.failed) throw new Error(again.failed);
        if (again.through && current()) {
          setFound(again);
          break;
        }
      }
    } catch (cause) {
      if (current()) setError(errorText(cause));
    }
    if (current()) setGoing(null);
  };
  // Stops the wait at once and its CLI with it, so Sign in starts afresh.
  const cancel = () => {
    run.current++;
    if (going) stopping.current = actions.cancelThrough(item.key, going).catch((cause: unknown) => live.current && setError(errorText(cause)));
    setGoing(null);
  };
  const line = going
    ? `Finish signing in to ${name} in your browser.`
    : found
      ? found.through
        ? `Ready · through ${found.through}`
        : "Not signed in on any of your agents."
      : error
        ? undefined
        : "Checking your agents…";
  return (
    <SettingsCard>
      <div className="flex flex-col gap-2 px-4 py-3">
        <RowText title={name} line={line} />
        {going && (
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-2 text-label text-quiet-foreground">
              <Spinner aria-hidden className="size-icon-sm animate-spin motion-reduce:animate-none" />
              Waiting for browser…
            </span>
            <Button variant="soft" size="sm" onClick={cancel}>
              Cancel
            </Button>
          </div>
        )}
        {!going && found && !found.through && agent && (
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => void signIn(agent.agent)}>
              Sign in
            </Button>
            {capable.length > 1 ? (
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
                  through {agent.label}
                  <ChevronDown aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {capable.map((step) => (
                    <DropdownMenuItem key={step.agent} onClick={() => setPicked(step.agent)}>
                      {step.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <span className="text-label text-muted-foreground">through {agent.label}</span>
            )}
          </div>
        )}
        {found && !found.through && !agent && found.steps && found.steps.length > 0 && (
          <ul className="flex flex-col gap-2 text-label text-muted-foreground">
            {found.steps.map((step) => (
              <li key={step.agent}>{step.step}</li>
            ))}
          </ul>
        )}
        {!going && found && !found.through && onOwnApp && (
          <button type="button" className="self-start text-label text-link" onClick={onOwnApp}>
            Use my own {name} app
          </button>
        )}
        <ErrorLine error={error} />
      </div>
    </SettingsCard>
  );
}
