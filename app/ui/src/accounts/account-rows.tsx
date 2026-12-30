import { useEffect, useRef, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ErrorLine } from "../components/error-line";
import { Plus, Spinner } from "../icons";
import type { useAgentSetup } from "../onboarding/agents";
import type { Agent } from "../onboarding/api";
import { AccountRow } from "./account-row";
import { type Account, type SwitchAgent, addAccount, addLogin, closeSignIn, linkAccount, loadAccounts, readAccounts, renameAccount, signIn, signInRun, startOn, useNow } from "./api";
import { ROW_LINE, ROW_TITLE, SetupLine, useFailed } from "./parts";
import { ADD_LOGIN, type AtLimit, accountName, byModel, cantRun, DEFAULT, fullUntil, isBurned, inUseOf, nowOn, resetsWords } from "../../../shared/accounts";

/** Fast poll while waiting for a sign-in link/code, then steady poll while waiting on the browser. */
const FAST_POLL_MS = 500;
const STEADY_POLL_MS = 1500;

/**
 * One agent's accounts on its page, inside a SettingsCard using only Brigadier kit components:
 * explicit source badges (Default CLI, Managed, Linked folder), the default account and, while it's full, the one new chats
 * start on meanwhile, general vs model-specific usage breakdown, OpenCode Go + Built-in/Local rows, and fast Sign in / Add / Import.
 */
