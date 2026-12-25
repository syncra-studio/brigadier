// Setup and suggestion cards in the thread: what each does and why, its details, what is missing, then one quiet line once it's settled.
import { Progress } from "@base-ui/react/progress";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { maskEmails } from "../../../shared/accounts";
import type { Offer, OfferAct, OfferStep } from "../../../shared/offer";
import { clearAutoOpen, failedWords, isCard, listsSteps, OFFER_WORDS as W, offerLine, offerWaits, pastWords, quietAct, shouldAutoOpen, stepAt, stepWords, takeAutoOpen, termsLink, useOffer, useOfferFields, useOfferStates } from "../../../shared/offer-state";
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
  const states = useOfferStates(session, items.map((item) => item.offer));
  const boxed = states.some(isCard);
  // One alone is as wide as its words need. Several, or one at work, whose words change as it goes, share one width.
  const fits = !boxed || (states.length === 1 && states[0] === "open");
  const box = useRef<HTMLDivElement>(null);
  const held = useRef<Animation>(null);
  // Opened or accepted, it stays as wide as it was, so nothing jumps under the pointer as its words change.
  const hold = (on = true) => {
    if (!on) return held.current?.cancel();
    const width = `${box.current!.offsetWidth}px`;
    held.current?.cancel();
    if (fits) held.current = box.current!.animate({ width: [width, width], maxWidth: ["100%", "100%"] }, { duration: 0, fill: "forwards" });
  };
  useEffect(() => {
    if (!boxed || states.length > 1) held.current?.cancel();
  }, [boxed, states.length]);
  return (
    <div data-slot="offers" className="@container min-w-0">
      <div ref={box} className={cx("flex flex-col", fits ? "w-fit max-w-full" : "w-full max-w-card-one-row", boxed && CARD_SURFACE, boxed && "settings-rows")}>
        {items.map((item) => (
          <OfferCard key={item.id} offer={item.offer} boxed={boxed} onHold={hold} />
        ))}
      </div>
    </div>
  );
}

function OfferCard({ offer, boxed, onHold }: { offer: Offer; boxed: boolean; onHold: (on?: boolean) => void }) {
  const thread = useContext(SessionOfThread);
  const hold = useContext(KeptHold);
  const session = thread?.id ?? "";
  const { state, busy, error, send } = useOffer(session, offer, daemonRun);
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const accepted = useRef(false);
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
    if (act === "accept") onHold();
    pressed.current = true;
    accepted.current = act === "accept" || act === "retry";
    void send(act, fields);
  };
  // Held here, as a row the chat moves out of view closes its dialog with it.
  const show = (name: OfferDialog | null) => {
    hold();
    setDialog(name);
  };
  // The user's press already asked to go on: open its waiting dialog or page once, never a second button for the same thing.
  const at = state === "running" ? stepAt(offer) : undefined;
  useEffect(() => {
    if (state !== "running") {
      if (!isCard(state)) {
        accepted.current = false;
        clearAutoOpen(session, offer.id);
      }
      return;
    }
    if (!shouldAutoOpen(at)) return;
    if (!accepted.current && !takeAutoOpen(session, offer.id)) return;
    accepted.current = false;
    show(openStep(at!.open!, session));
  });
  const offline = !!thread?.offline;
  const live = isCard(state);
  return (
    <div ref={box} role="group" aria-label={offer.title} tabIndex={-1} data-slot="offer" data-state={state} className="min-w-0 outline-none">
      {!live && <Past boxed={boxed} offer={offer} words={pastWords(offer, state)} busy={busy !== null} error={error} offline={offline} press={press} />}
      <Collapsible open={live}>
        {/* Folding away, it stays locked: it's settled. */}
        <CollapsibleContent>{last && <Card session={session} offer={last} busy={busy} error={error} offline={offline || !live} press={press} onDialog={show} onHold={onHold} />}</CollapsibleContent>
      </Collapsible>
      <StepDialog name={dialog} onClose={() => setDialog(null)} />
    </div>
  );
}

