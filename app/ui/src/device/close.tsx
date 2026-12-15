import { useEffect, useRef, useState } from "react";

import { CheckboxRow } from "../components/checkbox-row";
import { ConfirmForm } from "../components/confirm-dialog";
import { Dialog, DialogContent } from "../components/dialog";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { store } from "../onboarding/api";
import { getSettings, setSetting } from "../settings/api";
import { DEVICE_WORDS as W } from "../../../shared/device";
import { closeTab, useViews, viewsSession } from "./views";

/*
 * ✕ on a device tab: Keep running closes the view and releases this session's lease; Shut down stops the device too.
 * Don't ask again keeps the pick in Settings (`sim_close`).
 */

const asking = store<{ session: string; device: string; name: string } | null>(null);

export function shutDown(device: string, then?: () => void) {
  ask({ op: "sim_control", device, control: "shutdown" }, (reply) => (reply.ok || showToast(String(reply.error), { tone: "error" }), then?.()));
}

/** The panel tab's ✕ for `device`. */
export function askClose(device: string, name: string) {
  const pick = getSettings()?.sim_close ?? "ask";
  if (pick !== "ask") {
    closeTab(device);
    if (pick === "shutdown") shutDown(device);
    return;
  }
  asking.set({ session: viewsSession(), device, name });
}

/** Mounted once, in the main window's shell, so a PiP's ✕ asks with Files open too. */
export function CloseDeviceDialog() {
  const pending = asking.use();
  const { session } = useViews();
  const now = pending?.session === session ? pending : null;
  const keep = useRef<HTMLButtonElement>(null);
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    if (pending && !now) asking.set(null);
  }, [pending, now]);
  const done = (pick: "keep" | "shutdown") => {
    if (!now) return;
    closeTab(now.device);
    if (pick === "shutdown") shutDown(now.device);
    if (remember) void setSetting("sim_close", pick).catch((cause: unknown) => showToast(String(cause), { tone: "error" }));
    asking.set(null);
  };
  return (
    <Dialog open={now !== null} onOpenChange={(open) => open || asking.set(null)} onOpenChangeComplete={(open) => open || setRemember(false)}>
      <DialogContent showCloseButton={false} initialFocus={keep}>
        {now && (
          <ConfirmForm title={W.closeAsk(now.name)} description={W.closeAskLine} cancel={W.keepRunning} cancelRef={keep} confirm={W.shutDownTitle} onCancel={() => done("keep")} onConfirm={() => done("shutdown")}>
            <CheckboxRow label={W.dontAskAgain} checked={remember} onCheckedChange={setRemember} />
          </ConfirmForm>
        )}
      </DialogContent>
    </Dialog>
  );
}
