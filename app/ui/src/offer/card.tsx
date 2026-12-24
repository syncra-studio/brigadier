// Setup and suggestion cards in the thread: what each does and why, its details, what is missing, then one quiet line once it's settled.
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";

import type { Offer, OfferAct, OfferStep } from "../../../shared/offer";
import { isCard, listsSteps, OFFER_WORDS as W, offerLine, offerWaits, pastWords, stepsAhead, useOffer, useOfferFields, useOfferStates } from "../../../shared/offer-state";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent } from "../components/collapsible";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { CARD_SURFACE, RowText } from "../components/settings-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Spinner } from "../icons";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { Fields } from "./fields";
import { OfferMark } from "./look";
import { type OfferDialog, openStep, StepDialog } from "./open";
import { RaiseAction } from "./raise";
import { Steps, StepNow } from "./steps";
import { useInView } from "./waiting";

type Press = (act: OfferAct, fields?: Record<string, string>) => void;
type Live = { session: string; offer: Offer; busy: OfferAct | null; error: string | null; offline: boolean; press: Press };

/** The cards put up one after another, in one box as Settings' rows; once all are settled, plain lines. */
export function OfferRow({ items }: { items: Extract<Item, { kind: "offer" }>[] }) {
  const session = useContext(SessionOfThread)?.id ?? "";
  const boxed = useOfferStates(session, items.map((item) => item.offer)).some(isCard);
  return (
    <div data-slot="offers" className={cx("@container flex min-w-0 flex-col", boxed && CARD_SURFACE, boxed && "settings-rows")}>
      {items.map((item) => (
        <OfferCard key={item.id} offer={item.offer} boxed={boxed} />
      ))}
    </div>
  );
}

function OfferCard({ offer, boxed }: { offer: Offer; boxed: boolean }) {
  const thread = useContext(SessionOfThread);
  const hold = useContext(KeptHold);
  const session = thread?.id ?? "";
  const { state, busy, error, send } = useOffer(session, offer, daemonRun);
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const [dialog, setDialog] = useState<OfferDialog | null>(null);
  // As it last stood, so it folds away as it was.
  const [last, setLast] = useState<Offer | null>(null);
  if (isCard(offer.state) && last !== offer) setLast(offer);
  useInView(box, offer.id, offerWaits(offer) && isCard(state));
  // The button pressed is gone with its state: Tab goes on from the card, not from the window's top.
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    pressed.current = false;
  }, [state]);
  const press: Press = (act, fields) => {
    hold();
    pressed.current = true;
    void send(act, fields);
  };
  // Held here, as a row the chat moves out of view closes its dialog with it.
  const show = (name: OfferDialog | null) => {
    hold();
    setDialog(name);
  };
  const offline = !!thread?.offline;
  const live = isCard(state);
  return (
    <div ref={box} role="group" aria-label={offer.title} tabIndex={-1} data-slot="offer" data-state={state} className="min-w-0 outline-none">
      {!live && <Past boxed={boxed} offer={offer} words={pastWords(offer, state)} busy={busy !== null} error={error} offline={offline} press={press} />}
      <Collapsible open={live}>
        {/* Folding away, it stays locked: it's settled. */}
        <CollapsibleContent>{last && <Card session={session} offer={last} busy={busy} error={error} offline={offline || !live} press={press} onDialog={show} />}</CollapsibleContent>
      </Collapsible>
      <StepDialog name={dialog} onClose={() => setDialog(null)} />
    </div>
  );
}

/** Settled: one quiet line, with the way back while Rust has one. */
function Past({ offer, boxed, words, busy, error, offline, press }: { offer: Offer; boxed: boolean; words: string; busy: boolean; error: string | null; offline: boolean; press: Press }) {
  const undo = offer.state === "done" && offer.undo && (
    <Button variant="ghost" size="xs" disabled={busy || offline} aria-busy={busy} onClick={() => press("undo")}>
      {busy && <Spinner aria-hidden className="animate-spin" />}
      {offer.undo}
    </Button>
  );
  return (
    <div className={cx(boxed && "px-4 py-2.5")}>
      <div className="flex min-h-control-xs min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <OfferMark offer={offer} small />
        <span className="min-w-0 truncate" title={`${offer.title} · ${words}`}>
          {offer.title} · {words}
        </span>
        {undo &&
          (offer.keeps ? (
            <Tooltip>
              <TooltipTrigger render={undo} />
              <TooltipContent>{offer.keeps}</TooltipContent>
            </Tooltip>
          ) : (
            undo
          ))}
        {offer.state === "done" && offer.next && (
          <span className="shrink-0">
            <RaiseAction to={{ feature: offer.next.feature }}>{offer.next.label}</RaiseAction>
          </span>
        )}
      </div>
      <ErrorLine error={error} className="ps-7" />
    </div>
  );
}

