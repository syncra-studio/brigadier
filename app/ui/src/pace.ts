import { isLinked, send } from "./daemon";

// The daemon reads what only a person sees less often while no window shows it, or on battery (crates/daemon/src/pace.rs).
let battery = false;
export const pace = () => ({ hidden: document.hidden, battery });
const tell = () => void (isLinked() && send({ op: "pace", ...pace() }));
document.addEventListener("visibilitychange", tell);

type Battery = EventTarget & { charging: boolean };
// `charging` is true on any outside power, and with no battery at all.
void (navigator as { getBattery?: () => Promise<Battery> }).getBattery?.().then((power) => {
  const read = () => ((battery = !power.charging), tell());
  power.addEventListener("chargingchange", read);
  read();
});
