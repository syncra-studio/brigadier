import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "./components/button";
import { useDaemonStatus } from "./daemon";
import { ArrowRotateCw, Check, Copy } from "./icons";
import { useProfile } from "./onboarding/api";
import { INTRO_DROP, INTRO_T } from "./onboarding/intro-canvas";
import { IntroMark } from "./onboarding/mark";

/**
 * The launch screen keeps index.html's still mark on fast starts, then fades straight out once the first screen has
 * painted underneath. Only starts still waiting past MOVE_MS wake the intro's moving mark (onboarding/mark.tsx) from
 * rest; if the app becomes ready mid-wave, the mark keeps flowing through the short dissolve rather than snapping or
 * waiting for its loop to end.
 */
const LAUNCH_START = performance.now();
const LOOP_S = INTRO_T.markUp[1] - INTRO_DROP;
/** Wait before waking the moving mark, so fast starts stay still and fade cleanly without a brief twitch. */
const MOVE_MS = 450;
let motionStart = LAUNCH_START;
let leaving = false;
let gone = false;
let onGone: (() => void) | undefined;
let leaveFrame = 0;
let removeTimer: ReturnType<typeof setTimeout> | undefined;
const launchClock = () => INTRO_DROP + (((performance.now() - motionStart) / 1000) % LOOP_S);
const stillMark = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Fades the launch screen (index.html) out as soon as the first screen is painted underneath; at once in a covered window, with reduced motion, and under the intro, which needs the window clear. */
export function endLaunchScreen(now = false): void {
  const splash = document.getElementById("splash");
  if (!splash || (!now && leaving)) return;
  leaving = true;
  clearTimeout(removeTimer);
  cancelAnimationFrame(leaveFrame);
  const finish = () => {
    splash.remove();
    gone = true;
    onGone?.();
  };
  if (now || document.hidden || stillMark()) {
    finish();
    return;
  }
  const leave = () => {
    leaveFrame = 0;
    if (!splash.isConnected) return;
    splash.dataset.leaving = "";
    const style = getComputedStyle(splash);
    const fadeMs = (parseFloat(style.transitionDelay) + parseFloat(style.transitionDuration)) * 1000;
    // A timer, not transitionend: a covered window runs no transitions.
    if (fadeMs <= 0) finish();
    else removeTimer = setTimeout(finish, fadeMs);
  };
  // One frame lets the newly mounted first screen finish layout and paint underneath at full opacity.
  leaveFrame = requestAnimationFrame(leave);
}

/** How long the launch screen goes before it says why it's still starting. */
const SLOW_MS = 3000;

/**
 * The launch screen's moving mark on slow starts, and under it why the app isn't there yet: after 3 s what it still
 * waits on, or at once why it can't start, a refusal or a failed read, with Try again and Copy details, its mark still [D12].
 */
export function Splash() {
  const { daemon, refused, stuck } = useDaemonStatus();
  const { error } = useProfile();
  const failed = refused ?? error;
  const [moving, setMoving] = useState(false);
  const [slow, setSlow] = useState(false);
  const [done, setDone] = useState(gone);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (gone) return setDone(true);
    onGone = () => setDone(true);
    return () => { onGone = undefined; };
  }, []);
  useEffect(() => {
    if (failed || leaving || done || stillMark()) return;
    const timer = setTimeout(() => {
      if (leaving) return;
      motionStart = performance.now();
      setMoving(true);
    }, Math.max(0, MOVE_MS - (performance.now() - LAUNCH_START)));
    return () => clearTimeout(timer);
  }, [failed, done]);
  useEffect(() => {
    if (leaving || done) return;
    const timer = setTimeout(() => {
      if (!leaving) setSlow(true);
    }, Math.max(0, SLOW_MS - performance.now()));
    return () => clearTimeout(timer);
  }, [done]);
  const splash = done ? null : document.getElementById("splash");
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
      {moving && <IntroMark clock={launchClock} settled={false} still={Boolean(failed) || stillMark()} className="splash-mark" />}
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
      ) : slow ? (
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
