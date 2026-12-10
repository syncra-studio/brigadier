// Privileged credential fill by reference in Electron's main process: registers the value with
// browserAgentSecrets before typing so it is scrubbed from every subsequent snapshot and screenshot.
import type { WebContents } from "electron";

import { keepAwake, rememberSecret, runScript } from "./browserAgentSecrets";

export type FillSecretCall = {
  call: "fillSecret";
  guest: number;
  target?: string | null;
  field: "password" | "username" | "both";
  username?: string;
  value: string;
  submit?: boolean;
};

export async function fillSecretInPage(guest: WebContents, call: FillSecretCall): Promise<unknown> {
  if (call.value) rememberSecret(guest.id, call.value);
  keepAwake(guest);
  const res = (await runScript(guest, {
    kind: "secretFill",
    target: call.target ?? undefined,
    field: call.field,
    username: call.username ?? "",
    value: call.value,
  })) as { done?: boolean; error?: string; sentAt?: number } | null;
  if (!res || res.error) return res ?? { error: "Could not fill the field." };
  if (call.submit && !guest.isDestroyed()) {
    guest.sendInputEvent({ type: "keyDown", keyCode: "Return" });
    guest.sendInputEvent({ type: "char", keyCode: "Return" });
    guest.sendInputEvent({ type: "keyUp", keyCode: "Return" });
  }
  return { done: true, sentAt: res.sentAt ?? Date.now() };
}
