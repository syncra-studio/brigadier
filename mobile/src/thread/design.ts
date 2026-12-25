// What the phone keeps of each mockup design and says to its pages, as the desktop's mockup/bridge.ts. A design can be
// drawn twice (its card, the board's sheet): both show the same one, as the user left it.
import { useSyncExternalStore } from "react";
import { Alert } from "react-native";
import { type AppMessage, LIMITS, type PageMessage, pageMessage } from "../../../app/shared/design";
import type { BoardAsk } from "../../../app/shared/mockup";
import { failure } from "../../../app/shared/session/run";
import { store } from "../../../app/shared/store";
import type { DrawingHandle } from "../../modules/drawing";
import Link from "../../modules/link";
import { signed } from "../act/act";
import { canned, forMac } from "../compose/state";
import { shownStream } from "../link";
import { lists, thread } from "../mac/mac";
import { NOT_CONNECTED } from "../powers/powers";

/** Each design's height as its page last said, by its address. */
const heights = store<ReadonlyMap<string, number>>(new Map());
/** The design each set shows, by the set: its card and the board's sheet agree. */
const showing = store<ReadonlyMap<string, string>>(new Map());
/** How far each set's row of cards is scrolled in the chat: the one it's drawn in hands that on to the finished one. */
export const rowAt = new Map<string, number>();
/** What a page keeps for itself, given back as its window's name, while the app runs. */
const states = new Map<string, string>();

/** A design by its name in its round, so one drawn again keeps what was filled in. */
export const designKey = (mac: string, session: string, feature: number, name: string, round: number) => [mac, session, feature, name, round].join("\n");
export const stateOf = (key: string) => states.get(key) ?? "";
export const heightKnown = (address: string) => heights.get().has(address);
export const useHeights = () => useSyncExternalStore(heights.subscribe, heights.get);
export const useShowing = (set: string) => useSyncExternalStore(showing.subscribe, () => showing.get().get(set));
export const show = (set: string, name: string) => showing.set(new Map(showing.get()).set(set, name));

/** One live page of a design, with no `address` while it's played, where its height is the screen's; `at` waits for what lies under a spot. */
export type Page = { key: string; address: string; view: () => DrawingHandle | null; second: number; count: number; at?: (under: string) => void };

/** What a page said, once it's small enough, well formed and not too often; its state and height are kept here. `back`: said at its last place, maybe of another width. */
export function hear(page: Page, said: string, back = false): PageMessage | null {
  const second = Math.floor(Date.now() / 1000);
  if (page.second !== second) Object.assign(page, { second, count: 0 });
  if (++page.count > LIMITS.perSecond || said.length > LIMITS.message) return null;
  const message = pageMessage(JSON.parse(said));
  if ((message?.type === "ready" || message?.type === "size") && page.address && !(back && heightKnown(page.address))) heights.set(new Map(heights.get()).set(page.address, message.h - 1));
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
  const reply = canned.reply?.(args) ?? (await (verb === "seen" ? forMac(mac).run(args) : signed(args, undefined, mac)));
  const open = thread.get();
  if (reply.ok && reply.board && open?.status === "ready" && open.id === session) thread.set({ ...open, session: { ...open.session, board: reply.board } });
  if (!reply.ok && verb !== "seen" && verb !== "failed") Alert.alert(reply.error === "closed" && !reply.message ? NOT_CONNECTED : failure(reply));
  return !!reply.ok;
}
