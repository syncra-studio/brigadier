// An agent's eval verb: the script the user read on its card runs as the page's own script, in the page's main world
// and top frame, so it can do what the page can and nothing more: no protocol, no debugger, no world of ours. What
// comes back goes through section 3's scrubbing, with the page looked at before and after, as a script may fill a field.
import { Script } from "node:vm";

import type { WebContents } from "electron";

import { isCrashError, PAGE_CRASHED } from "./appPage";
import { agentScriptBody, sweptAndScrubbed } from "./browserAgentSecrets";

/** Under the daemon's wait for the app (browser_tool.rs's CALL_TIMEOUT). */
const SCRIPT_WAIT_MS = 30_000;
const ANSWER_MOST = 20_000;

const parses = (code: string): boolean => {
  try {
    void new Script(code);
    return true;
  } catch {
    return false;
  }
};

/** The script as what an async function does: an expression's value, or statements' `return`. Null when it isn't JavaScript. */
function bodyOf(script: string): string | null {
  if (parses(`(async () => (${script}\n));`)) return `return (${script}\n);`;
  if (parses(`(async () => {${script}\n});`)) return `${script}\n`;
  return null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type Seen = { x: number; y: number };

async function run(guest: WebContents, script: string): Promise<{ text: string; seen?: Seen } | { error: string }> {
  const body = bodyOf(script);
  if (body === null) return { error: "That isn't JavaScript this can run: it didn't parse as an expression or as statements. Nothing ran." };
  // The cursor shows the last control the script clicked, focused or filled, from where it was then: the script may remove it.
  const code = `(async () => {
    let __seen;
    const __note = ({ target }) => {
      const rect = target instanceof Element && target !== document.body ? target.getBoundingClientRect() : null;
      if (rect && (rect.width || rect.height)) __seen = { x: Math.min(Math.max(rect.left + rect.width / 2, 8), innerWidth - 8), y: Math.min(Math.max(rect.top + rect.height / 2, 8), innerHeight - 8) };
    };
    const __kinds = ["click", "focusin", "input", "change", "submit"];
    const __clean = () => { for (const kind of __kinds) removeEventListener(kind, __note, true); };
    const __cap = setTimeout(__clean, ${SCRIPT_WAIT_MS});
    for (const kind of __kinds) addEventListener(kind, __note, true);
    try {
      const __answer = await (async () => {${body}})();
      return { ...(${agentScriptBody})({ kind: "evalAnswer", value: __answer }), seen: __seen };
    } finally {
      clearTimeout(__cap);
      __clean();
    }
  })()`;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onGone: (() => void) | undefined;
  const late = new Promise<{ error: string }>((resolve) => {
    timer = setTimeout(() => resolve({ error: `The script hadn't finished after ${SCRIPT_WAIT_MS / 1000} seconds. It may still be running in the page.` }), SCRIPT_WAIT_MS);
    onGone = () => resolve({ error: guest.isDestroyed() ? "That page is gone." : PAGE_CRASHED });
    guest.once("render-process-gone", onGone);
    guest.once("destroyed", onGone);
  });
  try {
    return await Promise.race([guest.executeJavaScript(code) as Promise<{ text: string; seen?: Seen }>, late]);
  } catch (error) {
    if (guest.isDestroyed()) return { error: "That page is gone." };
    if (guest.isCrashed() || isCrashError(error)) return { error: PAGE_CRASHED };
    return { error: `The script threw: ${messageOf(error)}` };
  } finally {
    clearTimeout(timer);
    if (onGone) {
      guest.off("render-process-gone", onGone);
      guest.off("destroyed", onGone);
    }
  }
}

export function evalOnPage(guest: WebContents, script: string): Promise<{ text: string; url: string; seen?: Seen } | { error: string }> {
  return sweptAndScrubbed(guest, async () => {
    const answer = await run(guest, script);
    const url = guest.isDestroyed() ? "" : guest.getURL();
    return sweptAndScrubbed(guest, () => {
      if ("error" in answer) return answer;
      const whole = answer.text;
      const text = whole.length > ANSWER_MOST ? `${whole.slice(0, ANSWER_MOST)}\n(Cut: the answer was ${whole.length} characters.)` : whole;
      return { text, url, seen: answer.seen };
    });
  });
}
