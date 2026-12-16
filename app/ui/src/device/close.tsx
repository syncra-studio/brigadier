import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { getSettings } from "../settings/api";
import { closeTab } from "./views";

/*
 * Close on a device: the view goes and this session's lease with it, the device running on, without asking ("Bare
 * phone, v3"). Settings' Shut down on close (`sim_close`) stops it too.
 */

export function shutDown(device: string, then?: () => void) {
  ask({ op: "sim_control", device, control: "shutdown" }, (reply) => (reply.ok || showToast(String(reply.error), { tone: "error" }), then?.()));
}

/** The picker's Close for `device`. */
export function closeDevice(device: string) {
  closeTab(device);
  if (getSettings()?.sim_close === "shutdown") shutDown(device);
}
