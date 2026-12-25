import { Fragment, type MouseEvent, type ReactNode, type Ref, useId, useRef, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Input } from "../components/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { ChevronDown, ChevronRight, DotsHorizontal, Eye, EyeOff } from "../icons";
import type { Account } from "./api";
import { ROW_LINE, ROW_TITLE, hasEmail, maskEmails, planName } from "./parts";
import { LimitLine, TightestUsage, activeLimits, primaryLimit, resetsWords } from "./usage";
import { type AtLimit, accountSource, cantRun, DEFAULT, OWN_LOGIN, usesQuota } from "../../../shared/accounts";
import { renamed, signInLine, titleOf, usable as canUse } from "../../../shared/accounts-ui";
import { CANT_RUN } from "../../../shared/words";

/** One account row, strictly using Brigadier kit components: explicit source, default account / limit state, and general vs scoped usage. */
export function AccountRow({
  account,
  open,
  onToggle,
  oneHomeLogin,
  home,
  label,
  atLimit,
  now,
  online,
  busy,
  chosen,
  scoped,
  note,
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
  oneHomeLogin: boolean;
  home?: string;
  label: string;
  atLimit: AtLimit;
  now: number;
  online: boolean;
  busy: boolean;
  /** The default account, the one the user chose. */
  chosen: boolean;
  scoped: boolean;
  /** Its line of its own under the rest: the default's while full, or the one new chats start on meanwhile. */
  note?: string;
  error: string | undefined;
  revealed: boolean;
  onReveal: () => void;
  onSignIn: () => void;
  onUse: () => void;
  onRename?: (name: string) => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const c = account.check;
  const own = account.id === "";
  const signedIn = c.signed_in === true;
  const usable = canUse(account);
  const badge = chosen ? (
    <Badge variant="success" title={DEFAULT.title(scoped)} className="shrink-0">
      {DEFAULT.badge}
    </Badge>
  ) : oneHomeLogin && signedIn ? (
    <Badge variant="success" className="shrink-0">
      Connected
    </Badge>
  ) : null;

  const show = (text: string) => (revealed ? text : maskEmails(text));
  const email = c.email ?? null;
  const given = account.name;
  const title = titleOf(account, show);
  const sourceLabel = oneHomeLogin ? null : title === OWN_LOGIN ? (home ? `~/${home}` : null) : accountSource(account, home);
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

  const limited = account.limited_until !== null && now < account.limited_until;
  const cant = cantRun(account, now);
  const live = signedIn && !cant ? activeLimits(c.usage, now) : [];
  const allWindows = signedIn && !cant ? (account.usage ?? live) : [];
  const general = allWindows.filter((limit) => !limit.scoped);
  const scopedLimits = allWindows.filter((limit) => limit.scoped);
  const hasBothBuckets = general.length > 0 && scopedLimits.length > 0;
  const primary = primaryLimit(live, now);
  const opens = allWindows.length > 0;
  const shown = opens && open;

  const line: ReactNode[] = [];
  const state = signInLine(account, label);
  if (!state.bare && renamed(account) && email)
    line.push(
      <span key="email" className="flex min-w-0 items-center gap-1.5">
        <span className="truncate">{show(email)}</span>
        {eye}
      </span>,
    );
  if (state.words) line.push(state.words);
  if (cant) line.push(cant);
  else if (!note && limited && account.limited_until) {
    line.push(`${resetsWords(account.limited_until, now)}${atLimit === "wait" ? " · waiting" : ""}`);
  }
  if (signedIn && !opens && !limited && !usesQuota(account)) line.push("No usage limits");
  if (oneHomeLogin && signedIn && line.length === 0) line.push(c.plan ? `${planName(c.plan)} subscription` : "Connected login");

  // The computer's login is removed from Brigadier only, never signed out.
  const menu = !oneHomeLogin;
  const limitsId = useId();
  const usage = !c.installed || !signedIn || oneHomeLogin
    ? null
    : !primary
      ? !usesQuota(account)
        ? null
        : <span className={ROW_LINE}>{allWindows.length > 0 ? "Resetting…" : "Usage not read yet"}</span>
      : !shown && <TightestUsage limit={primary} />;

  const toggle = (event: MouseEvent<HTMLDivElement>) => {
    if (!opens || !(event.target instanceof Element) || !event.currentTarget.contains(event.target)) return;
    const control = event.target.closest("button, input, a");
    if (control && control.getAttribute("data-slot") !== "account-toggle") return;
    onToggle();
  };
  const Chevron = shown ? ChevronDown : ChevronRight;
  const showMakeDefault = !oneHomeLogin && !chosen && usable && !cant;
  const showSignInButton = !oneHomeLogin && !account.external && !signedIn && !account.sign_in?.running && !c.profile_unavailable;

  return (
    <div className={cx("flex flex-col transition-colors", opens && "hover:bg-fill")}>
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the button over it is the keyboard's and a screen reader's */}
      <div onClick={toggle} className={cx("group/account relative flex items-center gap-4 px-4 py-3", opens && "cursor-pointer")}>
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
            <span className="flex min-w-0 flex-wrap items-center gap-1.5">
              <span className={cx(ROW_TITLE, "truncate")}>{title}</span>
              {!(renamed(account) && email) && eye}
              {signedIn && c.plan && <Badge variant="secondary" className="text-2xs font-normal">{planName(c.plan)}</Badge>}
              {sourceLabel && <Badge variant="outline" className="text-2xs font-normal text-muted-foreground">{sourceLabel}</Badge>}
            </span>
          )}
          <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground">
            {line.map((part, index) => (
              <Fragment key={index}>
                {index > 0 && <span aria-hidden>·</span>}
                {typeof part === "string" ? <span className="truncate">{part}</span> : part}
              </Fragment>
            ))}
          </span>
          {note && <span className="text-xs text-muted-foreground">{note}</span>}
          {c.error && !c.profile_unavailable && <span className="text-xs text-destructive">{c.error}</span>}
          <ErrorLine error={error} />
        </div>
        {(limited || usage) && (
          <span className="flex shrink-0 items-center justify-end">
            {limited ? <Badge variant="warning">{cant ? CANT_RUN.short : "Hit its limit"}</Badge> : usage}
          </span>
        )}
        <div className="flex shrink-0 items-center justify-end gap-2">
          {badge}
          {showSignInButton && (
            <Button variant="soft" size="sm" disabled={!online || !c.installed || busy} onClick={onSignIn}>
              Sign in
            </Button>
          )}
          {showMakeDefault && (
            <Button variant="soft" size="sm" disabled={!online} title={DEFAULT.makeTitle} onClick={onUse}>
              {DEFAULT.make}
            </Button>
          )}
          {menu && (
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger
                render={<Button size="icon-xs" variant="ghost" aria-label={`${title}: more`} className="shrink-0 text-muted-foreground data-popup-open:bg-fill data-popup-open:text-foreground" />}
              >
                <DotsHorizontal />
              </DropdownMenuTrigger>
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
                <DropdownMenuItem variant="destructive" disabled={!online || Boolean(account.sign_in?.running)} onClick={onRemove}>
                  {account.external ? "Disconnect" : "Remove"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>
      {shown && (
        <div id={limitsId} className="flex flex-col gap-2.5 pr-16 pb-4 pl-21.5">
          {(hasBothBuckets ? general : allWindows).map((limit) => (
            <LimitLine key={limit.name} limit={limit} now={now} />
          ))}
          {hasBothBuckets && (
            <>
              <span className="pt-1 font-mono text-2xs font-medium tracking-wide text-quiet-foreground uppercase">Model-specific limits</span>
              {scopedLimits.map((limit) => (
                <LimitLine key={limit.name} limit={limit} now={now} />
              ))}
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** Inline rename input: Enter/blur saves, Escape cancels without closing Settings. */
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
          event.stopPropagation();
          finish(null);
        }
      }}
    />
  );
}
