// Privileged credential fill by reference in Electron's main process: verifies the tab's actual origin
// matches the credential's site before typing, registers the value with browserAgentSecrets for scrubbing,
// searches same-origin subframes too, and routes --submit through trusted input so it never triggers self-takeover.
import type { WebContents, WebFrameMain } from "electron";

import { agentScriptBody, keepAwake, rememberSecret, runScript } from "./browserAgentSecrets";

export type FillSecretCall = {
  call: "fillSecret";
  guest: number;
  target?: string | null;
  field: "password" | "username" | "both";
  username?: string;
  value: string;
  expectedSite?: string;
  submit?: boolean;
};

function siteOfUrl(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.includes(".") && a.endsWith(`.${b}`)) return true;
  if (a.includes(".") && b.endsWith(`.${a}`)) return true;
  return false;
}

async function fillInFrame(frame: WebFrameMain, payload: object): Promise<{ done?: boolean; error?: string; sentAt?: number } | null> {
  if (frame.isDestroyed()) return null;
  const code = `(${agentScriptBody})(${JSON.stringify(payload)})`;
  return (await frame.executeJavaScript(code).catch(() => null)) as { done?: boolean; error?: string; sentAt?: number } | null;
}

export async function fillSecretInPage(
  guest: WebContents,
  call: FillSecretCall,
  submitEnter?: (guest: WebContents) => Promise<unknown>,
): Promise<unknown> {
  const expected = (call.expectedSite ?? "").trim().toLowerCase();
  if (expected) {
    const actual = siteOfUrl(guest.getURL());
    if (!sameSite(actual, expected)) {
      return { error: `Refused to fill credential for ${expected} on ${actual || "this page"}: origins do not match.` };
    }
  }
  if (call.value) rememberSecret(guest.id, call.value);
  keepAwake(guest);
  const payload = {
    kind: "secretFill",
    target: call.target ?? undefined,
    field: call.field,
    username: call.username ?? "",
    value: call.value,
  };
  let res = (await runScript(guest, payload)) as { done?: boolean; error?: string; sentAt?: number } | null;
  // If the top frame had no matching field, try subframes (e.g. embedded login iframes).
  if (!res || res.error) {
    const subframes = guest.mainFrame.framesInSubtree.filter((f) => f !== guest.mainFrame && !f.isDestroyed());
    for (const frame of subframes) {
      if (expected) {
        const frameSite = siteOfUrl(frame.url);
        if (frameSite && !sameSite(frameSite, expected)) continue;
      }
      const sub = await fillInFrame(frame, { ...payload, target: undefined });
      if (sub?.done) {
        res = sub;
        break;
      }
    }
  }
  if (!res || res.error) return res ?? { error: "Could not fill the field." };
  if (call.submit && !guest.isDestroyed() && submitEnter) {
    await submitEnter(guest).catch(() => {});
  }
  return { done: true, sentAt: res.sentAt ?? Date.now() };
}
