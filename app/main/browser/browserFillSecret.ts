// Privileged credential fill by reference in Electron's main process: verifies the tab's actual origin
// matches the credential's site before typing, registers the value with browserAgentSecrets for scrubbing,
// searches same-origin subframes too, and routes --submit through trusted input so it never triggers self-takeover.
// An address or a card goes to the guest's own preload instead (guestForms.ts), in every frame.
import { randomUUID } from "node:crypto";

import type { WebContents, WebFrameMain } from "electron";

import { agentScriptBody, keepAwake, rememberSecret, runScript } from "./browserAgentSecrets";

export type FillSecretCall = {
  call: "fillSecret";
  guest: number;
  target?: string | null;
  field: "password" | "username" | "both" | "totp" | "form";
  username?: string;
  value: string;
  /** For `form`: what an address or card says, by web autocomplete name. */
  values?: Record<string, string>;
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

const FORM_WAIT_MS = 2000;

/** Asks a frame's preload to fill what it has boxes for; answers the names filled, none from a frame that can't say. */
function fillForm(guest: WebContents, frame: WebFrameMain, values: Record<string, string>): Promise<string[]> {
  const id = randomUUID();
  return new Promise((resolve) => {
    const heard = (event: Electron.IpcMainEvent, answered: string, names: string[]) => {
      if (answered === id && event.senderFrame === frame) done(names);
    };
    const done = (names: string[]) => {
      clearTimeout(timer);
      if (!guest.isDestroyed()) guest.ipc.off("brigadier:form-filled", heard);
      resolve(names);
    };
    const timer = setTimeout(done, FORM_WAIT_MS, []);
    guest.ipc.on("brigadier:form-filled", heard);
    if (frame.isDestroyed()) done([]);
    else frame.send("brigadier:fill-form", { id, origin: frame.origin, values });
  });
}

/** A card number as pages write it: whole, in fours or as American Express does, by spaces or dashes. */
function spellings(number: string): string[] {
  const groups = (/^3[47]/.test(number) ? /^(\d{4})(\d{6})(\d+)$/.exec(number)?.slice(1) : number.match(/\d{1,4}/g)) ?? [];
  return [number, groups.join(" "), groups.join("-")];
}

/** What a box filled stands for: an expiry in one is both its month and its year. */
const PARTS: Record<string, string[]> = { "cc-exp": ["cc-exp-month", "cc-exp-year"], "cc-given-name": ["cc-name"], "cc-family-name": ["cc-name"] };

/**
 * Fills an address in the first frame with a form for one, or a card a frame at a time, as a payment provider may keep
 * each box in a frame of its own. Each of a card's values goes in once, so a second frame never gets the number too.
 */
async function fillFormInPage(guest: WebContents, values: Record<string, string>): Promise<unknown> {
  const card = "cc-number" in values;
  for (const value of card ? [...spellings(values["cc-number"]!), values["cc-csc"] ?? ""] : []) rememberSecret(guest.id, value);
  keepAwake(guest);
  const sentAt = Date.now();
  const left = { ...values };
  let filled = false;
  for (const frame of guest.mainFrame.framesInSubtree) {
    if (Object.keys(left).length === 0 || (filled && !card)) break;
    const names = frame.isDestroyed() ? [] : await fillForm(guest, frame, left);
    for (const name of names.flatMap((each) => PARTS[each] ?? [each])) delete left[name];
    filled ||= names.length > 0;
  }
  if (filled) return { done: true, sentAt };
  return { error: card ? "No card field that Brigadier can fill on this page. A card goes only into https pages." : "No address field that Brigadier can fill on this page." };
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
  if (call.field === "form") return fillFormInPage(guest, call.values ?? {});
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
