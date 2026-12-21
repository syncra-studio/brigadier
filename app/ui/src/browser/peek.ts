import { store } from "../onboarding/api";
import { newId } from "../session/store";

/**
 * Peek: one web page floating over the app, for a link opened from outside a chat. Its card is peek-view.tsx; this is only
 * what is open, apart from the card so `openLink` can reach it. `among`: the links of the list it was opened from, in
 * their order, and `at` the one showing. `owner`: whose tabs it joins when it becomes one. `account`: the live folder's
 * chosen forge account, when opened from one. `profile`: a browser profile chosen to reopen this page on alone.
 * `origin`: where in the window it opens from and closes to. `closing`: on its way out, still drawn.
 */
export type Peek = { id: string; owner: string; url: string; among: readonly string[]; at: number; origin: Point; closing?: true; account?: string | null; profile?: string };
export type Point = { x: number; y: number };

export const peek = store<Peek | null>(null);

/** Whether this window draws Peek: a device's own window has no browser pages. */
export const peekHost = { on: false };

/** Where the pointer last was; null once a key was pressed since. */
let pointer: Point | null = null;
for (const name of ["pointerdown", "pointermove"] as const) window.addEventListener(name, ({ clientX: x, clientY: y }) => void (pointer = { x, y }), { capture: true, passive: true });
window.addEventListener("keydown", () => void (pointer = null), true);

/** The click that opens Peek, else the pointer, else the window's middle. A key's click is at 0, 0. */
function originNow(): Point {
  const { event } = window;
  if (event instanceof MouseEvent && (event.clientX || event.clientY)) return { x: event.clientX, y: event.clientY };
  return pointer ?? { x: window.innerWidth / 2, y: window.innerHeight / 2 };
}

/** Opens `url` in Peek, in place of what it shows; false where this window has none. */
export function openPeek(
  url: string,
  owner: string,
  among: readonly string[] = [],
  options?: { account?: string | null; profile?: string },
): boolean {
  if (!peekHost.on) return false;
  const list = among.includes(url) ? among : [url];
  peek.set({
    id: `t-${newId()}`,
    owner,
    url,
    among: list,
    at: list.indexOf(url),
    origin: originNow(),
    ...(options?.account ? { account: options.account } : {}),
    ...(options?.profile ? { profile: options.profile } : {}),
  });
  return true;
}
