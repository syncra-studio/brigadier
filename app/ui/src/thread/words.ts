// The one clock for every live time on screen; the words rows say are app/shared/words.ts [D58].
// Pauses while the window is hidden so background windows do not re-render ticking clocks every second.
import { useSyncExternalStore } from "react";
export { duration, groupWords, hhmm, ORDER } from "../../../shared/words";

let second = Date.now();
const ticking = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
const beat = () => {
  second = Date.now();
  for (const each of ticking) each();
};
const start = () => {
  if (timer !== undefined || ticking.size === 0 || document.hidden) return;
  beat();
  timer = setInterval(() => {
    if (!document.hidden) beat();
  }, 1000);
};
const stop = () => {
  if (timer === undefined) return;
  clearInterval(timer);
  timer = undefined;
};
document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
function subscribe(listener: () => void) {
  ticking.add(listener);
  if (ticking.size === 1) {
    second = Date.now();
    start();
  }
  return () => {
    ticking.delete(listener);
    if (ticking.size === 0) stop();
  };
}
const still = () => () => {};
const read = () => second;
export function useSecond(live: boolean): number {
  return useSyncExternalStore(live ? subscribe : still, read);
}
