// What the canvas reads of each frame's live page, through main (main's browser/mockupBoard.ts): the named things
// under a point, where picked things are now, and where the page just changed.
import { useEffect, useSyncExternalStore } from "react";

import type { BoardEl } from "../../../shared/mockup";

/** x, y, width, height: CSS pixels from the top left of the page's window. */
export type Rect = [number, number, number, number];
export type Spot = { name: string; selector: string; rect: Rect };
export type PageAsk = { at: [number, number] } | { find: string[] } | { watch: { page: string; seq: number; find: string[] } } | { reload: true } | { refresh: true } | { reset: string };
export type PageAnswer = { gone?: true; dead?: true; reloading?: true; crashed?: true; wait?: number; reset?: false | "reload" | "navigate"; chain?: Spot[]; rects?: (Rect | null)[]; changed?: Spot[]; page?: string; seq?: number; height?: number; broken?: boolean; blank?: boolean; stuck?: boolean };
export type AskPage = (frame: string, ask: PageAsk) => Promise<PageAnswer | null>;

/** Escape pressed in a frame's page, which keeps its keys from the app (main's browser/mockupBoard.ts); returns the stop. */
type EscapeShell = { onBoardEscape?(told: () => void): () => void };
export const onPageEscape = (told: () => void) => (window.brigadierShell as EscapeShell | undefined)?.onBoardEscape?.(told);

/** Each frame's iframe is named for it, so main finds that frame's page alone. */
export const pageName = (session: string, frame: string) => `board:${session}:${frame}`;

/** Each page that drew nothing yet, by its frame's name: it stays behind the frame's last picture until it draws. */
const blanks = new Set<string>();
const changedAt = new Map<string, number>();
const ownRefresh = new Set<string>();
const watchedAt = new Map<string, number>();
const heard = new Set<() => void>();
const hear = (told: () => void) => (heard.add(told), () => void heard.delete(told));
const ask: AskPage = async (name, question) => {
  const said: PageAnswer | null = (await window.brigadierShell?.mockupBoard?.(name, question).catch(() => null)) ?? null;
  if (said?.reloading) {
    if (!ownRefresh.delete(name)) changedAt.set(name, Date.now());
  } else if (said?.changed?.length) {
    changedAt.set(name, Date.now());
  }
  if (typeof said?.blank === "boolean" && said.blank !== blanks.has(name)) {
    if (said.blank) blanks.add(name);
    else blanks.delete(name);
    heard.forEach((told) => told());
  }
  return said;
};
/** Whether a continuously watched live page already hot-reloaded or full-reloaded itself since `since`. */
export const alreadyUpdated = (name: string, since: number) => {
  const w = watchedAt.get(name);
  return w !== undefined && w <= since && (changedAt.get(name) ?? 0) > since;
};
/** Reloads a frame's live page in place; false when no live frame took it, so the caller mounts a fresh iframe. */
export async function refreshPage(name: string): Promise<boolean> {
  ownRefresh.add(name);
  const said = (await window.brigadierShell?.mockupBoard?.(name, { refresh: true }).catch(() => null)) as { refreshing?: boolean } | null;
  if (said?.refreshing !== true) ownRefresh.delete(name);
  return said?.refreshing === true;
}
/** Restores a page once the user stops using it if an initial modal closed or it navigated away from `url`. */
export async function resetPage(name: string, url: string): Promise<false | "reload" | "navigate"> {
  ownRefresh.add(name);
  const said = await ask(name, { reset: url });
  if (said?.reset !== "reload") ownRefresh.delete(name);
  return said?.reset ?? false;
}
const touchedPages = new Set<string>();
const leftHandlers = new Map<string, () => boolean>();
export const touchPage = (name: string) => {
  for (const prev of [...touchedPages]) {
    if (prev !== name && leftHandlers.get(prev)?.() !== false) touchedPages.delete(prev);
  }
  touchedPages.add(name);
};
export const leavePage = (name: string) => {
  if (touchedPages.has(name) && leftHandlers.get(name)?.() !== false) touchedPages.delete(name);
};
export const leaveAllPages = () => {
  for (const prev of [...touchedPages]) leavePage(prev);
};
export const onPageLeft = (name: string, handler: () => boolean) => (
  leftHandlers.set(name, handler),
  () => void (leftHandlers.get(name) === handler && leftHandlers.delete(name))
);
/** Whether a page drew nothing yet. Not every page has a watch, so a blank one is asked again each second until it draws. */
export function useBlankPage(name: string) {
  const blank = useSyncExternalStore(hear, () => blanks.has(name));
  useEffect(() => {
    if (!blank) return;
    const again = setInterval(() => void ask(name, { find: [] }), 1000);
    return () => clearInterval(again);
  }, [blank, name]);
  return blank;
}