/** Settled: one quiet line, with the way back while Rust has one. */
function Past({ offer, boxed, words, busy, error, offline, press }: { offer: Offer; boxed: boolean; words: string; busy: boolean; error: string | null; offline: boolean; press: Press }) {
  const undo = offer.state === "done" && offer.undo && (
    <Button variant="ghost" size="sm" className="text-muted-foreground" disabled={busy || offline} aria-busy={busy} onClick={() => press("undo")}>
      {busy && <Spinner aria-hidden className="animate-spin" />}
      {offer.undo}
    </Button>
  );
  return (
    <div className={boxed ? "px-4 py-1.5" : "py-0.5"}>
      <div className={cx("flex min-h-control-sm min-w-0 items-center text-label text-quiet-foreground", boxed ? "gap-3" : "gap-2.5")}>
        {/* In the box, its words start where the other rows' do. */}
        <span className={cx("flex shrink-0 justify-center", boxed && "w-9")}>
          <OfferMark offer={offer} small />
        </span>
        <span className={cx("min-w-0 wrap-anywhere", boxed && "flex-1")}>
          {offer.title} · {words}
          {offer.state === "done" && offer.next && (
            <span className="ps-2.5">
              <RaiseAction to={{ feature: offer.next.feature }}>{offer.next.label}</RaiseAction>
            </span>
          )}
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
      <ErrorLine error={error} className={boxed ? "ps-12" : "ps-7.5"} />
    </div>
  );
}

