import { run, store } from "../onboarding/api";
import { getSettings } from "../settings/api";
import { selectTab } from "../shell/tab-store";
import { promoteUnseen, unseenBy } from "./agent-load";
import { agentPage } from "./layer";
import { driverOf, isDriven, levelOf, pausedFor, type SignInStop } from "./pause";
import { forgetPrAccess, type PrAccessIssue, prAccessSeen } from "./pr-access";

/**
 * Pages only the user goes through (main's browser/browserSignIn.ts), ported from the old app's browserSignIn: an
 * agent driving a tab at Ask stops at a sign-in page or a captcha, the tab comes to the front of its session, and the
 * agent's next call waits for Continue. Nothing resumes by itself. At Auto and Full the agent goes on through them,
 * unless Settings › Brigadier Vault › Agent sign-in pauses; Google's refusal stops it at every level.
 */
export type SignInSeen = { look?: boolean; stop?: SignInStop; rejected?: boolean; prAccess?: PrAccessIssue | null };

/** The Browser tabs showing Google's refusal, in their page or a popup of theirs, whose card the user hasn't dismissed. */
const rejected = store<Record<string, true>>({});
export const useSignInRejected = (id: string): boolean => id in rejected.use();

export function dismissSignInRejected(tab: string): void {
  const { [tab]: _gone, ...rest } = rejected.get();
  rejected.set(rest);
}

/** The stop each tab last had: the user's Continue answers it, until its page stops being one or changes step. */
const answered = new Map<string, { key: string; url: string }>();

/** Don't yank the user out of typing in a composer/input when a background agent hits a sign-in page. */
function userTypingInApp(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  return active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable;
}

/** Stops the agent driving `tab` for `stop`, unless the user already answered this exact URL+step. */
export function stopAgent(tab: string, stop: SignInStop): boolean {
  const currentUrl = (() => { try { return agentPage(tab).element?.getURL() ?? ""; } catch { return ""; } })();
  const prev = answered.get(tab);
  if (!isDriven(tab) || (prev && prev.key === stop.key && prev.url === currentUrl)) return false;
  answered.set(tab, { key: stop.key, url: currentUrl });
  pausedFor(tab, stop);
  const owner = driverOf(tab);
  if (owner && !userTypingInApp()) selectTab(owner.session, tab);
  return true;
}

/** The tab's page needs nobody, so a later sign-in on it is a new one. */
export const signInCleared = (tab: string) => answered.delete(tab);

/** Tab closed: drop any stored sign-in or refusal state. */
export function forgetSignIn(tab: string): void {
  answered.delete(tab);
  dismissSignInRejected(tab);
  forgetPrAccess(tab);
}

/** What a page asks of the user now, looked into while an agent drives its tab. */
export const signInStopOf = (tab: string) => window.brigadierShell.agent({ call: "signInStop", guest: agentPage(tab).guest }) as Promise<SignInStop | null>;

/** Whether `stop` lets tab `tab`'s agent go on: at Auto and Full, unless the user chose to sign in themselves, but never Google's refusal. */
export function goesOn(tab: string, stop: SignInStop, driver = driverOf(tab)?.driver): boolean {
  const level = levelOf(driver);
  return stop.kind !== "rejected" && (level === "auto" || level === "full") && getSettings()?.vault_agent_access !== "off";
}

/** True when Brigadier Vault is enabled for agents and already holds a login for `stop.site`. */
export async function canVaultSignIn(stop: SignInStop): Promise<boolean> {
  if (stop.kind !== "signIn" || stop.window || !stop.site) return false;
  const settings = getSettings();
  if (settings?.vault_enabled === false || settings?.vault_agent_access === "off") return false;
  try {
    const reply = await run(["browser", "-", "credentials", "for-origin", `https://${stop.site}`]);
    return Array.isArray(reply?.items) && reply.items.length > 0;
  } catch {
    return false;
  }
}

export function signInSeen(tab: string, { look, stop, rejected: refused, prAccess }: SignInSeen): void {
  if (prAccess !== undefined) prAccessSeen(tab, prAccess);
  if (refused === true) rejected.set({ ...rejected.get(), [tab]: true });
  if (refused === false) dismissSignInRejected(tab);
  // A worker's offscreen page becomes its tab first, so the stop hands the user that very page.
  const hidden = unseenBy(tab);
  const stopHere = (found: SignInStop) => {
    if (hidden) promoteUnseen(tab, false);
    stopAgent(tab, found);
  };
  if (stop && !goesOn(tab, stop, hidden)) void canVaultSignIn(stop).then((saved) => !saved && stopHere(stop));
  if (!look || !(hidden || isDriven(tab))) return;
  signInStopOf(tab).then(async (found) => {
    if (!found) signInCleared(tab);
    else if (!goesOn(tab, found, hidden) && !(await canVaultSignIn(found))) stopHere(found);
  }).catch((error: unknown) => console.error("looking for a sign-in page failed", error));
}

/** What the agent hears in place of a page it stopped at: not the page, since the tab is the user's now. */
export function stoppedWords(stop: SignInStop, tab: string): string {
  const after = `The user has this tab now and nothing more was done here. Tell them what you need, then end your turn or go on with something else: your next call on ${tab} waits until they press Done, hand it back, and if none waits, Done comes to you as a message. Don't ask anyone to tell you they're done: Done is that.`;
  if (stop.kind === "ask") return `Asked the user: ${stop.what ?? ""}. ${after}`;
  if (stop.kind === "rejected") return `Stopped: Google refused this sign-in for this browser (${stop.site}). Agents can't help with that: only the user can decide what to do next. ${after}`;
  if (stop.kind === "captcha") return `Stopped: ${stop.site} shows a captcha. Agents never answer these, and only the user can. ${after}`;
  if (stop.window) return `Stopped: this page opened a separate sign-in window at ${stop.site}. Only the user signs in there. ${after}`;
  return `Stopped: ${stop.site} is asking for a sign-in. Agents don't sign in: only the user does. ${after}`;
}
