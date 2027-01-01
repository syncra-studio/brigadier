import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { getSettings } from "../settings/api";
import { closeTab } from "./views";

/*
 * Close on a device: the view goes and this session's lease with it, the device running on, without asking ("Bare
 * phone, v3"). Settings' Shut down on close (`sim_close`) stops it too.
 */

export function shutDown(device: string, session?: string) {
  ask({ op: "sim_control", device, session, control: "shutdown" }, (reply) => reply.ok || showToast(String(reply.error), { tone: "error" }));
}

/** The picker's Close for `device`, in `session`'s Simulators tab. */
export function closeDevice(device: string, session?: string) {
  closeTab(device, session);
  if (getSettings()?.sim_close === "shutdown") shutDown(device, session);
}