function Card({ onDialog, onHold, ...live }: Live & { onDialog: (name: OfferDialog | null) => void; onHold: (on: boolean) => void }) {
  const { session, offer, busy, error, offline, press } = live;
  const [opened, setOpened] = useState(false);
  if (offer.state === "open") return <OpenForm {...live} onHold={onHold} />;
  const failed = offer.state === "failed";
  const at = stepAt(offer);
  const main = at?.state === "waiting" ? at : undefined;
  const quiet = quietAct(offer);
  const locked = offline || busy !== null;
  const open = (to: NonNullable<OfferStep["open"]>) => onDialog(openStep(to, session));
  return (
    <Row
      offer={offer}
      error={error ?? (failed ? failedWords(offer) : null)}
      line={!failed && <Working offer={offer} step={at} />}
      opened={opened}
      onOpened={setOpened}
      more={listsSteps(offer) && <More label={W.steps} />}
      code={main?.code && <Code code={main.code} />}
      buttons={
        <>
          <Quiet {...live} act={quiet} words={quiet === "decline" ? W.notNow : W.cancel} />
          {failed && (
            <Button disabled={locked} aria-busy={busy === "retry"} onClick={() => press("retry")}>
              {busy === "retry" && <Spinner aria-hidden className="animate-spin" />}
              {W.retry}
            </Button>
          )}
          {main?.open && (
            <Button disabled={locked} onClick={() => open(main.open!)}>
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

/** What it's at, over a bar when its share is known. */
function Working({ offer, step }: { offer: Offer; step: OfferStep | undefined }) {
  if (step?.state !== "running" || step.progress == null) return <span className={cx(step?.state !== "waiting" && "shimmer")}>{stepWords(offer)}</span>;
  // The share stands at the line's end, so the words go without it.
  const words = stepWords({ ...offer, steps: offer.steps.map((each) => ({ ...each, progress: null })) });
  return (
    // Each step gets a bar of its own, so none slides back from the last one's end.
    <Progress.Root key={step.id} value={Math.round(Math.min(1, Math.max(0, step.progress)) * 100)} aria-label={words}>
      <span className="flex gap-4">
        <span className="min-w-0 flex-1">{words}</span>
        <Progress.Value className="tabular-nums" />
      </span>
      <Progress.Track className="mt-2 mb-1 block h-0.5 overflow-hidden rounded-capsule bg-fill-hover">
        {/* Base UI sets the bar's width. */}
        <Progress.Indicator className="block h-full rounded-capsule bg-progress motion-safe:transition-width" />
      </Progress.Track>
    </Progress.Root>
  );
}

/**
 * One row, as Settings': its tile beside two lines, its title over its reason, and its buttons at the end; with no room
 * there they go under it. `more`, the press beside the title that shows `children` under it all.
 */
function Row({ offer, line, error, terms, opened, onOpened, more, code, buttons, children }: { offer: Offer; line: ReactNode; error?: string | null; terms?: ReactNode; opened: boolean; onOpened: (opened: boolean) => void; more: ReactNode; code?: ReactNode; buttons: ReactNode; children: ReactNode }) {
  return (
    <Collapsible open={opened} onOpenChange={onOpened}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-1 px-4 py-3">
        <span className="flex h-11 items-center">
          <OfferMark offer={offer} />
        </span>
        <div className="flex min-h-11 min-w-48 flex-1 flex-col justify-center gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-base font-medium wrap-anywhere">{offer.title}</span>
            {code}
            {more}
          </div>
          <div className="min-w-0 text-label text-pretty wrap-anywhere text-muted-foreground empty:hidden">
            {error ? (
              <p role="alert" className="text-destructive">
                {maskEmails(error)}
              </p>
            ) : (
              line
            )}
          </div>
          {terms}
        </div>
        {/* As tall as the two lines; under them, that height is no extra room below. */}
        <div className="ms-auto -mb-1.5 flex h-11 shrink-0 items-center gap-1.5 ps-3">{buttons}</div>
      </div>
      {more && (
        // It takes the box's width and asks for none, so the box stays as it was.
        <CollapsibleContent className="w-0 min-w-full">
          <div className="px-4 pb-4 @card-narrow:ps-16">{children}</div>
        </CollapsibleContent>
      )}
    </Collapsible>
  );
}

/** Shows and hides what's under a card's row; `words`, what it comes to. */
function More({ label, words = "" }: { label: string; words?: string }) {
  return (
    <CollapsibleTrigger
      render={
        <Button variant="soft" size={null} aria-label={words ? `${label}: ${words}` : label} className="group/more inline-flex min-h-control-xs max-w-full gap-1 rounded-capsule py-0.5 ps-2.5 pe-2 text-label transition-all motion-safe:active:scale-press-button">
          <span className="min-w-0 text-start whitespace-normal wrap-anywhere">{words || label}</span>
          <ChevronDown aria-hidden className="size-icon-xs shrink-0 text-muted-foreground transition-transform group-data-panel-open/more:rotate-180" />
        </Button>
      }
    />
  );
}

/** The way out, as quiet as a button gets. */
const Quiet = ({ busy, offline, press, act, words }: Live & { act: OfferAct; words: string }) => (
  <Button variant="ghost" className="text-muted-foreground" disabled={busy !== null || offline} aria-busy={busy === act} onClick={() => press(act)}>
    {words}
  </Button>
);

/** Its details behind one press, and the accept, on Enter from any of them. Its secrets go with it once it's accepted. */
function OpenForm({ onHold, ...live }: Live & { onHold: (on: boolean) => void }) {
  const { session, offer, busy, error, offline, press } = live;
  const fields = useOfferFields(session, offer);
  const [opened, setOpened] = useState(() => fields.missing);
  const show = (next: boolean) => {
    onHold(next);
    setOpened(next);
  };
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
        flushSync(() => show(true));
        [...form.current!.querySelectorAll<HTMLInputElement>("input, textarea")].find((input) => !input.value)?.focus();
      }}
    >
      <Row
        offer={offer}
        line={offerLine(offer)}
        error={error ?? offer.error}
        terms={
          terms && (
            <a href={terms.url} className="mt-0.5 self-start text-label text-link hover:underline">
              {terms.words}
            </a>
          )
        }
        opened={opened}
        onOpened={show}
        more={asks && <More label={W.details} words={fields.summary} />}
        buttons={
          <>
            <Quiet {...live} act="decline" words={W.notNow} />
            <Button type="submit" disabled={locked || (opened && fields.missing)} aria-busy={busy === "accept"}>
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
