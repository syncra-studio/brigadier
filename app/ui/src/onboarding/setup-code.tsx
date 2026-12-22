import { type FormEvent, useEffect, useState } from "react";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { ArrowUpRight, Warning } from "../icons";
import { type Agent, errorText, run } from "./api";
import type { Run } from "../../../shared/accounts";

const autoOpened = new Set<string>();

/** An agent whose test prompt failed [D617]: its CLI's own words, and its sign-in as typed in a terminal. */
export type TestFailure = { label: string; reason: string; login: string | null };

/** Under the cards: what to do about each agent that didn't answer its test prompt. */
export function TestFailed({ failures }: { failures: TestFailure[] }) {
  if (!failures.length) return null;
  return (
    <div role="alert" className="flex flex-col gap-4 rounded-settings border border-border bg-card p-4 text-sm">
      {failures.map((failure) => (
        <div key={failure.label} className="flex min-w-0 gap-2.5">
          <Warning className="mt-0.5 size-icon-md shrink-0 text-destructive" />
          <div className="flex min-w-0 flex-col gap-2">
            <p className="font-medium">{failure.label} didn't answer its test prompt</p>
            <p className="text-xs break-words text-muted-foreground">{failure.reason}</p>
            {failure.login && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                Sign in again on its card, or run this in a terminal:
                <span className="flex h-control-sm items-center gap-1 rounded-control border border-fill-hover bg-fill-subtle ps-2.5 pe-0.5">
                  <span className="font-mono text-foreground">{failure.login}</span>
                  <CopyButton text={failure.login} tooltip="Copy command" size="icon-xs" className="text-muted-foreground" />
                </span>
              </div>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * While a sign-in runs: the device code to enter on its page, or, for when the browser can't hand the sign-in back, a
 * field for the code its page shows. `account`: an added account's sign-in. Nothing otherwise.
 */
export function SetupCode({ agent, label, run, account }: { agent: Agent; label?: string; run: Run | null | undefined; account?: string }) {
  if (!run?.running || !run.code_page) return null;
  return run.device_code ? (
    <DeviceCode page={run.code_page} code={run.device_code} />
  ) : (
    <ConnectCode agent={agent} label={label ?? agent.label} runId={run.id} page={run.code_page} account={account} />
  );
}

/** A device code sign-in: its one-time code in a mono chip with Copy, and the page to enter it on, as the old app's GitHub sign-in. */
export function DeviceCode({ page, code }: { page: string; code: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="flex h-control-md items-center gap-1.5 rounded-control border border-fill-hover bg-fill-subtle ps-3 pe-1">
        <span className="font-mono text-base font-medium tracking-widest">{code}</span>
        <CopyButton text={code} tooltip="Copy code" size="icon-xs" className="text-muted-foreground" />
      </span>
      <Button variant="ghost" size="sm" nativeButton={false} render={<a href={page} target="_blank" rel="noreferrer" />}>
        Open the sign-in page
        <ArrowUpRight className="size-icon-sm text-muted-foreground" />
      </Button>
    </div>
  );
}

/** For when the browser can't hand the sign-in back: a link to the page that shows a code, and a field to paste it into. */
function ConnectCode({ agent, label, runId, page, account }: { agent: Agent; label: string; runId: string; page: string; account?: string }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Isolated Antigravity sign-in runs in headless code-paste mode so it never touches the OS keychain; open the URL for the user automatically once.
  const autoOpen = agent.name === "antigravity" && Boolean(account);

  useEffect(() => {
    if (!autoOpen || !page) return;
    const key = `${runId}:${page}`;
    if (autoOpened.has(key)) return;
    autoOpened.add(key);
    window.brigadier?.openLink(page);
  }, [autoOpen, runId, page]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await run(["setup", agent.name, "code", code, ...(account ? ["--account", account] : [])]);
      setCode("");
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form data-own-enter onSubmit={(event) => void submit(event)} className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">
        {autoOpen ? (
          <>
            Sign-in opened in your browser — paste the code it shows below, or{" "}
            <a href={page} target="_blank" rel="noreferrer" className="text-link hover:underline">
              open the page again
            </a>
            .
          </>
        ) : (
          <>
            Browser didn't finish?{" "}
            <a href={page} target="_blank" rel="noreferrer" className="text-link hover:underline">
              Open the code page
            </a>
            , then paste the code it shows.
          </>
        )}
      </p>
      <div className="flex min-w-0 items-center gap-2">
        <Input
          aria-label={`Code for ${label}`}
          placeholder="Paste the code from the page"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          value={code}
          disabled={busy}
          aria-invalid={error !== null || undefined}
          onChange={(event) => setCode(event.target.value)}
        />
        <Button type="submit" size="sm" variant="outline" disabled={busy || !code.trim()}>
          Send
        </Button>
      </div>
      <ErrorLine error={error} />
    </form>
  );
}
