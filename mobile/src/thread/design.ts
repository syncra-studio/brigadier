// What the phone keeps of each mockup design and says to its pages, as the desktop's mockup/bridge.ts. A design can be
// live twice, on the canvas and played: both are as the user left it.
import { useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { type AppMessage, LIMITS, type PageMessage, pageMessage } from "../../../app/shared/design";
import { featureId } from "../../../app/shared/board";
import type { Line } from "../../../app/shared/lines";
import type { Board, BoardAsk, BoardDesign, BoardScreen } from "../../../app/shared/mockup";
import { hasLook, type RoundDesign } from "../../../app/shared/rounds";
import { failure } from "../../../app/shared/session/run";
import { store } from "../../../app/shared/store";
import type { DrawingHandle } from "../../modules/drawing";
import Link from "../../modules/link";
import { signed } from "../act/act";
import { canned, forMac } from "../compose/state";
import { shownStream } from "../link";
import { lists, thread } from "../mac/mac";
import { NOT_CONNECTED } from "../powers/powers";

/** Each design's height as its page last said, by its address, in its own pixels. */
const heights = store<ReadonlyMap<string, number>>(new Map());
/** What a page keeps for itself, given back as its window's name, while the app runs. */
const states = new Map<string, string>();

/** A design by its name in its round, so one drawn again keeps what was filled in. */
export const designKey = (mac: string, session: string, feature: number, name: string, round: number) => [mac, session, feature, name, round].join("\n");
/** The width a design is drawn at, as the desktop's: never the phone's own. */
export const widthOf = (screen: BoardScreen | undefined, frame: { w?: number }) => (screen === "phone" ? Math.min(frame.w || 393, 393) : frame.w || 1440);
export const SCREENS = { desktop: { w: 1440, h: 900 }, phone: { w: 393, h: 852 } } as const;
export const stateOf = (key: string) => states.get(key) ?? "";
export const useHeights = () => useSyncExternalStore(heights.subscribe, heights.get);
/** A design's size on the canvas: as tall as its page last said, else as its picture. One with no look yet takes a screen's room, or what it's made from does. */
export function sizeOf(screen: BoardScreen, { frame, from }: Pick<RoundDesign, "frame" | "from">, heights: ReadonlyMap<string, number>) {
  const seen = hasLook(frame) || !from ? frame : from;
  const w = widthOf(screen, frame);
  return { w, h: (hasLook(frame) && heights.get(frame.url)) || (seen.w && seen.h ? Math.round((w * seen.h) / seen.w) : SCREENS[screen].h) };
}

/** The rounds whose cards are in view in each open thread, as `feature:round`; none kept for a thread not laid out yet. */
const sights = store<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
export const useSight = (session: string) => useSyncExternalStore(sights.subscribe, () => sights.get().get(session));
/** `rounds`: those in view now; none once the thread is closed. */
export function setSight(session: string, rounds?: readonly string[]): void {
  const now = sights.get().get(session);
  if (rounds ? now?.size === rounds.length && rounds.every((each) => now.has(each)) : !now) return;
  const next = new Map(sights.get());
  if (rounds) next.set(session, new Set(rounds));
  else next.delete(session);
  sights.set(next);
}
/** Keeps them, for a chat's list: a round is in sight whole, or over a quarter of the list. */
export const sightOf = (session: () => string) => ({
  viewabilityConfig: { viewAreaCoveragePercentThreshold: 25 },
  onViewableItemsChanged: ({ viewableItems }: { viewableItems: { item: Line }[] }) =>
    setSight(session(), viewableItems.flatMap(({ item: line }) => (line.type === "item" && line.item.kind === "board" ? [`${line.item.feature}:${line.item.round}`] : []))),
});

/** One live page of a design, with no `address` while it's played, where its height is the screen's; `at` waits for what lies under a spot. */
export type Page = { key: string; address: string; view: () => DrawingHandle | null; second: number; count: number; at?: (under: string) => void };

/** What a page said, once it's small enough, well formed and not too often; its state and height are kept here. `back`: said at its last place, maybe as tall as the screen. */
export function hear(page: Page, said: string, back = false): PageMessage | null {
  const second = Math.floor(Date.now() / 1000);
  if (page.second !== second) Object.assign(page, { second, count: 0 });
  if (++page.count > LIMITS.perSecond || said.length > LIMITS.message) return null;
  const message = pageMessage(JSON.parse(said));
  if ((message?.type === "ready" || message?.type === "size") && page.address && !(back && heights.get().has(page.address))) heights.set(new Map(heights.get()).set(page.address, message.h - 1));
  if (message?.type === "state") states.set(page.key, message.state);
  if (message?.type === "at") page.at?.(message.under);
  return message;
}

/** What lies under a point of the page, a silent hint for the agent; "" when it doesn't answer in time. */
export const under = (page: Page | null, x: number, y: number) =>
  new Promise<string>((done) => {
    const view = page?.view();
    if (!page || !view) return done("");
    const late = setTimeout(() => done(""), 300);
    page.at = (words) => (clearTimeout(late), done(words));
    const spot: AppMessage = { type: "spot", x, y };
    void view.tell(JSON.stringify({ mockup: 1, ...spot })).catch(() => undefined);
  });

/** Whether the computer is there to ask; a sample screen draws as if it is, unless it's an offline one. */
export const useConnected = () =>
  useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1)) >= 0 || (!!Link.screen && !Link.screen.endsWith("-offline"));

/** Asks Rust about a session's board, which answers with it as saved, shown at once. Only what the user asked says why it failed. */
export async function act(mac: string, session: string, { verb, ...rest }: BoardAsk): Promise<boolean> {
  const args = ["mockup", session, verb, JSON.stringify(rest)];
  const open = () => {
    const now = thread.get();
    return now?.id === session && now.status === "ready" ? now : null;
  };
  const put = (board: Board) => {
    const now = open();
    if (now) thread.set({ ...now, session: { ...now.session, board } });
  };
  // Looked at is so at once: nothing says it's new while the computer hears of it.
  const board = open()?.session?.board;
  if (verb === "seen" && board) {
    const seen = (each: Board): Board => (featureId(each) === (rest as { feature: number }).feature ? { ...each, unseen: false } : each);
    put({ ...seen(board), more: board.more?.map(seen) });
  }
  const reply = canned.reply?.(args) ?? (await (verb === "seen" ? forMac(mac).run(args) : signed(args, undefined, mac)));
  if (reply.ok && reply.board) put(reply.board);
  if (!reply.ok && verb !== "seen" && verb !== "failed") Alert.alert(reply.error === "closed" && !reply.message ? NOT_CONNECTED : failure(reply));
  return !!reply.ok;
}