/** Tells each time a frame's page starts to load itself again, or its renderer process dies; returns the stop. */
export function onReload(name: string, told: (how: { crashed?: true; wait?: number }) => void): () => void {
  let alive = true;
  void (async () => {
    while (alive) {
      const said = await ask(name, { reload: true });
      if (!alive || !said) return;
      told({ crashed: said.crashed, wait: said.wait });
    }
  })();
  return () => void (alive = false);
}

/** Where each picked thing of a frame was last seen, by selector; "" is the whole frame. */
const seen = new Map<string, Map<string, Rect>>();
const keyOf = (session: string, frame: string) => `${session}:${frame}`;
export function seenRect(session: string, el: Pick<BoardEl, "frame" | "selector">): Rect | null {
  return seen.get(keyOf(session, el.frame))?.get(el.selector) ?? null;
}
function remember(session: string, frame: string, spots: { selector: string; rect: Rect | null }[]) {
  const key = keyOf(session, frame);
  const map = seen.get(key) ?? new Map<string, Rect>();
  for (const { selector, rect } of spots) if (rect) map.set(selector, rect);
  seen.set(key, map);
}

/** The named things under a point of a frame's page, innermost first. One ask at a time: a newer point waits for it. */
const asking = new Map<string, { busy: boolean; next: [number, number] | null; done: ((chain: Spot[]) => void)[] }>();
export function chainAt(session: string, frame: string, point: [number, number]): Promise<Spot[]> {
  const name = pageName(session, frame);
  const line = asking.get(name) ?? { busy: false, next: null, done: [] };
  asking.set(name, line);
  return new Promise((done) => {
    line.done.push(done);
    line.next = point;
    if (line.busy) return;
    const go = async () => {
      line.busy = true;
      while (line.next) {
        const at = line.next;
        const waiting = line.done.splice(0);
        line.next = null;
        const said = await ask(name, { at });
        const chain = said?.chain ?? [];
        remember(session, frame, chain);
        waiting.forEach((each) => each(chain));
      }
      line.busy = false;
    };
    void go();
  });
}

/** What hover outlines and click picks: the element right under the pointer, or the next enclosing one when widening (⌘ / double click). */
export function pickSpot(chain: Spot[], sel: BoardEl | undefined, frame: string, wider: boolean): Spot | undefined {
  if (!wider) return chain[0];
  if (sel?.frame === frame && sel.selector) {
    const i = chain.findIndex((spot) => spot.selector === sel.selector);
    if (i >= 0) return chain[i + 1];
  }
  return chain[1] ?? chain[0];
}

/** Where these things of a frame's page are now. */
export async function findIn(session: string, frame: string, selectors: string[]): Promise<(Rect | null)[]> {
  const said = await ask(pageName(session, frame), { find: selectors });
  const rects = said?.rects ?? selectors.map(() => null);
  remember(session, frame, selectors.map((selector, index) => ({ selector, rect: rects[index] ?? null })));
  return rects;
}

/** A watch with no page to ask rests a second, or until that page loads. */
const resting = new Map<string, () => void>();
const rest = (name: string) => new Promise<void>((wake) => (resting.set(name, wake), setTimeout(wake, 1000)));
/** Whether a page that just loaded shows an error instead of itself, or its server is gone; its watch goes on at once. */
export function loadedPage(name: string): Promise<PageAnswer | null> {
  resting.get(name)?.();
  return ask(name, { find: [] });
}

export type Watched = { changed: Spot[]; gone: boolean; broken: boolean };
/**
 * Follows a frame's page while `alive` says so: each answer says where it changed since the last, and keeps the rects of
 * the things `wanted` names fresh, and says whether it shows an error. A page that went away says so once a second.
 * A page still blank seconds after it loaded is loaded again once; it gets another try only after it drew.
 */
export function watchPage(session: string, frame: string, wanted: () => string[], told: (seen: Watched) => void, alive: () => boolean) {
  const name = pageName(session, frame);
  let page = "";
  let seq = -1;
  let tried = false;
  const since = Date.now();
  watchedAt.set(name, since);
  void (async () => {
    try {
      while (alive()) {
        const find = wanted();
        const said = await ask(name, { watch: { page, seq, find } });
        if (!alive()) return;
        if (!said || said.dead) {
          await rest(name);
          continue;
        }
        if (said.gone) {
          told({ changed: [], gone: true, broken: false });
          await rest(name);
          continue;
        }
        if (said.stuck && !tried) void ask(name, { refresh: true });
        tried = (tried || !!said.stuck) && !!said.blank;
        remember(session, frame, find.map((selector, index) => ({ selector, rect: said.rects?.[index] ?? null })));
        // A page loaded again starts its count over: what it drew before this ask isn't news.
        const fresh = said.page === page;
        page = said.page ?? "";
        seq = said.seq ?? 0;
        told({ changed: fresh ? (said.changed ?? []) : [], gone: false, broken: !!said.broken });
      }
    } finally {
      if (watchedAt.get(name) === since) watchedAt.delete(name);
    }
  })();
}
