import { useEffect, useState } from "react";

import { listNames } from "../../../shared/accounts";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { useOnline } from "../daemon";
import { ArrowUpRight, Check, Plus, Spinner, Warning } from "../icons";
import { BrandMark } from "../settings/plugins-marks";
import { DeviceCode, type Run, runFailure } from "./agents";
import { errorText, run } from "./api";
import { PILL, StepFooter, StepHeader } from "./parts";

/** Connect button on a forge row: translucent capsule pill. */
const FORGE_BUTTON = cx(PILL, "gap-1.5 border border-border bg-fill-subtle px-3.5 text-foreground enabled:hover:bg-fill");

/** How often the forges are read again while a sign-in runs. */
const RECHECK_MS = 2000;

/**
 * GitHub, GitLab, or Bitbucket as Rust reads them [D616]: whether their CLI or token auth is available, every signed-in
 * account (active first) [D624, D625], docs, and any active sign-in run.
 */
type Forge = {
  name: "github" | "gitlab" | "bitbucket";
  label: string;
  cli: boolean;
  cli_name?: string;
  auth?: "cli" | "token";
  bkt?: boolean;
  multi_account?: boolean;
  logins: string[];
  token_logins?: string[];
  docs: string;
  setup: Run | null;
};

/** A login's picture as Rust keeps it (`/avatar/<login>`, GitHub only), over its initial while it loads or when there is none. */
function LoginMark({ login, pictured }: { login: string; pictured: boolean }) {
  const [missing, setMissing] = useState(false);
  return (
    <span aria-hidden className="relative flex size-4.5 shrink-0 items-center justify-center overflow-hidden rounded-capsule bg-tile-sky text-2xs font-semibold text-background">
      {login.charAt(0).toUpperCase()}
      {pictured && !missing && (
        <img alt="" src={`/avatar/${encodeURIComponent(login)}`} onError={() => setMissing(true)} className="absolute inset-0 size-full rounded-capsule object-cover" />
      )}
    </span>
  );
}

