import { type FormEvent, useEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { CopyButton } from "../components/copy-button";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { ArrowUpRight } from "../icons";
import { type Agent, checkOne, errorText, run, store } from "./api";
import { type Run, runFailure } from "../../../shared/accounts";

const autoOpened = new Set<string>();
/** A link that reads on any agent's card: in the text's own ink. */
export const LINK = "font-medium underline hover:no-underline";

export type SetupAction = "install" | "sign-in" | "update";
/** Each agent whose run was asked for and hasn't answered yet, with which: one window-wide, so a view drawn again (the sidebar collapsed) or another of the same agent still knows. */
export const startingRuns = store<Readonly<Record<string, SetupAction>>>({});
/** Only a sign-in started here can ask us to open its page, once. */
const opensPage = new Map<string, "browser" | "code">();

/** Starts an agent's install, sign-in or update. A sign-in goes by this computer's browser, or `byCode`: a one-time code entered on its page. */
export async function startSetup(name: string, action: SetupAction, byCode = false): Promise<void> {
  startingRuns.set({ ...startingRuns.get(), [name]: action });
  opensPage.delete(name);
  try {
    // Wide, so a link it prints stays on one line; fewer rows than its pane, as a picker drawn taller and then
    // shrunk to the pane shows its top lines twice, while one grown redraws clean.
    const started = await run(["setup", name, action, ...(action === "sign-in" && !byCode ? ["--browser"] : []), "--cols", "500", "--rows", "10"]);
    if (started.open_page || byCode) opensPage.set(name, byCode ? "code" : "browser");
    await checkOne(name, true);
  } finally {
    const { [name]: _, ...rest } = startingRuns.get();
    startingRuns.set(rest);
  }
}

/**
 * While a sign-in runs: the device code to enter on its page, the page its browser sign-in opened, or, for when the
 * browser can't hand the sign-in back, a field for the code its page shows. Once a sign-in failed, a code instead,
 * where the agent has one. `account`: an added account's sign-in. `card`: on an agent's card, whose own line says
 * what to do; so only the code, or the field once `pasting`. Nothing otherwise.
 */
export function SetupCode({ agent, label = agent.label, run, account, card = false, pasting = false }: { agent: Agent; label?: string; run: Run | null | undefined; account?: string; card?: boolean; pasting?: boolean }) {
  const page = run?.running ? run.code_page : null;
  const code = page ? run?.device_code : null;
  useEffect(() => {
    if (page && !account && opensPage.get(agent.name) === (code ? "code" : "browser")) {
      opensPage.delete(agent.name);
      window.brigadier?.openLink(page);
    }
  }, [page, code, account, agent.name]);
  if (run?.action === "sign-in" && runFailure(run, label) && agent.code_minutes && !account) return <BrowserSignIn name={agent.name} />;
  if (!run || !page) return null;
  if (code && card)
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <DeviceCode code={code} />
        <p className="text-xs opacity-70">
          New account? Make it, then{" "}
          <a href={page} target="_blank" rel="noreferrer" className={LINK}>
            open the page again
          </a>
          .
        </p>
      </div>
    );
  if (card) return pasting ? <ConnectCode agent={agent} label={label} runId={run.id} page={page} card /> : null;
  if (code)
    return (
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-xs text-muted-foreground">
          Enter this code on the sign-in page in your browser.{agent.code_minutes ? ` It works for ${agent.code_minutes} minutes.` : ""} If you create a new account, come back here afterwards, open the page again and enter the code.
        </p>
        <DeviceCode page={page} code={code} />
      </div>
    );
  if (agent.code_minutes && !account) return <BrowserSignIn name={agent.name} page={page} />;
  return <ConnectCode agent={agent} label={label} runId={run.id} page={page} account={account} />;
}

/** While its browser sign-in goes, its page again; then, or once it failed, a code instead for when this computer's browser can't finish it. */
function BrowserSignIn({ name, page }: { name: string; page?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const useCode = () => {
    setBusy(true);
    setError(null);
    void startSetup(name, "sign-in", true)
      .catch((cause) => setError(errorText(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p className="text-xs text-muted-foreground">
        {page && (
          <>
            Didn't open?{" "}
            <a href={page} target="_blank" rel="noreferrer" className={LINK}>
              Open the page again
            </a>
            .{" "}
          </>
        )}
        Still stuck?{" "}
        <button type="button" disabled={busy} onClick={useCode} className={cx(LINK, "cursor-pointer disabled:cursor-default disabled:opacity-disabled")}>
          Use a code instead
        </button>
      </p>
      <ErrorLine error={error} />
    </div>
  );
}

/** A device code sign-in: its one-time code in a mono chip with Copy, and the page to enter it on where given, as the old app's GitHub sign-in. */
export function DeviceCode({ page, code }: { page?: string; code: string }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <span className="flex h-control-md items-center gap-1.5 rounded-control border border-fill-hover bg-fill-subtle ps-3 pe-1">
        <span className="font-mono text-base font-medium tracking-widest">{code}</span>
        <CopyButton text={code} tooltip="Copy code" size="icon-xs" className="text-muted-foreground" />
      </span>
      {page && (
        <Button variant="ghost" size="sm" nativeButton={false} render={<a href={page} target="_blank" rel="noreferrer" />}>
          Open the sign-in page
          <ArrowUpRight className="size-icon-sm text-muted-foreground" />
        </Button>
      )}
    </div>
  );
}

/** For when the browser can't hand the sign-in back: a link to the page that shows a code, and a field to paste it into. */
function ConnectCode({ agent, label, runId, page, account, card = false }: { agent: Agent; label: string; runId: string; page: string; account?: string; card?: boolean }) {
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
      {!card && (
        <p className="text-xs text-muted-foreground">
          {autoOpen ? (
            <>
              Sign-in opened in your browser — paste the code it shows below, or{" "}
              <a href={page} target="_blank" rel="noreferrer" className={LINK}>
                open the page again
              </a>
              .
            </>
          ) : (
            <>
              Browser didn't open or finish?{" "}
              <a href={page} target="_blank" rel="noreferrer" className={LINK}>
                Open the code page
              </a>
              , then paste the code it shows.
            </>
          )}
        </p>
      )}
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
