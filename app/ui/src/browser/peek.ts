import { store } from "../onboarding/api";
import { newId } from "../session/store";

/**
 * Peek: one web page floating over the app, for a link opened from outside a chat. Its card is peek-view.tsx; this is only
 * what is open, apart from the card so `openLink` can reach it. `among`: the links of the list it was opened from, in
 * their order, and `at` the one showing. `owner`: whose tabs it joins when it becomes one. `account`: the live folder's
 * chosen forge account, when opened from one. `profile`: a browser profile chosen to reopen this page on alone.
 */
export type Peek = { id: string; owner: string; url: string; among: readonly string[]; at: number; account?: string | null; profile?: string };

export const peek = store<Peek | null>(null);

/** Whether this window draws Peek: a device's own window has no browser pages. */
export const peekHost = { on: false };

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
    ...(options?.account ? { account: options.account } : {}),
    ...(options?.profile ? { profile: options.profile } : {}),
  });
  return true;
}
