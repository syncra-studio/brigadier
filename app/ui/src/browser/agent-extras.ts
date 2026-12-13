// Extra browser agent capabilities: privileged credential fill-by-reference and idle
// cleanup of agent-opened tabs. Kept separate from agent.ts to stay concise.
import { run } from "../onboarding/api";
import { allTabs, closeTab, type Tab, tabsOf } from "../shell/tab-store";
import { errorOf, failed, type Result } from "./agent-answer";
import { settled } from "./agent-load";
import { agentPage } from "./layer";
import { closeBrowserPage } from "./pages";
import { askedOf, isPaused } from "./pause";

const cleanupTimers = new Map<string, { driver: string; timer: ReturnType<typeof setTimeout> }>();
/** Bumped when an agent acts again, so a cleanup still reading the setting sets no timer. */
const epochs = new Map<string, number>();
/** A worker's turn ended: its untouched tabs close after this, sooner than the setting's wait. */
const WORKER_GRACE_MINS = 2;

/** Cancels any pending idle auto-cleanup timer for `tabId` (e.g. when the agent acts again). */
export function cancelTabCleanup(tabId: string): void {
  const entry = cleanupTimers.get(tabId);
  if (entry) {
    clearTimeout(entry.timer);
    cleanupTimers.delete(tabId);
  }
}

/** The agent `driver` acts again: none of its tabs closes under it. */
export function cancelAgentTabCleanup(driver: string): void {
  epochs.set(driver, (epochs.get(driver) ?? 0) + 1);
  for (const [tabId, entry] of cleanupTimers) if (entry.driver === driver) cancelTabCleanup(tabId);
}

/** Never one the user is looking at, dragged out, gave, paused or was asked to help on. */
function untouched(owner: string, tab: Tab, driver: string): boolean {
  return tab.kind === "browser" && tab.driver === driver && !tab.given && !isPaused(tab.id) && !askedOf(tab.id) && tabsOf(owner).active !== tab.id;
}

function closeIfUntouched(owner: string, tabId: string, driver: string): void {
  const tab = tabsOf(owner).tabs.find((t) => t.id === tabId);
  if (!tab || !untouched(owner, tab, driver)) return;
  closeTab(owner, tabId);
  closeBrowserPage(tabId);
}

/**
 * Schedules idle auto-cleanup for tabs opened by `driver` according to Settings › Browser ›
 * "Clean up agent-opened tabs"; a worker's (`owner !== driver`) go after a short grace instead.
 */
export function scheduleAgentTabCleanup(owner: string, driver: string, tabIds: readonly string[]): void {
  if (tabIds.length === 0) return;
  const epoch = epochs.get(driver);
  void run(["settings"]).then((reply) => {
    const mins = Number((reply as { settings?: { agent_tab_cleanup_mins?: string } })?.settings?.agent_tab_cleanup_mins ?? "15");
    if (!Number.isFinite(mins) || mins <= 0 || epochs.get(driver) !== epoch) return;
    const delayMs = (owner === driver ? mins : Math.min(mins, WORKER_GRACE_MINS)) * 60_000;
    for (const tabId of tabIds) {
      cancelTabCleanup(tabId);
      const timer = setTimeout(() => {
        cleanupTimers.delete(tabId);
        closeIfUntouched(owner, tabId, driver);
      }, delayMs);
      cleanupTimers.set(tabId, { driver, timer });
    }
  }, () => {});
}

/** Session `driver` was deleted: its untouched tabs close now, in whichever session's group they are. */
export function closeGoneAgentTabs(driver: string): void {
  cancelAgentTabCleanup(driver);
  epochs.delete(driver);
  for (const { owner, tab } of allTabs()) if (tab.driver === driver) closeIfUntouched(owner, tab.id, driver);
}

/** Runs a privileged `fillSecret` op in Electron's main process and returns the settled, scrubbed page. */
export async function runFillSecret(
  tab: string,
  op: Record<string, unknown>,
  readPage: (id: string) => Promise<Result>,
): Promise<Result> {
  const { guest } = agentPage(tab);
  const started = Date.now();
  const answer = await window.brigadierShell.agent({
    call: "fillSecret",
    guest,
    target: typeof op.target === "string" ? op.target : null,
    field: op.field === "username" || op.field === "both" ? op.field : "password",
    username: typeof op.username === "string" ? op.username : "",
    value: typeof op.value === "string" ? op.value : "",
    submit: op.submit === true,
  });
  const error = errorOf(answer);
  if (error) return failed(error);
  const sentAt = Number((answer as { sentAt?: unknown } | null)?.sentAt ?? started);
  const left = await settled(tab, sentAt, op.submit === true);
  return readPage(left);
}

export function sameAddress(a: string | undefined, b: string): boolean {
  try {
    return new URL(a ?? "").href === new URL(b).href;
  } catch {
    return false;
  }
}

export function backgroundBounds() {
  const area = document.querySelector('[data-slot="pane-workspace"]')?.getBoundingClientRect();
  if (area && area.width > 200 && area.height > 200) return { x: area.left, y: area.top, width: area.width, height: area.height };
  return { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
  if (typeof error === "object" && error && "message" in error) return String(error.message);
  return String(error);
}
