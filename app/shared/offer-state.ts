// The setup and suggestion cards' state both apps keep: a press on its way, which locks the card until Rust's row moves
// on, and what is typed in it.
import { useEffect, useState, useSyncExternalStore } from "react";
import { cardKey } from "./cards-state";
import type { Frame } from "./client";
import type { Offer, OfferAct, OfferField, OfferStep } from "./offer";
import { whenWords } from "./scheduled";
import type { Item } from "./thread";
import { failure, type Runner } from "./session/run";
import { store } from "./store";

export const OFFER_WORDS = {
  notNow: "Not now",
  cancel: "Cancel",
  retry: "Retry",
  /** Opens its details, or its steps. */
  details: "Details",
  steps: "Steps",
  optional: "Optional",
  /** A run once, with no day for it yet. */
  pickDate: "Pick a date",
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

/** What a button sets up: a feature of Rust's catalog, and which one of its kind. `accept` starts it on that press. */
export type Raise = { feature: string; target?: string; accept?: boolean };

/** The card a button last put up, till its thread has brought it into view. */
const raised = store<{ session: string; id: string } | null>(null);
/** Cards started directly by a raise press, so their first waiting step opens without a second click. */
const autoOpen = new Set<string>();

export function takeAutoOpen(session: string, id: string): boolean {
  const key = cardKey(session, id);
  if (!autoOpen.has(key)) return false;
  autoOpen.delete(key);
  return true;
}

export function clearAutoOpen(session: string, id: string): void {
  autoOpen.delete(cardKey(session, id));
}

/** Whether a waiting step should open its dialog or page right away after the user's press. */
export function shouldAutoOpen(step: OfferStep | undefined): boolean {
  if (step?.state !== "waiting" || !step.open) return false;
  if (step.open.kind === "dialog") return true;
  // Forge CLIs (gh / glab) open their own browser page when a device code is shown; other URL steps wait for us.
  return step.open.kind === "url" && !(Boolean(step.code) && (step.id === "github" || step.id === "gitlab"));
}

/** Puts up the setup card for what's missing: Rust answers `ready` when nothing is, or why it can't. */
export async function raiseOffer(run: Runner, session: string, { feature, target, accept }: Raise) {
  const args = ["offer", session, "raise", feature, ...(target ? [target] : []), ...(accept ? ["--accept"] : [])];
  const reply = await run(args);
  if (reply.ok && reply.id) {
    const id = String(reply.id);
    if (accept) autoOpen.add(cardKey(session, id));
    raised.set({ session, id });
  }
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

/** The step it is at: the one at work, waiting on the user or failed, else the next. */
export const stepAt = (offer: Offer) => offer.steps.find((step) => step.state !== "done" && step.state !== "todo") ?? offer.steps.find((step) => step.state === "todo");

/** Its quiet button while it runs or failed: a card only waiting on the user goes in one press, never back to its first buttons. */
export const quietAct = (offer: Offer): "decline" | "cancel" => (offer.state === "failed" || (!listsSteps(offer) && stepAt(offer)?.state === "waiting") ? "decline" : "cancel");

/** Its line while it runs: "Allow Accessibility, 3 of 4", or what its only step is at, never the title again. */
export function stepWords(offer: Offer): string {
  const step = stepAt(offer);
  if (!step) return OFFER_WORDS.working;
  const share = step.state === "running" && step.progress != null ? ` · ${Math.round(Math.min(1, Math.max(0, step.progress)) * 100)}%` : "";
  if (listsSteps(offer)) return `${step.label}, ${offer.steps.indexOf(step) + 1} of ${offer.steps.length}${share}`;
  return (step.detail || (step.label !== offer.title ? step.label : step.state === "waiting" ? OFFER_WORDS.waiting : OFFER_WORDS.working)) + share;
}

/** Why it failed: its step's own reason, else the card's. */
export const failedWords = (offer: Offer) => offer.steps.find((step) => step.state === "failed")?.detail || offer.error;

/** What accepting agrees to, as a link's words and its page. */
export function termsLink(terms: string): { words: string; url: string } | null {
  const [, words, url] = /^(.*?):? (https:\/\/\S+)$/.exec(terms) ?? [];
  return words && url ? { words, url } : null;
}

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

/** What its details come to, in one line: "Weekdays at 09:00", "While agents work". */
function summary(asked: OfferField[], value: (field: OfferField) => string): string {
  const at = (key: string) => asked.filter((field) => field.key === key).map(value)[0] ?? "";
  const time = at("time");
  const kind = at("repeat");
  if (kind === "hourly") return whenWords({ kind, minute: Number(at("minute")) });
  if (kind === "daily" || kind === "weekdays") return whenWords({ kind, time });
  if (kind === "weekly") return whenWords({ kind, days: at("days").split(",").filter(Boolean).map(Number), time });
  if (kind === "monthly") return whenWords({ kind, day: Number(at("day")), time });
  const once = kind === "once" ? new Date(`${at("date")}T${time}`).getTime() : NaN;
  if (!Number.isNaN(once)) return whenWords({ kind: "once", at: once });
  if (kind === "once") return OFFER_WORDS.pickDate;
  return asked
    .filter((field) => field.type === "text" || field.type === "choice")
    .map((field) => field.options?.find((option) => option.value === value(field))?.label ?? value(field).trim())
    .filter(Boolean)
    .join(" · ");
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
    summary: summary(asked, value),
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
