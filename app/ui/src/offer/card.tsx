// Setup and suggestion cards in the thread: what each does and why, its details, what is missing, then one quiet line once it's settled.
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import type { Offer, OfferAct, OfferStep } from "../../../shared/offer";
import { failedWords, isCard, listsSteps, OFFER_WORDS as W, offerLine, offerWaits, pastWords, stepAt, stepWords, termsLink, useOffer, useOfferFields, useOfferStates } from "../../../shared/offer-state";
import type { Item } from "../../../shared/thread";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { CARD_SURFACE } from "../components/settings-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { ChevronDown, Spinner } from "../icons";
import { daemonRun } from "../session/composer";
import { KeptHold } from "../thread/kept";
import { Fields } from "./fields";
import { OfferMark } from "./look";
import { type OfferDialog, openStep, StepDialog } from "./open";
import { RaiseAction } from "./raise";
import { Code, Steps } from "./steps";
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
    <Button variant="ghost" size="xs" className="font-normal" disabled={busy || offline} aria-busy={busy} onClick={() => press("undo")}>
      {busy && <Spinner aria-hidden className="animate-spin" />}
      {offer.undo}
    </Button>
  );
  return (
    <div className={cx(boxed && "px-4 py-1.5")}>
      <div className="flex min-h-control-xs min-w-0 items-center gap-2.5 text-label text-quiet-foreground">
        <OfferMark offer={offer} small />
        <span className={cx("min-w-0 truncate", boxed && "flex-1")} title={`${offer.title} · ${words}`}>
          {offer.title} · {words}
        </span>
        {offer.state === "done" && offer.next && (
          <span className="shrink-0 text-xs">
            <RaiseAction to={{ feature: offer.next.feature }}>{offer.next.label}</RaiseAction>
          </span>
        )}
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
      <ErrorLine error={error} className="ps-7.5" />
    </div>
  );
}

function Card({ onDialog, ...live }: Live & { onDialog: (name: OfferDialog | null) => void }) {
  const { session, offer, busy, error, offline, press } = live;
  const [opened, setOpened] = useState(false);
  if (offer.state === "open") return <OpenForm {...live} />;
  const failed = offer.state === "failed";
  const at = stepAt(offer);
  const main = at?.state === "waiting" ? at : undefined;
  const locked = offline || busy !== null;
  const open = (to: NonNullable<OfferStep["open"]>) => onDialog(openStep(to, session));
  return (
    <Row
      offer={offer}
      error={error ?? (failed ? failedWords(offer) : null)}
      line={failed ? null : <span className={cx(!main && "shimmer")}>{stepWords(offer)}</span>}
      opened={opened}
      onOpened={setOpened}
      more={listsSteps(offer) && <More label={W.steps} />}
      buttons={
        <>
          {main?.code && <Code code={main.code} />}
          <Quiet {...live} act={failed ? "decline" : "cancel"} words={failed ? W.notNow : W.cancel} />
          {failed && (
            <Button size="xs" disabled={locked} aria-busy={busy === "retry"} onClick={() => press("retry")}>
              {busy === "retry" && <Spinner aria-hidden className="animate-spin" />}
              {W.retry}
            </Button>
          )}
          {main?.open && (
            <Button size="xs" disabled={locked} onClick={() => open(main.open!)}>
              {main.open.label}
            </Button>
          )}
        </>
      }
    >
      <Steps steps={offer.steps} main={main} disabled={locked} onOpen={open} />
    </Row>
  );
}

/**
 * One slim row: its badge, its title, its reason muted on the same line and cut there, its buttons at the end. In a
 * narrow thread the reason wraps under the title. `more`, the press that shows `children` under it.
 */
function Row({ offer, line, error, terms, opened, onOpened, more, buttons, children }: { offer: Offer; line: ReactNode; error?: string | null; terms?: ReactNode; opened: boolean; onOpened: (opened: boolean) => void; more: ReactNode; buttons: ReactNode; children: ReactNode }) {
  return (
    <Collapsible open={opened} onOpenChange={onOpened}>
      <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 px-4 py-1.5 @card-narrow:flex-nowrap">
        <OfferMark offer={offer} small />
        <div className="flex min-w-40 flex-1 flex-col gap-x-2 @card-narrow:flex-row @card-narrow:items-baseline">
          <span className="min-w-0 text-label font-medium wrap-anywhere @card-narrow:truncate">{offer.title}</span>
          <div className="min-w-0 text-xs text-quiet-foreground @card-narrow:flex-1 @card-narrow:truncate" title={error ? undefined : [offerLine(offer), offer.why && offer.explain].filter(Boolean).join("\n")}>
            {error ? <ErrorLine error={error} actions={null} /> : line}
          </div>
          {terms}
        </div>
        <div className="ms-auto flex shrink-0 items-center gap-1">
          {more}
          {buttons}
        </div>
      </div>
      {more && (
        <CollapsibleContent>
          <div className="ps-11.5 pe-4 pt-1 pb-3">{children}</div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

/** Shows and hides what's under a card's row; `words`, what it comes to. */
const More = ({ label, words }: { label: string; words?: string }) => (
  <CollapsibleTrigger
    render={
      <Button variant="ghost" size="xs" aria-label={words ? `${label}: ${words}` : label} className="group/more min-w-0 font-normal text-muted-foreground">
        {words && <span className="max-w-48 truncate">{words}</span>}
        <ChevronDown aria-hidden className="transition-transform group-data-panel-open/more:rotate-180" />
      </Button>
    }
  />
);

/** The way out, as quiet as a button gets. */
const Quiet = ({ busy, offline, press, act, words }: Live & { act: OfferAct; words: string }) => (
  <Button variant="ghost" size="xs" className="font-normal text-quiet-foreground" disabled={busy !== null || offline} aria-busy={busy === act} onClick={() => press(act)}>
    {words}
  </Button>
);

/** Its details behind one press, and the accept, on Enter from any of them. Its secrets go with it once it's accepted. */
function OpenForm(live: Live) {
  const { session, offer, busy, error, offline, press } = live;
  const fields = useOfferFields(session, offer);
  const [opened, setOpened] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const asks = offer.fields.length > 0;
  const locked = busy !== null || offline;
  const terms = offer.terms ? termsLink(offer.terms) : null;
  return (
    <form
      ref={form}
      onSubmit={(event) => {
        event.preventDefault();
        if (!fields.missing) return press("accept", fields.all());
        // What it can't go on without is asked for now.
        flushSync(() => setOpened(true));
        [...form.current!.querySelectorAll<HTMLInputElement>("input, textarea")].find((input) => !input.value)?.focus();
      }}
    >
      <Row
        offer={offer}
        line={offerLine(offer)}
        error={error ?? offer.error}
        terms={
          terms && (
            <a href={terms.url} className="shrink-0 text-xs text-link hover:underline">
              {terms.words}
            </a>
          )
        }
        opened={opened}
        onOpened={setOpened}
        more={asks && <More label={W.details} words={fields.summary} />}
        buttons={
          <>
            <Quiet {...live} act="decline" words={W.notNow} />
            <Button type="submit" size="xs" disabled={locked || (opened && fields.missing)} aria-busy={busy === "accept"}>
              {busy === "accept" && <Spinner aria-hidden className="animate-spin" />}
              {offer.accept}
            </Button>
          </>
        }
      >
        <Fields of={fields} disabled={locked} />
      </Row>
    </form>
  );
}