export function AccountRows({
  agent,
  accounts,
  atLimit,
  online,
  setup,
  onRemove,
}: {
  agent: Agent;
  accounts: SwitchAgent | undefined;
  atLimit: AtLimit;
  online: boolean;
  setup: ReturnType<typeof useAgentSetup>;
  onRemove: (account: Account) => void;
}) {
  const now = useNow();
  const { failed, act } = useFailed();
  const [signing, setSigning] = useState<{ id: string; fresh: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  const [finishing, setFinishing] = useState<"cancel" | "settle" | null>(null);
  const [leaving, setLeaving] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const list = accounts?.accounts?.list;
  const home = accounts?.accounts?.home;
  const oneHome = accounts !== undefined && !accounts.accounts;
  const ownSigning = agent.setup?.action === "sign-in";
  const closing = useRef<string | null>(null);

  const account = signing ? list?.find((each) => each.id === signing.id) : undefined;
  const hasCode = Boolean(account?.sign_in?.code_page || account?.sign_in?.device_code);
  const watching = (signing !== null && finishing === null) || (ownSigning && Boolean(agent.setup?.running));
  useEffect(() => {
    if (!watching || !online) return;
    const interval = hasCode ? STEADY_POLL_MS : FAST_POLL_MS;
    const timer = window.setInterval(() => void readAccounts(), interval);
    return () => {
      clearInterval(timer);
      if (!closing.current) void loadAccounts(agent.name);
    };
  }, [watching, online, hasCode, agent.name]);

  const open = signing ? undefined : list?.find((each) => each.sign_in && each.id !== closing.current);
  useEffect(() => {
    if (open) setSigning({ id: open.id, fresh: !open.check.email && open.check.signed_in !== true });
  }, [open?.id]);

  const listed = useRef<string | null>(null);
  const ran = useRef<string | null>(null);
  if (account) listed.current = account.id;
  if (account?.sign_in) ran.current = account.id;
  const gone = Boolean(signing && !finishing && (account ? !account.sign_in && ran.current === signing.id : listed.current === signing.id));
  useEffect(() => {
    if (gone) setSigning(null);
  }, [gone]);

  const run = signing && (account?.sign_in ?? { id: signInRun(agent.name, signing.id), action: "sign-in", running: true, code: null, signal: null, code_page: null, reason: null });
  const endedWell = account?.sign_in && !account.sign_in.running && account.sign_in.code === 0;
  useEffect(() => {
    if (endedWell && signing && !finishing) void finish(signing, false);
  }, [endedWell]);

  const finish = (ending: { id: string; fresh: boolean }, cancel: boolean) =>
    act(ending.id, async () => {
      setFinishing(cancel ? "cancel" : "settle");
      setLeaving(ending.fresh ? ending.id : null);
      closing.current = ending.id;
      try {
        await closeSignIn(agent.name, ending.id, cancel);
      } finally {
        setSigning(null);
        setFinishing(null);
        closing.current = null;
        setLeaving(null);
      }
    });
  const signInAgain = (id: string) => act(id, () => signIn(agent.name, id));
  const add = () =>
    act("add", async () => {
      setStarting(true);
      try {
        const id = await addAccount(agent.name);
        setSigning({ id, fresh: true });
        setTimeout(() => void readAccounts(), 350);
      } finally {
        setStarting(false);
      }
    });
  const link = () =>
    act("link", async () => {
      setStarting(true);
      try {
        const folder = await window.brigadier?.pickFolder();
        if (folder) await linkAccount(agent.name, folder);
      } finally {
        setStarting(false);
      }
    });

  // Single-home multi-login agents (e.g. OpenCode) get unique synthetic keys + their plan (e.g. Go).
  const oneHomeRow = (name: string, signedIn: boolean | undefined, how?: string): Account => ({
    id: name ? `login:${name}` : "",
    name,
    check: {
      installed: Boolean(agent.path),
      signed_in: signedIn,
      how,
      plan: name.toLowerCase() === agent.name.toLowerCase() || !name ? agent.plan : null,
      usage: accounts?.usage ?? undefined,
    },
    limited_until: null,
    sign_in: null,
  });
  const rows: Account[] = accounts === undefined
    ? []
    : (
        list ?? (agent.logins?.length ? agent.logins.map((login) => oneHomeRow(login, true)) : [oneHomeRow("", agent.signed_in, agent.how ?? undefined)])
      ).filter(
        (each) =>
          (each.id !== "" || each.check.signed_in === true) &&
          !(((signing?.fresh && each.id === signing.id) || each.id === leaving) && each.check.signed_in !== true),
      );

  // For single-home agents (OpenCode), surface built-in free & local model pools alongside saved logins.
  const localModels = oneHome ? (agent.models ?? []).filter((m) => m.local) : [];
  const freeModels = oneHome ? (agent.models ?? []).filter((m) => !m.local && m.id.startsWith(`${agent.name}/`)) : [];

  const anySignedIn = rows.some((each) => each.check.signed_in === true);
  // Its computer's login, taken out of Brigadier: no Sign in to it, only Add back.
  const loginRemoved = accounts?.accounts?.login_removed === true;
  const activeId = nowOn(accounts);
  const pickedId = accounts?.accounts?.use;
  const nowIn = inUseOf(accounts);
  const scoped = byModel(accounts);
  const chosen = list?.find((each) => each.id === pickedId);
  // New chats start on another account than the default meanwhile: both rows say so, from Rust's `use` and `now`; "Full" only where its usage says so.
  const moved = Boolean(chosen && nowIn && nowIn.id !== chosen.id);
  const full = moved && isBurned(chosen, now) && !cantRun(chosen, now);
  const fullTill = full ? fullUntil(chosen, now) : null;
  const defaultOpenKey = (() => {
    const active = rows.find((each) => each.id === activeId);
    if (active) return active.id || active.name;
    const picked = rows.find((each) => each.id === pickedId);
    if (picked) return picked.id || picked.name;
    return rows[0] ? rows[0].id || rows[0].name : null;
  })();
  const agentBusy = starting || finishing !== null || Boolean(setup.starting[agent.name]);

  return (
    <>
      {accounts === undefined ? (
        <p className="px-4 py-3 text-sm text-quiet-foreground">Reading accounts…</p>
      ) : rows.length === 0 && !signing && !ownSigning && !starting && localModels.length === 0 && freeModels.length === 0 ? (
        <p className="px-4 py-3 text-sm text-quiet-foreground">
          {!agent.path ? `Install ${agent.label} first to connect an account.` : `No ${agent.label} account connected yet.`}
        </p>
      ) : (
        <>
          {freeModels.length > 0 && (
            <div className="flex items-center gap-4 px-4 py-3">
              <span className="flex shrink-0 items-center gap-2">
                <span aria-hidden className="size-3.5" />
                <span aria-hidden className="flex size-8 items-center justify-center rounded-capsule bg-fill-hover text-label font-medium text-foreground">F</span>
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-1.5">
                  <span className={ROW_TITLE}>Built-in free models</span>
                  <Badge variant="outline" className="text-2xs font-normal text-muted-foreground">Built-in</Badge>
                </span>
                <span className={ROW_LINE}>{freeModels.length} free {freeModels.length === 1 ? "model" : "models"} · No sign-in required</span>
              </div>
            </div>
          )}
          {localModels.length > 0 && (
            <div className="flex items-center gap-4 px-4 py-3">
              <span className="flex shrink-0 items-center gap-2">
                <span aria-hidden className="size-3.5" />
                <span aria-hidden className="flex size-8 items-center justify-center rounded-capsule bg-fill-hover text-label font-medium text-foreground">L</span>
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-center gap-1.5">
                  <span className={ROW_TITLE}>Local models</span>
                  <Badge variant="outline" className="text-2xs font-normal text-muted-foreground">Local</Badge>
                </span>
                <span className={ROW_LINE}>{localModels.length} {localModels.length === 1 ? "model" : "models"} · Runs on this computer · No sign-in required</span>
              </div>
            </div>
          )}
          {rows.map((each) => {
            const rowKey = each.id || each.name;
            const isOneHomeLogin = oneHome && each.id.startsWith("login:");
            const isChosen = Boolean(list) && each.id === pickedId;
            const note = !moved || !chosen || !nowIn
              ? undefined
              : isChosen
                ? DEFAULT.away(full, fullTill === null ? null : resetsWords(fullTill, now), accountName(nowIn))
                : each.id === nowIn.id
                  ? DEFAULT.here(full ? accountName(chosen) : null)
                  : undefined;
            return (
              <AccountRow
                key={rowKey}
                open={toggled.get(rowKey) ?? rowKey === defaultOpenKey}
                onToggle={() => setToggled((all) => new Map(all).set(rowKey, !(all.get(rowKey) ?? rowKey === defaultOpenKey)))}
                oneHomeLogin={isOneHomeLogin}
                home={home}
                account={each}
                label={agent.label}
                atLimit={atLimit}
                now={now}
                online={online}
                busy={signing !== null || (ownSigning && Boolean(agent.setup?.running)) || agentBusy}
                chosen={isChosen}
                scoped={scoped}
                note={note}
                error={failed[rowKey]}
                revealed={revealed.has(rowKey)}
                onReveal={() =>
                  setRevealed((all) => {
                    const next = new Set(all);
                    if (!next.delete(rowKey)) next.add(rowKey);
                    return next;
                  })
                }
                onSignIn={() => {
                  if (each.id === "") void setup.begin(agent, "sign-in");
                  else {
                    setSigning({ id: each.id, fresh: false });
                    void signInAgain(each.id);
                  }
                }}
                onUse={() => void act(rowKey, () => startOn(agent.name, each.id))}
                onRename={list && ((name) => void act(rowKey, () => renameAccount(agent.name, each.id, name)))}
                onRemove={() => onRemove(each)}
              />
            );
          })}
        </>
      )}
      {accounts?.accounts?.note && <p className="px-4 py-2 text-sm text-quiet-foreground">{accounts.accounts.note}</p>}
      {finishing ? (
        <div className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground">
          <Spinner className="size-icon-sm shrink-0 animate-spin motion-reduce:animate-none" />
          <span>{finishing === "cancel" ? "Cancelling sign-in…" : "Verifying new account…"}</span>
        </div>
      ) : starting || setup.starting[agent.name] === "sign-in" ? (
        <div className="flex items-center gap-2.5 px-4 py-3 text-xs text-muted-foreground">
          <Spinner className="size-icon-sm shrink-0 animate-spin motion-reduce:animate-none" />
          <span>Starting {agent.label} sign-in…</span>
        </div>
      ) : signing && run ? (
        <SetupLine
          agent={agent}
          run={run}
          account={signing.id}
          failed={failed[signing.id]}
          onRetry={() => void signInAgain(signing.id)}
          onCancel={() => void finish(signing, true)}
          className="px-4 py-3"
        />
      ) : ownSigning ? (
        <SetupLine agent={agent} failed={setup.failed[agent.name]} onRetry={() => void setup.begin(agent, "sign-in")} onCancel={() => void setup.close(agent.name)} className="px-4 py-3" />
      ) : (
        <div className="flex flex-col">
          <div className="flex flex-wrap items-center gap-4 px-4 py-3">
            {!anySignedIn && agent.sign_in && !loginRemoved ? (
              <>
                <Button variant="default" size="sm" disabled={!online || !agent.path || agentBusy} onClick={() => void setup.begin(agent, "sign-in")}>
                  {agent.sign_in}
                </Button>
                {accounts?.accounts && (
                  <>
                    <Button variant="soft" size="sm" disabled={!online || !agent.path || agentBusy || !accounts.installed} onClick={() => void add()}>
                      <Plus aria-hidden />
                      Add separate account
                    </Button>
                    <button
                      type="button"
                      disabled={!online || !agent.path || agentBusy}
                      onClick={() => void link()}
                      className="cursor-pointer text-label font-medium text-link hover:underline focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled"
                    >
                      Import existing profile…
                    </button>
                  </>
                )}
              </>
            ) : (
              <>
                <Button
                  variant="default"
                  size="sm"
                  disabled={!online || !agent.path || agentBusy || (!oneHome && !accounts?.installed)}
                  onClick={() => void (oneHome ? setup.begin(agent, "sign-in") : add())}
                >
                  <Plus aria-hidden />
                  {anySignedIn ? `Add another ${agent.label} account` : `Add ${agent.label} account`}
                </Button>
                {accounts?.accounts && (
                  <button
                    type="button"
                    disabled={!online || !agent.path || agentBusy}
                    onClick={() => void link()}
                    className="cursor-pointer text-label font-medium text-link hover:underline focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled"
                  >
                    Import existing profile…
                  </button>
                )}
                {loginRemoved && (
                  <button
                    type="button"
                    disabled={!online || agentBusy}
                    onClick={() => void act("add", () => addLogin(agent.name))}
                    className="cursor-pointer text-label font-medium text-link hover:underline focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled"
                  >
                    {ADD_LOGIN}
                  </button>
                )}
              </>
            )}
          </div>
          <ErrorLine error={failed.add ?? failed.link} className="px-4 pb-3" />
        </div>
      )}
    </>
  );
}
