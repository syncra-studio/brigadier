import { type ReactNode, useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "../components/dialog";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { StateDot } from "../components/state-dot";
import { Phone, Reload, Spinner } from "../icons";
import { MAC } from "../onboarding/parts";
import { REACH_WORDS } from "../../../shared/away";
import { checkWords, codeWords, CONNECTION_WORDS } from "../../../shared/words";
import { useSave } from "./general";
import { AwayChoices, goAway, type Way } from "./connections-away";
import { SettingsCard } from "../components/settings-card";
import type { Done, Glance, Remote, Status } from "./connections";

// A fresh offer this long before the shown one expires.
const REFRESH_MS = 60_000;
const AUTO_MS = 10_000;
const FIRST_MS = 50;

type Props = {
  open: boolean;
  /** No phone paired yet: the first one's words. */
  first: boolean;
  /** null until the daemon first answers: the code's place waits, or says why. */
  status: Status | null;
  glance: Glance | null;
  /** Where phone access stands, with its fixes: shown where the code would be when something stops pairing. */
  standing: ReactNode;
  done: Done | null;
  setDone: (done: Done) => void;
  close: () => void;
  remote: Remote;
  load: () => Promise<unknown>;
  error: string | null;
};

/**
 * Connect iPhone, the designer's three steps in one dialog (D46): the code (or what stops it, D42), the six digits both
 * screens show, connected with the offer of away from home. The daemon's pending check opens it wherever it was left;
 * left unanswered for 2 minutes the daemon denies it, and the code shows again.
 */
export function PairDialog({ open, first, status, glance, standing, done: doneNow, setDone, close, remote, load, error }: Props) {
  const act = useSave();
  // A check from before the daemon stopped answering can't be answered.
  const pendingNow = error ? null : (status?.pending ?? null);
  // Closing, it keeps the step it showed: its fade never drops back to the code, which would ask for a fresh one.
  const [held, setHeld] = useState({ done: doneNow, pending: pendingNow });
  if (open && (held.done !== doneNow || held.pending !== pendingNow)) setHeld({ done: doneNow, pending: pendingNow });
  const { done, pending } = open ? { done: doneNow, pending: pendingNow } : held;
  const at = done ? 3 : pending ? 2 : 1;
  const of = 3;
  const [way, setWay] = useState<Way>("relay");
  // The step moves on before the status is read again, so the check never shows the code in between.
  const answer = (yes: boolean) =>
    act.run(() =>
      remote(yes ? "allow" : "deny")
        .then(() => {
          if (yes && pending) {
            const ask = !status?.relay.on && !status?.tailscale_on;
            setDone({ phone: pending.device, ask, choose: ask });
          } else {
            close();
          }
        })
        .then(load),
    );
  const words = (title: string, line: string) => (
    <div className="flex flex-col gap-1.5">
      <DialogTitle className="text-xl font-semibold">{title}</DialogTitle>
      <DialogDescription className="text-label text-quiet-foreground">{line}</DialogDescription>
    </div>
  );
  const phoneCard = (name: string, state?: ReactNode) => (
    <div className="flex items-center gap-3 rounded-settings border border-divider bg-fill-faint px-4 py-3">
      <Phone aria-hidden className="size-icon-md shrink-0 text-link" />
      <span className="min-w-0 flex-1 truncate text-label font-medium">{name}</span>
      {state}
    </div>
  );
  return (
    // Esc and the backdrop close it, except while a phone waits for Allow.
    <Dialog open={open} onOpenChange={(next) => !next && !pending && close()}>
      <DialogContent data-dialog="remote-pair" showCloseButton={!pending} frame="max-w-import-dialog gap-5 p-6">
        <div className="flex flex-col gap-2">
          <span className="text-xs text-link">{REACH_WORDS.step(at, of)}</span>
          <div className="flex gap-1">
            {[1, 2, 3, 4].slice(0, of).map((n) => (
              <span key={n} className={cx("h-0.5 w-8 rounded-capsule", n <= at ? "bg-link" : "bg-fill-hover")} />
            ))}
          </div>
        </div>
        {done?.choose && status ? (
          <>
            {words(REACH_WORDS.awayAsk, REACH_WORDS.awayWhat(MAC))}
            {phoneCard(
              done.phone,
              <span className="flex items-center gap-1.5 text-xs">
                <StateDot tone="ready" />
                {CONNECTION_WORDS.ready}
              </span>,
            )}
            <SettingsCard>
              <AwayChoices value={way} onChange={setWay} relay={status.relay} tailscale={status.tailscale} />
            </SettingsCard>
            <ErrorLine error={act.error} />
            <DialogFooter>
              <Button variant="secondary" disabled={act.busy} onClick={close}>
                {REACH_WORDS.onlyHome}
              </Button>
              <Button autoFocus disabled={act.busy} aria-busy={act.busy} onClick={() => act.run(() => goAway(remote, way).then(close).then(load))}>
                {act.busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {REACH_WORDS.awayOn}
              </Button>
            </DialogFooter>
          </>
        ) : done ? (
          <>
            {words(REACH_WORDS.connectedTitle, REACH_WORDS.connectedLine)}
            {phoneCard(
              done.phone,
              <span className="flex items-center gap-1.5 text-xs">
                <StateDot tone="ready" />
                {CONNECTION_WORDS.ready}
              </span>,
            )}
            <DialogFooter>
              <Button autoFocus onClick={close}>
                {CONNECTION_WORDS.done}
              </Button>
            </DialogFooter>
          </>
        ) : pending ? (
          <>
            {words(REACH_WORDS.checkTitle, REACH_WORDS.checkLine(pending.device))}
            {phoneCard(pending.device)}
            <p data-slot="remote-check" className="font-mono text-page-title tracking-widest">
              {checkWords(pending.check)}
            </p>
            <ErrorLine error={act.error} />
            <DialogFooter>
              <Button variant="secondary" disabled={act.busy} onClick={() => answer(false)}>
                Deny
              </Button>
              <Button autoFocus disabled={act.busy} aria-busy={act.busy} onClick={() => answer(true)}>
                {act.busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                Allow
              </Button>
            </DialogFooter>
          </>
        ) : (
          <Offer first={first} status={status} glance={glance} standing={standing} remote={remote} load={load} error={error} close={close} />
        )}
      </DialogContent>
    </Dialog>
  );
}

const left = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** The QR the daemon drew, a fresh one 60 s before it expires, on New code, and after a reused one; its typed code on asking. */
function Offer({ first, status, glance, standing, remote, load, error, close }: Omit<Props, "open" | "done" | "setDone">) {
  const [typed, setTyped] = useState(false);
  const fresh = useSave();
  // Kept while the dialog shows: the fresh offer clears the daemon's warning at once.
  const [reused, setReused] = useState(false);
  const asking = useRef(false);
  // When it last asked by itself: at most once per AUTO_MS, whatever the daemon's offers say.
  const renewed = useRef(0);
  const shownOne = useRef(false);
  const renew = () => {
    if (asking.current) return;
    asking.current = true;
    renewed.current = Date.now();
    fresh.run(() =>
      remote("offer")
        .then(load)
        .finally(() => (asking.current = false)),
    );
  };
  const offer = error ? null : (status?.offer ?? null);
  // Each status tick: none yet, or about to expire; and when the daemon says the shown one was used again.
  useEffect(() => {
    if (!status) return;
    if (status.warning === "reused") setReused(true);
    // A shown offer gone means a phone took it: wait for its check, so the same QR scanned again reads as reused.
    if (offer) shownOne.current = true;
    else if (shownOne.current) [shownOne.current, renewed.current] = [false, Date.now()];
    // No port yet, or still off: the gateway is still starting and refuses offers.
    const due = status.on && status.port !== null && (!offer || offer.expires - Date.now() < REFRESH_MS || status.warning === "reused");
    if (due && Date.now() - renewed.current > AUTO_MS) renew();
  });
  // No QR yet (connections just turned on, the gateway starting): read status at once, not at the next second.
  useEffect(() => {
    if (offer || error || !status?.on || status.unable) return;
    const timer = window.setTimeout(() => void load(), FIRST_MS);
    return () => clearTimeout(timer);
  });
  // Something stops pairing (off, the gateway not starting, the daemon not answering, the firewall with no relay): it shows where the code would, with its fix.
  const stopped = glance?.stopsPairing === true;
  const code = offer?.code && typed;
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <DialogTitle className="text-xl font-semibold">{code ? REACH_WORDS.typeTitle : first ? REACH_WORDS.pairTitle : REACH_WORDS.addTitle}</DialogTitle>
        <DialogDescription className="text-label text-quiet-foreground">{code ? REACH_WORDS.typeLine : REACH_WORDS.pairLine}</DialogDescription>
      </div>
      {reused && !stopped && (
        <div className="flex items-center gap-2.5 rounded-settings border border-divider px-3 py-2 text-label">
          <Reload aria-hidden className="size-icon-sm shrink-0 text-link" />
          {REACH_WORDS.reused}
        </div>
      )}
      {stopped ? (
        <div className="rounded-settings border border-divider bg-fill-faint p-4">{standing}</div>
      ) : code ? (
        <div className="flex items-center justify-between gap-4 rounded-settings border border-divider bg-surface-under px-4 py-4">
          <span data-slot="remote-code" className="font-mono text-2xl tracking-widest select-all">
            {codeWords(offer.code!)}
          </span>
          <CopyButton text={offer.code!} />
        </div>
      ) : (
        <div className="flex items-center gap-6">
          {offer ? (
            // The daemon's SVG as an image, never as markup.
            <img data-slot="remote-qr" alt="Pairing QR code" className="size-48 shrink-0 rounded-settings" src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(offer.svg)}`} />
          ) : (
            <Skeleton className="size-48 shrink-0 rounded-settings" />
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-3">
            <div className="text-base font-medium">{REACH_WORDS.onPhone}</div>
            <ol className="flex flex-col gap-1.5 text-label">
              {(first ? REACH_WORDS.pairSteps : REACH_WORDS.addSteps).map((line, at) => (
                <li key={line}>{`${at + 1}. ${line}`}</li>
              ))}
            </ol>
            <span className="flex items-center gap-2 text-label text-link">
              <StateDot tone="unread" label={REACH_WORDS.waiting} />
              {REACH_WORDS.waiting}
            </span>
          </div>
        </div>
      )}
      {!stopped && (
        <div className="flex items-center gap-1 text-xs text-quiet-foreground">
          <span>{offer ? REACH_WORDS.renewsIn(left(offer.expires - REFRESH_MS - Date.now())) : CONNECTION_WORDS.connecting}</span>
          <Button variant="ghost" size="icon-sm" aria-label={REACH_WORDS.newCode} disabled={fresh.busy} onClick={renew}>
            <Reload aria-hidden className={fresh.busy ? "animate-spin motion-reduce:animate-none" : undefined} />
          </Button>
        </div>
      )}
      <ErrorLine error={fresh.error} />
      <div className="flex items-center justify-between gap-2">
        {!stopped && offer?.code ? (
          <Button variant="link-blue" size="inline" onClick={() => setTyped(!typed)}>
            {typed ? REACH_WORDS.showQr : REACH_WORDS.cantScan}
          </Button>
        ) : (
          <span />
        )}
        <Button variant="secondary" onClick={close}>
          Cancel
        </Button>
      </div>
    </>
  );
}
