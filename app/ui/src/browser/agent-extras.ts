// Extra browser agent capabilities: privileged credential fill-by-reference and optional idle
// cleanup of agent-opened tabs. Kept separate from agent.ts to stay concise.
import { run } from "../onboarding/api";
import { closeTab, tabsOf } from "../shell/tab-store";
import { errorOf, failed, type Result } from "./agent-answer";
import { settled } from "./agent-load";
import { agentPage } from "./layer";
import { closeBrowserPage } from "./pages";
import { askedOf, isPaused } from "./pause";

const cleanupTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Cancels any pending idle auto-cleanup timer for `tabId` (e.g. when the agent acts again). */
export function cancelTabCleanup(tabId: string): void {
  const timer = cleanupTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    cleanupTimers.delete(tabId);
  }
}

/**
 * Schedules idle auto-cleanup for tabs opened by `driver` according to Settings › Browser ›
 * "Clean up agent-opened tabs". Tabs dragged out by the user, given by the user, paused, or
 * waiting on a handoff are never auto-closed.
 */
export function scheduleAgentTabCleanup(owner: string, driver: string, tabIds: readonly string[]): void {
  if (tabIds.length === 0) return;
  void run(["settings"]).then((reply) => {
    const mins = Number((reply as { settings?: { agent_tab_cleanup_mins?: string } })?.settings?.agent_tab_cleanup_mins ?? "0");
    if (!Number.isFinite(mins) || mins <= 0) return;
    const delayMs = mins * 60_000;
    for (const tabId of tabIds) {
      cancelTabCleanup(tabId);
      cleanupTimers.set(
        tabId,
        setTimeout(() => {
          cleanupTimers.delete(tabId);
          const tab = tabsOf(owner).tabs.find((t) => t.id === tabId && t.kind === "browser");
          if (!tab || tab.driver !== driver || tab.given) return;
          if (isPaused(tabId) || askedOf(tabId)) return;
          closeTab(owner, tabId);
          closeBrowserPage(tabId);
        }, delayMs),
      );
    }
  }, () => {});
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
