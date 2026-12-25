import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "./components/button";
import { useDaemonStatus } from "./daemon";
import { ArrowRotateCw, Check, Copy } from "./icons";
import { useProfile } from "./onboarding/api";
import { INTRO_DROP, INTRO_T } from "./onboarding/intro-canvas";
import { IntroMark } from "./onboarding/mark";

/**
 * The launch screen's mark plays the intro's (onboarding/mark.tsx) from its drop on a plain timer: its wave and colour
 * sweep to the drain back to white, a loop at a time, until ready lets the loop it's in finish.
 */
const LAUNCH_START = performance.now();
const LOOP_S = INTRO_T.markUp[1] - INTRO_DROP;
let lastLoop = Infinity;
const launchClock = () => {
  const s = (performance.now() - LAUNCH_START) / 1000;
  return INTRO_DROP + s - Math.min(Math.floor(s / LOOP_S), lastLoop) * LOOP_S;
};
const stillMark = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Fades the launch screen (index.html) out over the first screen once its mark has drained to white, no longer saying it’s still starting, and held a moment; at once in a covered window, and under the intro, which needs the window clear. */
export function endLaunchScreen(now = false): void {
  const splash = document.getElementById("splash");
  if (!splash || (!now && lastLoop < Infinity)) return;
  const s = (performance.now() - LAUNCH_START) / 1000;
  lastLoop = Math.floor(s / LOOP_S);
  const leave = () => {
    splash.dataset.leaving = "";
    const style = getComputedStyle(splash);
    // A timer, not transitionend: a covered window runs no transitions.
    setTimeout(() => splash.remove(), now ? 0 : (parseFloat(style.transitionDelay) + parseFloat(style.transitionDuration)) * 1000);
  };
  if (now || document.hidden || stillMark()) leave();
  else setTimeout(leave, ((lastLoop + 1) * LOOP_S - s) * 1000);
}

/** How long the launch screen goes before it says why it's still starting. */
const SLOW_MS = 3000;

/**
 * The launch screen's moving mark, and under it why the app isn't there yet: after 3 s what it still waits on, or at
 * once why it can't start, a refusal or a failed read, with Try again and Copy details, its mark still [D12].
 */
export function Splash() {
  const { daemon, refused, stuck } = useDaemonStatus();
  const { error } = useProfile();
  const failed = refused ?? error;
  const [slow, setSlow] = useState(false);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS - performance.now());
    return () => clearTimeout(timer);
  }, []);
  const splash = document.getElementById("splash");
  // A screen that never comes once the daemon answers, as when the app throws, isn't left hidden under it; outside the
  // app's boundary, so a throw doesn't clear it. A daemon still coming back keeps it up [D11].
  const up = Boolean(daemon) && !failed;
  useEffect(() => {
    if (!up) return;
    const timer = setTimeout(endLaunchScreen, 10_000);
    return () => clearTimeout(timer);
  }, [up]);
  if (!splash) return null;
  const waiting = daemon ? "Loading your chats…" : stuck ? "Brigadier isn't answering · reconnecting…" : "Connecting to Brigadier…";
  return createPortal(
    <>
      <IntroMark clock={launchClock} settled={false} still={Boolean(failed) || stillMark()} className="splash-mark" />
      {failed ? (
        <div key="failed" className="splash-line">
          <div className="flex flex-col items-center pt-5 text-center">
            <h1 className="text-xl font-semibold text-foreground">Brigadier couldn’t start</h1>
            <p className="mt-2 max-w-110 text-sm leading-normal text-muted-foreground">{failed}</p>
            <div className="app-no-drag mt-5 flex gap-2">
              <Button onClick={() => location.reload()}>
                <ArrowRotateCw aria-hidden />
                Try again
              </Button>
              <Button
                variant="outline"
                className="border border-border"
                onClick={() => void navigator.clipboard.writeText(failed).then(() => setCopied(true))}
              >
                {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                {copied ? "Copied" : "Copy details"}
              </Button>
            </div>
          </div>
        </div>
      ) : slow && lastLoop === Infinity ? (
        <div key="slow" className="splash-line">
          <div className="flex flex-col items-center gap-1.5 pt-6">
            <p className="text-base font-semibold text-foreground">Still starting</p>
            <p className="text-label text-muted-foreground">{waiting}</p>
          </div>
        </div>
      ) : null}
    </>,
    splash,
  );
}
