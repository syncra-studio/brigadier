// The setup and suggestion cards' state both apps keep: a press on its way, which locks the card until Rust's row moves
// on, and what is typed in it.
import { useEffect, useState, useSyncExternalStore } from "react";
import { cardKey } from "./cards-state";
import type { Frame } from "./client";
import type { Offer, OfferAct, OfferField } from "./offer";
import type { Item } from "./thread";
import { failure, type Runner } from "./session/run";
import { store } from "./store";

export const OFFER_WORDS = {
  notNow: "Not now",
  cancel: "Cancel",
  retry: "Retry",
  optional: "Optional",
  copyCode: "Copy code",
  copied: "Copied",
  checking: "Checking…",
  ready: "Ready",
  /** Its only step at work, or waiting on the user, with nothing more to say. */
  working: "Working on it…",
  waiting: "Waiting for you",
  /** After its title, on the composer while it's scrolled away. */
  waits: "waits for you",
  /** On the phone: a step only the computer can do. */
  onComputer: "Finish this step on your computer.",
};

/** What a button sets up: a feature of Rust's catalog, and which one of its kind. */
export type Raise = { feature: string; target?: string };

/** The card a button last put up, till its thread has brought it into view. */
const raised = store<{ session: string; id: string } | null>(null);

/** Puts up the setup card for what's missing: Rust answers `ready` when nothing is, or why it can't. */
export async function raiseOffer(run: Runner, session: string, { feature, target }: Raise) {
  const reply = await run(["offer", session, "raise", feature, ...(target ? [target] : [])]);
  if (reply.ok && reply.id) raised.set({ session, id: String(reply.id) });
  return reply;
}

/** One button's raise: pending, then the card, `onReady`, or why it couldn't. */
export function useRaise(session: string, run: Runner, words: (reply: Frame) => string = failure) {
  const [state, setState] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const raise = async (to: Raise, onReady: () => void) => {
    if (state.busy) return;
    setState({ busy: true, error: null });
    const reply = await raiseOffer(run, session, to);
    setState({ busy: false, error: reply.ok ? null : words(reply) });
    if (reply.ready) onReady();
  };
  return { ...state, raise };
}

/** Brings the card a button put up into view, once its row is here. */
// shortcut: a card already up in rows not loaded yet waits till they are; upgrade if chats that long hit it.
export function useRaised(session: string | undefined, items: readonly Item[] | undefined, show: (item: Item) => void) {
  const card = useSyncExternalStore(raised.subscribe, raised.get);
  useEffect(() => {
    const item = card?.session === session ? items?.find((each) => each.kind === "offer" && each.offer.id === card?.id) : undefined;
    if (!item) return;
    raised.set(null);
    show(item);
  });
}

type State = Offer["state"];

/** Still a card, not yet one quiet line. */
export const isCard = (state: State) => state === "open" || state === "running" || state === "failed";

/** The task can't go on until the user does something on it. */
export const offerWaits = (offer: Offer) => offer.need === "setup" && (offer.state === "running" ? offer.steps.some((step) => step.state === "waiting") : isCard(offer.state));

/** The one line under its title: what needs it, else what it does. */
export const offerLine = (offer: Offer) => offer.why || offer.explain;

/** Its steps are a list only when there are several: one alone says what its title does. */
export const listsSteps = (offer: Offer) => offer.steps.length > 1;

/** What several steps will be, in one line, before it's accepted; the one its title already says is left out. */
export const stepsAhead = (offer: Offer) => (listsSteps(offer) ? offer.steps.map((step) => step.label).filter((label) => label !== offer.title).join(" · ") : null);

/** What its one quiet line says after its title. */
export function pastWords(offer: Offer, state: State): string {
  if (state === "done") return offer.result || "Done";
  if (state === "declined") return OFFER_WORDS.notNow;
  if (state === "undone") return offer.keeps ? `Undone. ${offer.keeps}` : "Undone";
  return "No longer available";
}

/** `from`: the state it was pressed in; the row in another has answered it. */
type Press = { act: OfferAct; from: State; error?: string };
const presses = store<ReadonlyMap<string, Press>>(new Map());
function put(key: string, press: Press | undefined): void {
  const next = new Map(presses.get());
  if (press) next.set(key, press);
  else next.delete(key);
  presses.set(next);
}

/** Taken, but the row never moved: the card can be pressed again, as Rust runs an act once. */
const UNLOCK_MS = 5000;

/** What is typed in each card, kept while its row is scrolled out of view. Never a secret: that stays in its field. */
const typed = new Map<string, Record<string, string>>();

/** Each card's state with the user's Not now on it, before Rust's row says so. */
export function useOfferStates(session: string, offers: readonly Offer[]): State[] {
  const all = useSyncExternalStore(presses.subscribe, presses.get);
  return offers.map((offer) => {
    const press = all.get(cardKey(session, offer.id));
    return press?.from === offer.state && press.act === "decline" && press.error === undefined ? "declined" : offer.state;
  });
}

/** A card as it stands with the user's press on it: `busy`, the act on its way; `error`, why the last was refused. */
export function useOffer(session: string, offer: Offer, run: Runner, words: (reply: Frame) => string = failure) {
  const key = cardKey(session, offer.id);
  const held = useSyncExternalStore(presses.subscribe, () => presses.get().get(key));
  const press = held?.from === offer.state ? held : undefined;
  useEffect(() => {
    if (held && !press) put(key, undefined);
    if (!isCard(offer.state)) typed.delete(key);
  });
  const busy = press && press.error === undefined ? press.act : null;
  const send = async (act: OfferAct, fields?: Record<string, string>) => {
    const now = presses.get().get(key);
    // A second press before the first one's answer goes nowhere.
    if (now?.from === offer.state && now.error === undefined) return;
    const mine: Press = { act, from: offer.state };
    put(key, mine);
    const reply = await run(["offer", session, offer.id, act, ...(fields ? ["--fields", JSON.stringify(fields)] : [])]);
    if (presses.get().get(key) !== mine) return;
    if (!reply.ok) return put(key, { ...mine, error: words(reply) });
    setTimeout(() => presses.get().get(key) === mine && put(key, undefined), UNLOCK_MS);
  };
  // Not now folds the card at once; anything else takes Rust a moment, and says so on its button.
  return { state: busy === "decline" ? ("declined" as const) : offer.state, busy, error: press?.error ?? null, send };
}

/** The card's details as they stand: Rust's first values under what the user typed. */
export function useOfferFields(session: string, offer: Offer) {
  const key = cardKey(session, offer.id);
  const [own, setOwn] = useState(() => typed.get(key) ?? {});
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const value = (field: OfferField) => (field.type === "secret" ? (secrets[field.key] ?? "") : (own[field.key] ?? field.value));
  // Only those that apply, by the others' values.
  const asked = offer.fields.filter(({ only }) => !only || offer.fields.some((each) => each.key === only.key && only.values.includes(value(each))));
  return {
    value,
    asked,
    set(field: OfferField, next: string) {
      if (field.type === "secret") return setSecrets((was) => ({ ...was, [field.key]: next }));
      const all = { ...typed.get(key), [field.key]: next };
      typed.set(key, all);
      setOwn(all);
    },
    /** One it can't go on without is still empty. */
    missing: asked.some((field) => !field.optional && !value(field).trim()),
    all: () => Object.fromEntries(offer.fields.map((field) => [field.key, value(field)])),
  };
}
export type OfferFields = ReturnType<typeof useOfferFields>;
