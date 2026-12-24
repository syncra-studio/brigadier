// The way back to a setup card that waits on the user, on the composer's rail while the card itself is scrolled away.
import { type RefObject, useEffect, useState, useSyncExternalStore } from "react";

import { OFFER_WORDS as W, offerWaits, useRaised } from "../../../shared/offer-state";
import { store } from "../../../shared/store";
import { WaitingRow } from "../components/composer/rail";
import { showRow } from "../thread/place";
import type { Source } from "../thread/thread";
import { OfferMark } from "./look";

/** The cards in view now, by offer. */
const inView = store<ReadonlySet<string>>(new Set());
function see(id: string, on: boolean): void {
  if (inView.get().has(id) === on) return;
  const next = new Set(inView.get());
  if (on) next.add(id);
  else next.delete(id);
  inView.set(next);
}

/** Says whether card `id` is in view, while it waits. */
export function useInView(card: RefObject<HTMLElement | null>, id: string, waits: boolean): void {
  useEffect(() => {
    if (!waits || !card.current) return;
    const watch = new IntersectionObserver((seen) => see(id, seen.at(-1)!.isIntersecting));
    watch.observe(card.current);
    return () => (watch.disconnect(), see(id, false));
  }, [card, id, waits]);
}

/** Long enough for a card just drawn, or a chat just opened, to say it is in view. */
const SETTLE_MS = 400;

export function WaitingOffer({ session, source }: { session: string; source: Source }) {
  const seen = useSyncExternalStore(inView.subscribe, inView.get);
  const items = useSyncExternalStore(source.subscribe, () => {
    const thread = source.get();
    return thread?.id === session ? thread.items : undefined;
  });
  // One a button put up comes into view.
  useRaised(session, items, (item) => item.n !== undefined && showRow(session, item.n));
  // The first that waits out of view, and its row's number.
  const card = items?.find((item) => item.kind === "offer" && offerWaits(item.offer) && !seen.has(item.offer.id));
  const n = card?.n;
  const [shown, setShown] = useState<number>();
  useEffect(() => {
    const timer = setTimeout(() => setShown(n), n === undefined ? 0 : SETTLE_MS);
    return () => clearTimeout(timer);
  }, [n]);
  if (card?.kind !== "offer" || n === undefined || shown !== n) return null;
  return <WaitingRow count={1} card={{ badge: <OfferMark offer={card.offer} small />, words: `${card.offer.title} · ${W.waits}` }} onShow={() => showRow(session, n)} />;
}
