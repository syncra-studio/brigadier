// The one clock for every live time on screen; the words rows say are app/shared/words.ts [D58].
// Pauses while the window is hidden so background windows do not re-render ticking clocks every second.
import { pauseClock } from "../../../shared/thread-rows";
export { duration, groupWords, hhmm, ORDER } from "../../../shared/words";
export { useSecond } from "../../../shared/thread-rows";

const hidden = () => pauseClock(document.hidden);
document.addEventListener("visibilitychange", hidden);
hidden();