function Card({ onDialog, ...live }: Live & { onDialog: (name: OfferDialog | null) => void }) {
  const { session, offer, busy, offline } = live;
  const main = offer.state === "running" ? offer.steps.find((step) => step.state === "waiting" && step.open) : undefined;
  const open = (to: NonNullable<OfferStep["open"]>) => onDialog(openStep(to, session));
  if (offer.state === "open") return <OpenForm {...live} />;
  const steps = listsSteps(offer);
  const failed = offer.state === "failed";
  // The step that failed says why itself.
  const why = failed && !(steps && offer.steps.some((step) => step.state === "failed" && step.detail)) ? (offer.steps.find((step) => step.state === "failed")?.detail ?? offer.error) : null;
  return (
    <Layout
      offer={offer}
      error={live.error ?? why}
      line={!steps && !failed && offer.steps[0] && <StepNow step={offer.steps[0]} title={offer.title} />}
      buttons={failed ? <Failed {...live} /> : <Running {...live} main={main?.open} onOpen={open} />}
    >
      {steps && <Steps steps={offer.steps} main={main} disabled={offline || busy !== null} onOpen={open} />}
    </Layout>
  );
}

/**
 * One row, as Settings': its tile, its title over one line, its buttons at the end, or under it all where `children`
 * come between. `line` or `error` takes the line's place.
 */
function Layout({ offer, line, error, note, buttons, children }: { offer: Offer; line?: ReactNode; error?: string | null; note?: ReactNode; buttons: ReactNode; children?: ReactNode }) {
  const foot = Boolean(children);
  const end = <div className="ms-auto flex shrink-0 items-center gap-2">{buttons}</div>;
  return (
    <div className="flex min-w-0 gap-3 px-4 py-3">
      <OfferMark offer={offer} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-4 gap-y-2.5">
          <div className="flex min-w-48 flex-1 flex-col gap-1">
            <RowText title={offer.title} line={(!foot && error && <ErrorLine error={error} />) || line || offerLine(offer)} className="wrap-anywhere" />
            {!foot && note && <p className="text-xs wrap-anywhere text-quiet-foreground">{note}</p>}
          </div>
          {!foot && end}
        </div>
        {children}
        {foot && (
          <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2.5">
            {(error || note) && <div className="min-w-48 flex-1 text-xs wrap-anywhere text-quiet-foreground">{error ? <ErrorLine error={error} /> : note}</div>}
            {end}
          </div>
        )}
      </div>
    </div>
  );
}

const NotNow = ({ busy, offline, press }: Live) => (
  <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy !== null || offline} onClick={() => press("decline")}>
    {W.notNow}
  </Button>
);

/** Its details to change, and the accept, on Enter from any of them. Its secrets go with it once it's accepted. */
function OpenForm(live: Live) {
  const { session, offer, busy, error, offline, press } = live;
  const fields = useOfferFields(session, offer);
  const asks = offer.fields.length > 0;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        press("accept", fields.all());
      }}
    >
      <Layout
        offer={offer}
        error={error ?? offer.error}
        note={offer.terms ? <Terms words={offer.terms} /> : asks ? offer.why && offer.explain : stepsAhead(offer)}
        buttons={
          <>
            <NotNow {...live} />
            <Button type="submit" size="sm" disabled={busy !== null || offline || fields.missing} aria-busy={busy === "accept"}>
              {busy === "accept" && <Spinner aria-hidden className="animate-spin" />}
              {offer.accept}
            </Button>
          </>
        }
      >
        {asks && <Fields of={fields} disabled={busy !== null || offline} />}
      </Layout>
    </form>
  );
}

/** What accepting agrees to, its page a link. */
const Terms = ({ words }: { words: string }) =>
  words.split(/(https:\/\/\S+)/).map((part) =>
    part.startsWith("https://") ? (
      <a key={part} href={part} className="text-link hover:underline">
        {part}
      </a>
    ) : (
      part
    ),
  );

function Running({ busy, offline, press, main, onOpen }: Live & { main: OfferStep["open"]; onOpen: (open: NonNullable<OfferStep["open"]>) => void }) {
  return (
    <>
      <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy !== null || offline} aria-busy={busy === "cancel"} onClick={() => press("cancel")}>
        {busy === "cancel" && <Spinner aria-hidden className="animate-spin" />}
        {W.cancel}
      </Button>
      {main && (
        <Button size="sm" disabled={busy !== null || offline} onClick={() => onOpen(main)}>
          {main.label}
        </Button>
      )}
    </>
  );
}

const Failed = (live: Live) => (
  <>
    <NotNow {...live} />
    <Button size="sm" disabled={live.busy !== null || live.offline} aria-busy={live.busy === "retry"} onClick={() => live.press("retry")}>
      {live.busy === "retry" && <Spinner aria-hidden className="animate-spin" />}
      {W.retry}
    </Button>
  </>
);
