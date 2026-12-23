// A setup or suggestion card in the thread: why it helps, its details, what is missing, then one quiet line once it's settled.
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";

import type { Offer, OfferAct, OfferStep } from "../../../shared/offer";
import { isCard, OFFER_WORDS as W, offerWaits, pastWords, useOffer, useOfferFields } from "../../../shared/offer-state";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent } from "../components/collapsible";
import { ErrorLine } from "../components/error-line";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { Spinner } from "../icons";
import { offerIcon } from "../icons/offer";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { Fields } from "./fields";
import { type OfferDialog, openStep, StepDialog } from "./open";
import { Steps } from "./steps";
import { useInView } from "./waiting";

type Press = (act: OfferAct, fields?: Record<string, string>) => void;
type Live = { session: string; offer: Offer; busy: OfferAct | null; error: string | null; offline: boolean; press: Press };

export function OfferRow({ item: { offer } }: { item: Extract<Item, { kind: "offer" }> }) {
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
    <div ref={box} role="group" aria-label={offer.title} tabIndex={-1} data-slot="offer" data-state={state} className="@container min-w-0 outline-none">
      {!live && <Past offer={offer} words={pastWords(offer, state)} busy={busy !== null} error={error} offline={offline} press={press} />}
      <Collapsible open={live}>
        {/* Folding away, it stays locked: it's settled. */}
        <CollapsibleContent>{last && <Card session={session} offer={last} busy={busy} error={error} offline={offline || !live} press={press} onDialog={show} />}</CollapsibleContent>
      </Collapsible>
      <StepDialog name={dialog} onClose={() => setDialog(null)} />
    </div>
  );
}

/** Settled: one quiet line, with the way back while Rust has one. */
function Past({ offer, words, busy, error, offline, press }: { offer: Offer; words: string; busy: boolean; error: string | null; offline: boolean; press: Press }) {
  const Icon = offerIcon(offer.feature);
  const undo = offer.state === "done" && offer.undo && (
    <Button variant="ghost" size="xs" disabled={busy || offline} aria-busy={busy} onClick={() => press("undo")}>
      {busy && <Spinner aria-hidden className="animate-spin" />}
      {offer.undo}
    </Button>
  );
  return (
    <>
      <div className="flex min-h-control-xs min-w-0 items-center gap-2 text-sm text-muted-foreground">
        <Icon aria-hidden className="size-icon-sm shrink-0" />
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
      </div>
      <ErrorLine error={error} className="ps-6" />
    </>
  );
}

function Card({ onDialog, ...live }: Live & { onDialog: (name: OfferDialog | null) => void }) {
  const { session, offer, busy, offline } = live;
  const Icon = offerIcon(offer.feature);
  const main = offer.state === "running" ? offer.steps.find((step) => step.state === "waiting" && step.open) : undefined;
  const open = (to: NonNullable<OfferStep["open"]>) => onDialog(openStep(to, session));
  return (
    <div className="flex min-w-0 flex-col gap-3 rounded-settings border border-divider bg-fill-faint p-4">
      <div className="flex min-w-0 gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-icon-button bg-fill-subtle svg:size-icon-md">
          <Icon aria-hidden />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="text-sm font-medium break-words">{offer.title}</div>
          <p className="text-sm break-words text-muted-foreground">{offer.why}</p>
        </div>
      </div>
      {offer.state === "open" ? (
        <OpenForm {...live} />
      ) : (
        <>
          <Steps steps={offer.steps} main={main} disabled={offline || busy !== null} onOpen={open} />
          {offer.state === "failed" ? <Failed {...live} /> : <Running {...live} main={main?.open} onOpen={open} />}
        </>
      )}
    </div>
  );
}

/** The card's foot: a quiet line or what went wrong, then its buttons at the end. */
function Foot({ words, error, children }: { words?: string | null; error?: string | null; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-end gap-x-3 gap-y-2">
      {error ? <ErrorLine error={error} className="min-w-48 flex-1 break-words" /> : words && <p className="min-w-48 flex-1 text-xs break-words text-quiet-foreground">{words}</p>}
      <div className="flex shrink-0 items-center gap-2">{children}</div>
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
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        press("accept", fields.all());
      }}
    >
      {offer.fields.length > 0 && <Fields fields={offer.fields} of={fields} disabled={busy !== null || offline} />}
      <Steps steps={offer.steps} disabled onOpen={() => {}} />
      <Foot words={offer.explain} error={error ?? offer.error}>
        <NotNow {...live} />
        <Button type="submit" size="sm" disabled={busy !== null || offline || fields.missing} aria-busy={busy === "accept"}>
          {busy === "accept" && <Spinner aria-hidden className="animate-spin" />}
          {offer.accept}
        </Button>
      </Foot>
    </form>
  );
}

function Running({ busy, error, offline, press, main, onOpen }: Live & { main: OfferStep["open"]; onOpen: (open: NonNullable<OfferStep["open"]>) => void }) {
  return (
    <Foot error={error}>
      <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy !== null || offline} aria-busy={busy === "cancel"} onClick={() => press("cancel")}>
        {busy === "cancel" && <Spinner aria-hidden className="animate-spin" />}
        {W.cancel}
      </Button>
      {main && (
        <Button size="sm" disabled={busy !== null || offline} onClick={() => onOpen(main)}>
          {main.label}
        </Button>
      )}
    </Foot>
  );
}

function Failed(live: Live) {
  const { offer, busy, error, offline, press } = live;
  // The step that failed says why itself.
  const why = offer.steps.some((step) => step.state === "failed" && step.detail) ? null : offer.error;
  return (
    <Foot error={error ?? why}>
      <NotNow {...live} />
      <Button size="sm" disabled={busy !== null || offline} aria-busy={busy === "retry"} onClick={() => press("retry")}>
        {busy === "retry" && <Spinner aria-hidden className="animate-spin" />}
        {W.retry}
      </Button>
    </Foot>
  );
}
