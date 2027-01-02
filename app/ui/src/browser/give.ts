import type { Chip } from "../components/composer/draft";
import { showToast } from "../components/toast";
import { pageQuoteChip } from "../../../shared/chips";
import { store } from "../../../shared/store";
import { HOME_DRAFT } from "../session/draft";
import { focusComposer } from "../session/files";
import { raiseMinichat } from "../session/minichat-place";
import { putBack, putChip } from "../session/side";
import { CHAT, driveTab, HOME, isHome, isMoved, selectTab, tabsOf, ungroupTabs, userTab } from "../shell/tab-store";
import { pressShortcut } from "../shortcuts";
import { filled, goTo } from "../splits/layout";
import { agentShown } from "./hands";
import { focusPage } from "./layer";
import { browserPage } from "./pages";
import { handBack, isPaused } from "./pause";
import { peek } from "./peek";
import { chatOf } from "./pick";
import { takenBack } from "./agent";

/**
 * Tabs passing between the user and the session's agent [D775 D777]. The user gives a tab of theirs to the session's
 * own agent (Brigadier), from the tab's menu, its chip in the composer or by dragging it there; the agent may then act
 * in it as in its own, with the user's sign-ins, by the session's ask level, never in a password field (D518). Take
 * back makes it the user's again at once.
 */

const tabOf = (owner: string, id: string) => tabsOf(owner).tabs.find((tab) => tab.id === id && tab.kind === "browser");

/**
 * Gives tab `id` of session `owner` to that session's agent: only a web page that is the user's or already the
 * agent's; a worker's stays the worker's. False when it can't be given.
 */
function giveTab(owner: string, id: string): boolean {
  const tab = tabOf(owner, id);
  const url = browserPage(id)?.url || tab?.target || "";
  // Home has no agent yet to give it to.
  if (isHome(owner) || !tab || !/^https?:/i.test(url) || (tab.driver && tab.driver !== owner)) return false;
  if (tab.driver !== owner) driveTab(owner, id, url, owner);
  return true;
}

/** "Give to Brigadier": the tab is given, and its chip goes into the composer for the user to say what to do there. */
export function giveTabToChat(owner: string, id: string): void {
  if (!giveTab(owner, id)) return void showToast("Only a web page can be given.", { tone: "error" });
  const url = browserPage(id)?.url || tabOf(owner, id)?.target || "";
  putBack(owner, "", true, { parts: [tabChip(id, url), " "], attachmentIds: [] });
  selectTab(owner, "chat");
}

/** A tab's chip in the composer: its address, as the `@` menu names it (mention.rs). */
function tabChip(id: string, url: string): Chip {
  const shown = url.replace(/^[a-z]+:\/\//i, "").replace(/\/$/, "").slice(0, 80);
  return { kind: "mention", id, type: "tab", label: shown };
}

/** The sessions whose chat is open over their pages, and the one whose composer takes the keyboard once it shows there. */
export const pageChats = store<ReadonlySet<string>>(new Set());
export const pageChatFocus = store<string | null>(null);

/** Home has no chat over its pages: its own comes forward, with the cursor in it. So does the one beside page `tab` in its own pane of a split. */
export function openPageChat(session: string, tab: string): void {
  if (session.startsWith(HOME)) {
    selectTab(HOME, CHAT);
    // Once drawn. Home's field is the page's first, before any in its tabs.
    return void requestAnimationFrame(() => document.querySelector<HTMLElement>("[data-slot=tabbed-main] [data-slot=composer-field] [contenteditable]")?.focus());
  }
  if (isMoved(session, tab)) {
    filled.set(null);
    selectTab(session, CHAT);
    goTo(session);
    // The page lets go of the keyboard first, or it keeps the keys.
    focusPage(null);
    return void requestAnimationFrame(() => focusComposer(session));
  }
  raiseMinichat("page");
  pageChatFocus.set(session);
  keepPageChat(session);
}

export const keepPageChat = (session: string) => pageChats.set(new Set(pageChats.get()).add(session));

export function closePageChat(session: string): void {
  pageChatFocus.set(null);
  pageChats.set(new Set([...pageChats.get()].filter((each) => each !== session)));
}

/** "Ask Brigadier", in a page's menu: the words selected there go into the chat, which opens over the page, for the user to ask about. */
export async function askPage(id: string, text: string): Promise<void> {
  const session = chatOf(id);
  if (!session) return void showToast("There is no chat open to add it to.", { tone: "error" });
  // Peek's page becomes a tab first: the chat opens over a tab's page, and the agent finds it there.
  if (peek.get()?.id === id) pressShortcut("peek-tab");
  const shown = await agentShown(id, browserPage(id)?.url ?? "", browserPage(id)?.title);
  const chip = pageQuoteChip(text, { tab: id, ...shown });
  if (session === HOME) {
    putBack(HOME_DRAFT, "", true, { parts: [chip, " "], attachmentIds: [] });
    selectTab(HOME, CHAT);
    return;
  }
  openPageChat(session, id);
  putChip(session, chip);
}

/** Each tab a sent message's chips name goes to the session's agent, as the menu's Give does. */
export function giveChipTabs(owner: string, parts: readonly (string | Chip)[]): void {
  for (const part of parts) if (typeof part !== "string" && part.kind === "mention" && part.type === "tab") giveTab(owner, part.id);
}

/** Take back: the tab is the user's now, whoever drove it; what the agent had under way there ends. */
export function takeBackTab(owner: string, id: string): void {
  const tab = tabOf(owner, id);
  if (!tab?.driver) return;
  userTab(owner, id);
  takenBack(id);
  if (isPaused(id)) handBack(id);
}

/** Ungroup, from the group label's menu: all of `driver`'s tabs are the user's now, as Take back on each [D901]. */
export function ungroup(owner: string, driver: string): void {
  const held = tabsOf(owner).tabs.filter((tab) => tab.driver === driver);
  ungroupTabs(owner, driver);
  for (const tab of held) {
    takenBack(tab.id);
    if (isPaused(tab.id)) handBack(tab.id);
  }
}

/**
 * The user brings browser tab `id` into `driver`'s group, from its menu or by a drag: that agent takes it, from whoever
 * had it, as Take back then Give [mockup-rebuild D12 D17]. False when it isn't a web page, which no agent can drive.
 */
export function bringTab(owner: string, id: string, driver: string): boolean {
  const tab = tabOf(owner, id);
  const url = browserPage(id)?.url || tab?.target || "";
  if (isHome(owner) || !tab || !/^https?:/i.test(url)) return false;
  if (tab.driver === driver) return true;
  if (tab.driver) takeBackTab(owner, id);
  driveTab(owner, id, url, driver);
  return true;
}