/** One forge's card: its mark, its name, how it stands and Connect. */
function ForgeCard({ forge, starting, cancelling, signingOut, failed, online, onConnect, onTokenSignIn, onBktSignIn, onSignOut, onCancel }: {
  forge: Forge;
  starting: boolean;
  cancelling: boolean;
  signingOut: string | null;
  failed: string | undefined;
  online: boolean;
  onConnect: () => void;
  onTokenSignIn: (email: string, token: string) => Promise<boolean>;
  onBktSignIn: () => void;
  onSignOut: (login: string) => void;
  onCancel: () => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const isToken = forge.auth === "token" || forge.name === "bitbucket";
  const cliName = forge.cli_name ?? (forge.name === "github" ? "gh" : forge.name === "gitlab" ? "glab" : "bkt");
  const canConnect = isToken || forge.cli;
  const canAddMore = canConnect && forge.multi_account !== false;
  const waiting = starting || Boolean(forge.setup?.running);
  const problem = failed ?? runFailure(forge.setup, forge.label);
  const statusLine = waiting
    ? isToken && !forge.setup?.running
      ? "Connecting…"
      : "Complete sign-in in your browser"
    : isToken
      ? forge.bkt
        ? "Not connected · API token or bkt CLI"
        : "Not connected"
      : forge.cli
        ? "Not connected"
        : `Needs its CLI (${cliName})`;

  const closeForm = () => {
    setEmail("");
    setToken("");
    setFormOpen(false);
  };

  return (
    <li className={cx("flex min-w-0 flex-col gap-2.5 rounded-menu border border-border bg-fill-subtle p-3.5", !online && "opacity-disabled")}>
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-icon-button bg-fill text-chat-title">
          <BrandMark brand={forge.name} className="size-4.25" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.75">
          <p className="flex min-w-0 items-center gap-1.25 text-sm font-medium text-chat-title">
            <span className="truncate">{forge.label}</span>
            <a href={forge.docs} target="_blank" rel="noreferrer" aria-label={`Open ${forge.label} docs`} className="shrink-0 text-row-object hover:text-chat-title">
              <ArrowUpRight className="size-3" />
            </a>
          </p>
          {forge.logins.length > 0 && (
            <p className="truncate text-xs text-success">
              Connected{!waiting ? " · you can continue" : ""}
            </p>
          )}
          {problem && !waiting ? (
            <p role="alert" title={problem} className="flex min-w-0 items-center gap-1.5 text-xs text-destructive">
              <Warning className="size-icon-sm shrink-0" />
              <span className="truncate">{problem}</span>
            </p>
          ) : (
            (waiting || !forge.logins.length) && <p className="truncate text-xs text-muted-foreground">{statusLine}</p>
          )}
        </div>
        {waiting && (!isToken || forge.setup?.running) ? (
          <Button variant={null} size={null} aria-label={`Cancel connecting ${forge.label}`} disabled={starting || cancelling} onClick={onCancel} className={cx(FORGE_BUTTON, "group")}>
            <span className="grid">
              <span className="col-start-1 row-start-1 inline-flex items-center justify-center gap-1.75 group-enabled:group-hover:invisible">
                <Spinner className="size-3.25 animate-spin" />
                {cancelling ? "Cancelling…" : "Connecting…"}
              </span>
              <span aria-hidden className="invisible col-start-1 row-start-1 group-enabled:group-hover:visible">
                Cancel
              </span>
            </span>
          </Button>
        ) : (
          canConnect &&
          forge.logins.length === 0 &&
          !formOpen && (
            <Button variant={null} size={null} className={FORGE_BUTTON} disabled={!online} onClick={() => (isToken ? setFormOpen(true) : onConnect())}>
              Connect {forge.label}
            </Button>
          )
        )}
      </div>
      {/* Its accounts in one row, each with its picture and a connected tick; multi-account forges end the row with Add another account. */}
      {forge.logins.length > 0 && (
        <div className="flex min-w-0 items-center gap-3 ps-11">
          <ul className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5">
            {forge.logins.map((login) => (
              <li key={login} className="flex min-h-8 min-w-0 items-center gap-2">
                <LoginMark login={login} pictured={forge.name === "github"} />
                <span className="truncate text-label text-chat-title">{login.includes("@") ? login : `@${login}`}</span>
                <Check aria-hidden className="size-3.25 shrink-0 text-success" />
                <span className="sr-only">connected</span>
                {isToken && (forge.token_logins ? forge.token_logins.includes(login) : true) && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="text-muted-foreground"
                    disabled={!online || waiting || signingOut === login}
                    onClick={() => onSignOut(login)}
                  >
                    {signingOut === login ? "Signing out…" : "Sign out"}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {canAddMore && !waiting && !formOpen && (
            // Multi-account forges allow another sign-in to add an account [D625]. Quiet, so Continue stays the step's one way on.
            <Button
              variant={null}
              size={null}
              className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2 text-label font-medium text-muted-foreground transition-colors hover:bg-fill-subtle hover:text-chat-title"
              disabled={!online}
              onClick={() => (isToken ? setFormOpen(true) : onConnect())}
            >
              <Plus className="size-3.5" />
              Add another account
            </Button>
          )}
        </div>
      )}
      {isToken && formOpen && !forge.setup?.running && (
        <form
          data-own-enter
          className="flex flex-col gap-2 ps-11"
          onSubmit={(event) => {
            event.preventDefault();
            if (!online || starting || !email.trim() || !token.trim()) return;
            void onTokenSignIn(email.trim(), token.trim()).then((ok) => ok && closeForm());
          }}
        >
          <Input
            type="email"
            aria-label="Atlassian email"
            placeholder="Atlassian email"
            autoComplete="email"
            autoFocus
            value={email}
            disabled={starting}
            onChange={(event) => setEmail(event.target.value)}
          />
          <Input
            type="password"
            aria-label="Bitbucket API token"
            placeholder="API token"
            autoComplete="off"
            value={token}
            disabled={starting}
            onChange={(event) => setToken(event.target.value)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={!online || starting || !email.trim() || !token.trim()}>
              {starting ? "Connecting…" : "Connect"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={starting} onClick={closeForm}>
              Cancel
            </Button>
            {forge.bkt && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ms-auto"
                disabled={!online || starting}
                onClick={() => {
                  closeForm();
                  onBktSignIn();
                }}
              >
                Use bkt CLI
              </Button>
            )}
          </div>
        </form>
      )}
      {forge.setup?.running && forge.setup.device_code && forge.setup.code_page && <DeviceCode page={forge.setup.code_page} code={forge.setup.device_code} />}
    </li>
  );
}

/** The step's line: what connecting gives, and that it can wait. */
const GIT_LINE = "Push changes and open pull or merge requests on GitHub, GitLab, or Bitbucket from your chats. Skip it if you don't use them.";

/**
 * Connect GitHub, GitLab, or Bitbucket (optional) [D616]: CLI sign-in or Bitbucket API token, run by Rust;
 * Skip for now goes on without.
 */
export function GitStep({ onBack, onContinue }: { onBack: () => void; onContinue: () => void }) {
  const online = useOnline();
  const [forges, setForges] = useState<Forge[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState<{ name: string; cancel?: boolean } | null>(null);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [failed, setFailed] = useState<Record<string, string>>({});
  // A sign-in that ended well goes, as an agent's does; one that failed stays to say why.
  const read = () =>
    run(["forges"]).then(
      (reply) => {
        const list = reply.forges as Forge[];
        setForges(list);
        for (const forge of list) if (forge.setup && !forge.setup.running && forge.setup.code === 0) void run(["forges", forge.name, "close"]).catch(() => {});
      },
      (cause) => setError(errorText(cause)),
    );

  useEffect(() => {
    if (online) void read();
  }, [online]);
  const signingIn = forges?.some((forge) => forge.setup?.running);
  useEffect(() => {
    if (!signingIn || !online) return;
    const timer = window.setInterval(() => void read(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [signingIn, online]);

  const act = async (forge: Forge, what: "sign-in" | "bkt-sign-in" | "close") => {
    setFailed(({ [forge.name]: _, ...rest }) => rest);
    setStarting({ name: forge.name, cancel: what === "close" });
    await run(["forges", forge.name, what]).catch((cause) => setFailed((all) => ({ ...all, [forge.name]: errorText(cause) })));
    setStarting(null);
    await read();
  };

  const tokenSignIn = async (forge: Forge, email: string, token: string): Promise<boolean> => {
    setFailed(({ [forge.name]: _, ...rest }) => rest);
    setStarting({ name: forge.name });
    let ok = true;
    await run(["forges", forge.name, "sign-in", "--email", email, "--token", token]).catch((cause) => {
      ok = false;
      setFailed((all) => ({ ...all, [forge.name]: errorText(cause) }));
    });
    setStarting(null);
    await read();
    return ok;
  };

  const signOut = async (forge: Forge, login: string) => {
    setFailed(({ [forge.name]: _, ...rest }) => rest);
    setSigningOut(`${forge.name}:${login}`);
    await run(["forges", forge.name, "sign-out", "--account", login]).catch((cause) => setFailed((all) => ({ ...all, [forge.name]: errorText(cause) })));
    setSigningOut(null);
    await read();
  };

  const connected = forges?.filter((forge) => forge.logins.length > 0) ?? [];
  return (
    <div className="onboarding-step flex min-h-0 flex-1 flex-col">
      <StepHeader title="Connect GitHub, GitLab, or Bitbucket" description={GIT_LINE} />
      <div className="mt-12 min-h-0 flex-1 overflow-y-auto px-6 pb-6">
        <div className="mx-auto flex w-full max-w-onboarding flex-col gap-3">
          {!online && <p className="text-sm text-muted-foreground">Brigadier isn't answering · reconnecting…</p>}
          {error && <p className="text-sm text-destructive">{error}</p>}
          <ul className="flex flex-col gap-2.5">
            {forges?.map((forge) => (
              <ForgeCard
                key={forge.name}
                forge={forge}
                online={Boolean(online)}
                starting={starting?.name === forge.name && !starting.cancel}
                cancelling={starting?.name === forge.name && Boolean(starting.cancel)}
                signingOut={signingOut?.startsWith(`${forge.name}:`) ? signingOut.slice(forge.name.length + 1) : null}
                failed={failed[forge.name]}
                onConnect={() => void act(forge, "sign-in")}
                onTokenSignIn={(email, token) => tokenSignIn(forge, email, token)}
                onBktSignIn={() => void act(forge, "bkt-sign-in")}
                onSignOut={(login) => void signOut(forge, login)}
                onCancel={() => void act(forge, "close")}
              />
            ))}
          </ul>
        </div>
      </div>
      <StepFooter
        onBack={onBack}
        count={connected.length > 0 ? `${listNames(connected.map((forge) => forge.label))} connected` : undefined}
        primary={{
          label: connected.length > 0 ? "Continue" : "Skip for now",
          onClick: () => {
            // Going on without it stops a sign-in still waiting.
            for (const forge of forges ?? []) if (forge.setup?.running) void run(["forges", forge.name, "close"]).catch(() => {});
            onContinue();
          },
        }}
      />
    </div>
  );
}
