// Privileged credential fill by reference in Electron's main process: verifies the tab's actual origin
// matches the credential's site before typing, registers the value with browserAgentSecrets for scrubbing,
// searches same-origin subframes too, and routes --submit through trusted input so it never triggers self-takeover.
import type { WebContents, WebFrameMain } from "electron";

import { agentScriptBody, keepAwake, rememberSecret, runScript } from "./browserAgentSecrets";

export type FillSecretCall = {
  call: "fillSecret";
  guest: number;
  target?: string | null;
  field: "password" | "username" | "both" | "totp";
  username?: string;
  value: string;
  expectedSite?: string;
  submit?: boolean;
};

export function siteOfUrl(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function sameSite(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.includes(".") && a.endsWith(`.${b}`)) return true;
  if (a.includes(".") && b.endsWith(`.${a}`)) return true;
  return false;
}

type FillAnswer = { done?: boolean; partial?: "username"; error?: string; sentAt?: number } | null;

async function fillInFrame(frame: WebFrameMain, payload: object): Promise<FillAnswer> {
  if (frame.isDestroyed()) return null;
  const code = `(${agentScriptBody})(${JSON.stringify(payload)})`;
  return (await frame.executeJavaScript(code).catch(() => null)) as FillAnswer;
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
  const fill = async (op: object): Promise<FillAnswer> => {
    const top = (await runScript(guest, op)) as FillAnswer;
    if (top && !top.error) return top;
    // If the top frame had no matching field, try subframes (e.g. embedded login iframes).
    const subframes = guest.mainFrame.framesInSubtree.filter((f) => f !== guest.mainFrame && !f.isDestroyed());
    for (const frame of subframes) {
      if (expected) {
        const frameSite = siteOfUrl(frame.url);
        if (frameSite && !sameSite(frameSite, expected)) continue;
      }
      const sub = await fillInFrame(frame, { ...op, target: undefined });
      if (sub?.done) return sub;
    }
    return top;
  };
  let res = await fill(payload);
  // No frame has a password box: a name-first step, such as Google's, takes the username alone.
  if (res?.error && call.field === "both" && call.username) {
    const step = await fill({ ...payload, nameStep: true });
    if (step?.done) res = step;
  }
  if (!res || res.error) return res ?? { error: "Could not fill the field." };
  if (call.submit && !guest.isDestroyed() && submitEnter) {
    await submitEnter(guest).catch(() => {});
  }
  return { done: true, partial: res.partial, sentAt: res.sentAt ?? Date.now() };
}
