import { Fragment, type MouseEvent, type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { ChevronDown, ChevronRight, DotsHorizontal, Eye, EyeOff, Plus, Spinner } from "../icons";
import type { useAgentSetup } from "../onboarding/agents";
import type { Agent } from "../onboarding/api";
import { type Account, type SwitchAgent, addAccount, closeSignIn, linkAccount, loadAccounts, readAccounts, renameAccount, signIn, signInRun, startOn } from "./api";
import { ROW_LINE, ROW_TITLE, SetupLine, hasEmail, maskEmails, planName, useFailed } from "./parts";
import { LimitLine, TightestUsage, tightest } from "./usage";
import { accountName, byModel, IN_USE, inUseOf, nowOn, OWN_LOGIN, PICK_FULL, PROFILE_UNAVAILABLE } from "../../../shared/accounts";

/** How often the accounts are checked again while a sign-in runs. */
const RECHECK_MS = 2000;

/**
 * One agent's accounts on its page, inside a card the caller draws, the old app's [D51, D24]: the computer's own login
 * while signed in [D2065], then each added one, each in its own folder; ending in "Add a/another <Agent> account"
 * [D27]. Adding one signs it in with the setup's own sign-in and line in the link's place [D29]; the new account shows
 * once signed in, and goes again if its sign-in is cancelled. An agent that keeps its logins in one home lists each,
 * and adds another with its own sign-in.
 */
export function AccountRows({
  agent,
  accounts,
  online,
  setup,
  onRemove,
}: {
  agent: Agent;
  accounts: SwitchAgent | undefined;
  online: boolean;
  setup: ReturnType<typeof useAgentSetup>;
  onRemove: (account: Account) => void;
}) {
  const { failed, act } = useFailed();
  // The account being signed in to here; `fresh`: just added, so it goes again if its sign-in never finishes.
  const [signing, setSigning] = useState<{ id: string; fresh: boolean } | null>(null);
  const [starting, setStarting] = useState(false);
  // A new account whose sign-in just ended, hidden until it is known signed in or gone.
  const [leaving, setLeaving] = useState<string | null>(null);
  // The rows showing their email: the page's own, so leaving it hides them again.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  // The rows opened or closed here; the first starts open, the old app's [D7].
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const list = accounts?.accounts?.list;
  // An agent that keeps its logins in one home adds one with its own sign-in, its line shown here.
  const oneHome = accounts !== undefined && !accounts.accounts;
  const ownSigning = oneHome && agent.setup?.action === "sign-in";

  // The sign-in's run read again while it runs (Rust probes nothing for it), and the agent's accounts checked once it
  // ends, so the login it made shows.
  const watching = signing !== null || (agent.setup?.action === "sign-in" && agent.setup.running);
  useEffect(() => {
    if (!watching || !online) return;
    const timer = window.setInterval(() => void readAccounts(), RECHECK_MS);
    return () => {
      clearInterval(timer);
      void loadAccounts(agent.name);
    };
  }, [watching, online]);
  // A sign-in still open once the page was left or the app restarted is picked up again, its line and Cancel back;
  // an account never signed in (no email ever read) is a new one, which Cancel removes.
  const closing = useRef<string | null>(null);
  const open = signing ? undefined : list?.find((each) => each.sign_in && each.id !== closing.current);
  useEffect(() => {
    if (open) setSigning({ id: open.id, fresh: !open.check.email && open.check.signed_in !== true });
  }, [open?.id]);
  const account = signing ? list?.find((each) => each.id === signing.id) : undefined;
  // One closed elsewhere (the phone's Stop: a never signed-in account goes, another loses its run) lets go here too.
  const listed = useRef<string | null>(null);
  const ran = useRef<string | null>(null);
  if (account) listed.current = account.id;
  if (account?.sign_in) ran.current = account.id;
  const gone = Boolean(signing && (account ? !account.sign_in && ran.current === signing.id : listed.current === signing.id));
  useEffect(() => {
    if (gone) setSigning(null);
  }, [gone]);
  // Until the list has it, the sign-in just asked for.
  const run = signing && (account?.sign_in ?? { id: signInRun(agent.name, signing.id), action: "sign-in", running: true, code: null, signal: null, code_page: null, reason: null });
  // A sign-in that ended well closes by itself.
  const endedWell = account?.sign_in && !account.sign_in.running && account.sign_in.code === 0;
  useEffect(() => {
    if (endedWell && signing) void finish(signing);
  }, [endedWell]);

  /** Ends the sign-in run; a new account its agent, checked again, says isn't signed in goes again, hidden meanwhile. */
  const finish = (ending: { id: string; fresh: boolean }) =>
    act(ending.id, async () => {
      setLeaving(ending.fresh ? ending.id : null);
      closing.current = ending.id;
      setSigning(null);
      try {
        // Rust takes a never signed-in one away as it closes [D218].
        await closeSignIn(agent.name, ending.id);
      } finally {
        closing.current = null;
        setLeaving(null);
      }
    });
  const signInAgain = (id: string) => act(id, () => signIn(agent.name, id));
  const add = () =>
    act("add", async () => {
      setStarting(true);
      try {
        setSigning({ id: await addAccount(agent.name), fresh: true });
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

  // An agent that keeps one login: that login, as onboarding checked it. The computer's login shows only while signed in [D2065].
  // An agent that keeps several logins in one home lists each as an account [D2078].
  const own = (name: string, signedIn: boolean | undefined, how?: string): Account => ({
    id: "",
    name,
    check: { installed: Boolean(agent.path), signed_in: signedIn, how },
    limited_until: null,
    sign_in: null,
  });
  const rows: Account[] = (
    list ?? (agent.logins?.length ? agent.logins.map((login) => own(login, true)) : [own("", agent.signed_in, agent.how ?? undefined)])
  ).filter((each) => (each.id !== "" || each.check.signed_in === true) && !(((signing?.fresh && each.id === signing.id) || each.id === leaving) && each.check.signed_in !== true));
  const anySignedIn = rows.some((each) => each.check.signed_in === true);
  const nowIn = inUseOf(accounts);
  const addLabel = anySignedIn ? `Add another ${agent.label} account` : `Add ${/^[aeiou]/i.test(agent.label) ? "an" : "a"} ${agent.label} account`;
  return (
    <>
      {accounts === undefined && agent.path === undefined ? (
        <p className="px-4 py-3 text-sm text-quiet-foreground">Reading the accounts…</p>
      ) : (
        rows.map((each, index) => (
          <AccountRow
            key={each.id || each.name}
            open={toggled.get(each.id || each.name) ?? index === 0}
            onToggle={() => setToggled((all) => new Map(all).set(each.id || each.name, !(all.get(each.id || each.name) ?? index === 0)))}
            name={list ? undefined : each.name || undefined}
            account={each}
            label={agent.label}
            online={online}
            busy={signing !== null || starting}
            inUse={each.id === (nowOn(accounts) ?? "") ? IN_USE.title(byModel(accounts)) : undefined}
            picked={each.id === (accounts?.accounts?.use ?? "")}
            full={each.id === (accounts?.accounts?.use ?? "") && each.id !== nowOn(accounts) ? PICK_FULL.title(nowIn ? accountName(nowIn) : OWN_LOGIN) : undefined}
            error={failed[each.id]}
            revealed={revealed.has(each.id)}
            onReveal={() =>
              setRevealed((all) => {
                const next = new Set(all);
                if (!next.delete(each.id)) next.add(each.id);
                return next;
              })
            }
            onSignIn={() => {
              setSigning({ id: each.id, fresh: false });
              void signInAgain(each.id);
            }}
            onUse={() => void act(each.id, () => startOn(agent.name, each.id))}
            onRename={list && ((name) => void act(each.id, () => renameAccount(agent.name, each.id, name)))}
            onRemove={() => onRemove(each)}
          />
        ))
      )}
      {accounts?.accounts?.note && <p className="px-4 py-2 text-sm text-quiet-foreground">{accounts.accounts.note}</p>}
      {signing && run ? (
        <SetupLine
          agent={agent}
          run={run}
          account={signing.id}
          failed={failed[signing.id]}
          onRetry={() => void signInAgain(signing.id)}
          onCancel={() => void finish(signing)}
          className="px-4 py-3"
        />
      ) : ownSigning ? (
        <SetupLine agent={agent} failed={setup.failed[agent.name]} onRetry={() => void setup.begin(agent, "sign-in")} onCancel={() => void setup.close(agent.name)} className="px-4 py-3" />
      ) : (
        <div className="flex flex-col">
          <LinkRow
            label={addLabel}
            busy={starting || (oneHome && Boolean(setup.starting[agent.name]))}
            disabled={!online || !agent.path || starting || Object.keys(setup.starting).length > 0 || (!oneHome && !accounts?.installed)}
            onClick={() => void (oneHome ? setup.begin(agent, "sign-in") : add())}
          />
          <ErrorLine error={failed.add} className="px-4 pb-3" />
          {accounts?.accounts && (
            <>
              <LinkRow label="Use existing profile…" busy={starting} disabled={!online || !agent.path || starting} onClick={() => void link()} />
              <ErrorLine error={failed.link} className="px-4 pb-3" />
            </>
          )}
        </div>
      )}
    </>
  );
}

/** The card's last row: a link that adds an account, the old app's. */
function LinkRow({ label, busy, disabled, onClick }: { label: string; busy: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex w-full cursor-pointer items-center gap-2 px-4 py-3 text-label font-medium text-link hover:underline focus-visible:focus-ring disabled:cursor-not-allowed disabled:opacity-disabled"
    >
      {busy ? <Spinner className="size-icon-sm animate-spin motion-reduce:animate-none" /> : <Plus aria-hidden className="size-icon-sm" />}
      {label}
    </button>
  );
}

/**
 * One account, the old app's: a chevron, its initial, who it is over how it stands; closed, its tightest limit; then In
 * use on the one new sessions start on where the others have Use (or Sign in), and its ⋯ menu. A press on the row opens
 * it to every limit with when each resets; its controls don't.
 */
function AccountRow({
  account,
  open,
  onToggle,
  name,
  label,
  online,
  busy,
  inUse,
  picked,
  full,
  error,
  revealed,
  onReveal,
  onSignIn,
  onUse,
  onRename,
  onRemove,
}: {
  account: Account;
  open: boolean;
  onToggle: () => void;
  /** A login of an agent that keeps several in one home, named by it. */
  name?: string;
  label: string;
  online: boolean;
  busy: boolean;
  /** In use, new work starting on it: what its badge says on hover. */
  inUse?: string;
  /** The account picked with Use: no Use on it. */
  picked: boolean;
  /** The pick, not in use now: why new work starts on another. */
  full?: string;
  error: string | undefined;
  revealed: boolean;
  onReveal: () => void;
  onSignIn: () => void;
  onUse: () => void;
  /** Absent for a login Rust keeps no name for. */
  onRename?: (name: string) => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const c = account.check;
  const own = account.id === "";
  const signedIn = c.signed_in === true;
  const badge =
    inUse && signedIn && c.kept_apart !== false ? (
      <Badge variant="success" title={inUse} className="shrink-0">
        {IN_USE.badge}
      </Badge>
    ) : full && signedIn ? (
      <Badge variant="outline" title={full} className="shrink-0">
        {PICK_FULL.badge}
      </Badge>
    ) : null;
  // Who it is, as the old row named it: its name, else its email, masked until its eye is pressed [D26].
  const show = (text: string) => (revealed ? text : maskEmails(text));
  const email = c.email ?? null;
  const given = name ?? account.name;
  const renamed = given !== "" && given !== email;
  const title = renamed ? show(given) : email ? show(email) : own ? OWN_LOGIN : "New account";
  const eye = (hasEmail(given) || Boolean(email)) && (
    <Button
      size="icon-xs"
      variant="ghost"
      aria-label={revealed ? "Hide email" : "Show email"}
      aria-pressed={revealed}
      className="size-5 shrink-0 text-muted-foreground"
      onClick={onReveal}
    >
      {revealed ? <EyeOff /> : <Eye />}
    </Button>
  );
  const line: ReactNode[] = [];
  if (c.profile_unavailable) line.push(PROFILE_UNAVAILABLE);
  else if (!c.installed) line.push(`${label} isn't installed`);
  else {
    // Under a name of its own, the email shows on the line below.
    if (renamed && email)
      line.push(
        <span key="email" className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{show(email)}</span>
          {eye}
        </span>,
      );
    if (account.sign_in?.running) line.push("Signing in…");
    // A check that failed (a timeout, a crash) says nothing of the sign-in: its error shows below.
    else if (!signedIn) line.push(c.error ? "Couldn't check its sign-in" : account.external ? "Sign in from your terminal" : "Not signed in");
    else if (c.kept_apart === false) line.push(`${c.how} · this sign-in kind isn't kept apart, so it's never used`);
    else if (c.plan) line.push(`${planName(c.plan)} plan`);
  }
  // Called "This computer's login" already, the line doesn't say it again.
  if ((own || account.own_login) && title !== OWN_LOGIN) line.push(OWN_LOGIN);
  if (account.external && !c.profile_unavailable) line.push("Linked profile");
  const menu = Boolean(onRename) || !own;
  const limited = account.limited_until !== null && Date.now() < account.limited_until;
  const limitsId = useId();
  // Only an account with limits read opens.
  const limits = signedIn ? (c.usage ?? []) : [];
  const opens = limits.length > 0;
  const shown = opens && open;
  const fullest = tightest(limits);
  const usage = !c.installed || !signedIn ? null : !fullest ? <span className={ROW_LINE}>Usage not read yet</span> : !shown && <TightestUsage limit={fullest} />;
  // A press on the row toggles it, but not one on its controls or in its menu, which React passes up from its layer.
  const toggle = (event: MouseEvent<HTMLDivElement>) => {
    if (!opens || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    const control = event.target.closest("button, input, a");
    if (control && control.getAttribute("data-slot") !== "account-toggle") return;
    onToggle();
  };
  const Chevron = shown ? ChevronDown : ChevronRight;
  return (
    <div className={cx("flex flex-col transition-colors", opens && "hover:bg-fill")}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the button over it is the keyboard's and a screen reader's */}
      <div onClick={toggle} className={cx("group/account relative flex items-center gap-4 px-4 py-3", opens && "cursor-pointer")}>
        {/* What opens the row for the keyboard and a screen reader, beside its controls; the pointer goes through it. */}
        {opens && (
          <button
            type="button"
            data-slot="account-toggle"
            aria-expanded={shown}
            aria-controls={limitsId}
            aria-label={`${title}: ${shown ? "hide" : "show"} its limits`}
            className="pointer-events-none absolute inset-0 focus-visible:focus-ring"
          />
        )}
        <span className="flex shrink-0 items-center gap-2">
          <span aria-hidden className="flex size-3.5 items-center justify-center">
            {opens && <Chevron className="size-3.5 text-muted-foreground group-hover/account:text-foreground" />}
          </span>
          <span aria-hidden className="flex size-8 items-center justify-center rounded-capsule bg-fill-hover text-label font-medium text-foreground">
            {(title.trim().charAt(0) || "?").toUpperCase()}
          </span>
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.75">
          {renaming && onRename ? (
            <RenameField
              ref={field}
              name={account.name}
              onDone={(next) => {
                setRenaming(false);
                if (next !== null && next !== account.name) onRename(next);
              }}
            />
          ) : (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cx(ROW_TITLE, "truncate")}>{title}</span>
              {!(renamed && email) && eye}
            </span>
          )}
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            {line.map((part, index) => (
              <Fragment key={index}>
                {index > 0 && <span aria-hidden>·</span>}
                {typeof part === "string" ? <span className="shrink-0">{part}</span> : part}
              </Fragment>
            ))}
          </span>
          {c.error && !c.profile_unavailable && <span className="text-xs text-destructive">{c.error}</span>}
          <ErrorLine error={error} />
        </div>
        <span className="flex w-37.5 shrink-0 items-center justify-end">
          {limited ? <Badge variant="warning">Hit its limit</Badge> : usage}
        </span>
        <div className="flex min-w-24 shrink-0 items-center justify-end gap-2.5">
          {!own && !account.external && !signedIn && !account.sign_in?.running ? (
            <Button variant="soft" size="sm" disabled={!online || !c.installed || busy} onClick={onSignIn}>
              Sign in
            </Button>
          ) : (
            <>
              {/* Its badge apart from Use: an account in use that isn't the pick can still be made it. */}
              {badge}
              {!(picked && badge) && (
                <Button variant="soft" size="sm" disabled={!online || !signedIn || c.kept_apart === false} title="Start new chats on this account" onClick={onUse}>
                  Use
                </Button>
              )}
            </>
          )}
          {menu && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger
                render={<Button size="icon-xs" variant="ghost" aria-label={`${title}: more`} className="shrink-0 text-muted-foreground data-popup-open:bg-fill data-popup-open:text-foreground" />}
              >
                <DotsHorizontal />
              </DropdownMenuTrigger>
              {/* Focus goes on to the name being edited, not back to ⋯. */}
              <DropdownMenuContent align="end" finalFocus={() => field.current ?? true}>
                {onRename && (
                  <DropdownMenuItem disabled={!online} onClick={() => setRenaming(true)}>
                    Rename
                  </DropdownMenuItem>
                )}
                {!own && !account.external && signedIn && (
                  <DropdownMenuItem disabled={!online || busy} onClick={onSignIn}>
                    Sign in again
                  </DropdownMenuItem>
                )}
                {!own && (
                  <DropdownMenuItem variant="destructive" disabled={!online || Boolean(account.sign_in?.running)} onClick={onRemove}>
                    Remove
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {shown && (
        <div id={limitsId} className="flex flex-col gap-2.5 pr-16 pb-4 pl-21.5">
          {limits.map((limit) => (
            <LimitLine key={limit.name} limit={limit} now={Date.now()} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * The account's name, editable, the old app's: Enter or leaving the field keeps it (emptied, the account goes by its
 * own name again), Escape drops the edit, and so does leaving it untouched.
 */
function RenameField({ name, onDone, ref }: { name: string; onDone: (name: string | null) => void; ref: Ref<HTMLInputElement> }) {
  const [value, setValue] = useState(name);
  const done = useRef(false);
  const finish = (next: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(next === null || next === name ? null : next.trim());
  };
  return (
    <Input
      ref={ref}
      aria-label="Account name"
      placeholder="Name this account"
      autoFocus
      value={value}
      className="h-7 max-w-xs"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => finish(value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(value);
        if (event.key === "Escape") {
          // Esc here drops the edit rather than leaving Settings.
          event.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}
