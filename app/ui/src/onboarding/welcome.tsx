import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";

import { ErrorLine } from "../components/error-line";
import { tokenMs } from "../components/tooltip";
import { intro, replayIntro } from "./api";
import { easeInOut, INTRO_T } from "./intro-canvas";
import { IntroMark } from "./mark";
import { ContinueButton, ReplayButton, useFocusOnMount } from "./parts";
import { playWelcomeSound, preloadWelcomeSound } from "./sound";

/** How long the intro waits for its sound to load before it starts without it. */
const SOUND_WAIT_MS = 1500;
/** How long the window's page takes to show clear before the window does. */
const STAGE_PAINT_MS = 50;
/** The desktop's dim fading out, early (Escape, the window ending it). */
const QUICK_LIFT_MS = 300;
/** Cubic ease-out `1 - (1 - x)^3` expressed as an exact CSS cubic-bezier. */
const EASE_OUT_CUBIC = "cubic-bezier(0.3333, 1, 0.6667, 1)";
/** Fallback vertical drop offset (px) from the resting mark to the window's centre on 1280×820. */
const FALLBACK_DROP_Y = 104;
const TITLE_LABEL = "Brigadier, at your command.";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** The page shows clear while the window is staged, so only the orb is seen (onboarding.css). */
function setPageStaged(staged: boolean): void {
  if (staged) document.documentElement.dataset.intro = "staged";
  else delete document.documentElement.dataset.intro;
}

const logged = (promise: Promise<unknown> | undefined) => void promise?.catch((error: unknown) => console.error(error));

/** Soft glide-up keyframes for the mark (blurs softly mid-glide, filter: none at both ends). */
function markUpFrames(dropY: number): Keyframe[] {
  const steps = 20;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const x = i / steps;
    const mu = easeInOut(x);
    return {
      offset: x,
      opacity: 1,
      filter: i === 0 || i === steps ? "none" : `blur(${Math.sin(Math.PI * mu) * 2.5}px)`,
      transform: `translateY(${(1 - mu) * dropY}px) scale(1)`,
    };
  });
}

type Track = { el: HTMLElement; start: number; end: number; build: () => Animation; anim: Animation | null; done: boolean };

function blurTrack(el: HTMLElement, start: number, end: number, blurPx: number, liftEm: number, tiltDeg: number): Track {
  el.dataset.pending = "";
  const from = tiltDeg ? `translate(0.18em, ${liftEm}em) rotate(${tiltDeg}deg)` : `translate(0.18em, ${liftEm}em)`;
  const to = tiltDeg ? "translate(0em, 0em) rotate(0deg)" : "translate(0em, 0em)";
  return {
    el,
    start,
    end,
    anim: null,
    done: false,
    build: () =>
      el.animate(
        [
          { opacity: 0, filter: `blur(${blurPx}px)`, transform: from },
          { opacity: 1, filter: "blur(0px)", transform: to },
        ],
        { duration: (end - start) * 1000, easing: EASE_OUT_CUBIC, fill: "both" },
      ),
  };
}

/** Attaches a paused WAAPI animation ONLY during `[start, end)` so CSS filter: blur never lingers after sharpening. */
function scrubTrack(track: Track, t: number): void {
  if (track.done || t < track.start) return;
  if (t >= track.end) {
    track.anim?.cancel();
    track.anim = null;
    track.done = true;
    delete track.el.dataset.pending;
    delete track.el.dataset.animating;
    return;
  }
  if (!track.anim) {
    track.el.dataset.animating = "";
    delete track.el.dataset.pending;
    track.anim = track.build();
    track.anim.pause();
  }
  track.anim.currentTime = (t - track.start) * 1000;
}

/**
 * The first launch's welcome, then the name. The intro starts with its music and drives every stage
 * from the audio clock: the desktop dims from 0.4 s, the graphite orb fades in at 0.5 s, swells and
 * bursts into the window on the beat drop at 4.80 s; the Brigadier mark lands on the drop, its bars
 * light up left to right in the ten project colours one beat later (89 BPM) and drain back to white
 * as the mark glides up; "Brigadier, / at your command." blurs in word by word, Continue blurs in,
 * and the welcome background glow moves slowly through the project colours. Escape, or reduced
 * motion, shows the resting welcome screen at once. Continuing fades the welcome out and opens the
 * name step (or goes straight into the app when already onboarded).
 */
export function Welcome({
  step,
  name,
  nameError,
  keepMark,
  canvasUnavailable,
  onClock,
  onClipped,
  onSettled,
  onLeaving,
  onSound,
  onContinue,
  onName,
}: {
  step: "intro" | "name";
  name: string;
  nameError: string | null;
  /** Keeps the mark in place across Continue when advancing to the name step. */
  keepMark: boolean;
  canvasUnavailable: boolean;
  onClock: (clock: (() => number) | null) => void;
  onClipped: (clipped: boolean) => void;
  onSettled: (settled: boolean) => void;
  onLeaving: (leaving: boolean) => void;
  /** The sound started: stops it (fading) if the welcome closes before it ends. */
  onSound: (stop: () => void) => void;
  onContinue: () => void;
  onName: (name: string) => void;
}) {
  const [clock, setClock] = useState<(() => number) | null>(null);
  const [settled, setSettled] = useState(() => step !== "intro" || reducedMotion());
  const [ready, setReady] = useState(settled);
  // The window is staged for the intro until its dim finishes lifting.
  const staged = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const markRef = useRef<HTMLDivElement>(null);
  const wordRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const goRef = useRef<HTMLDivElement>(null);
  const latest = useRef({ onContinue, onSound, onClock, onClipped, onSettled, onLeaving });
  latest.current = { onContinue, onSound, onClock, onClipped, onSettled, onLeaving };

  // Settled before the window was staged (WebGL can't draw, or Escape): it isn't staged.
  const settledEarly = useRef(settled);
  // Shows the intro's end at once; the window's own state comes back with it.
  const settle = useCallback(() => {
    settledEarly.current = true;
    setSettled(true);
    setReady(true);
    latest.current.onSettled(true);
    latest.current.onClipped(false);
    setPageStaged(false);
    if (staged.current) {
      staged.current = false;
      logged(intro.finish(QUICK_LIFT_MS));
    }
  }, []);

  useEffect(() => {
    if (canvasUnavailable) settle();
  }, [canvasUnavailable, settle]);

  // The intro starts with its sound (or without it, if it can't play), once the window shows.
  useEffect(() => {
    if (step !== "intro") return;
    let live = true;
    const late = new Promise<"late">((resolve) => setTimeout(() => resolve("late"), SOUND_WAIT_MS));
    void (async () => {
      const loaded = await Promise.race([
        preloadWelcomeSound().then(
          () => "loaded" as const,
          (error: unknown) => {
            console.error("the welcome sound can't load", error);
            return "failed" as const;
          },
        ),
        late,
      ]);
      if (!live) return;
      if (reducedMotion() || settledEarly.current) {
        await intro.release()?.catch((error: unknown) => console.error(error));
      } else {
        setPageStaged(true);
        await new Promise((resolve) => setTimeout(resolve, STAGE_PAINT_MS));
        // Skipped while the page painted: the window shows as it is, unstaged.
        const shown =
          !settledEarly.current &&
          (await intro.begin().catch((error: unknown) => {
            console.error("the window can't stage the intro", error);
            return false;
          }));
        if (!live) {
          setPageStaged(false);
          if (shown) logged(intro.finish(0));
          return;
        }
        if (!shown) setPageStaged(false);
        if (settledEarly.current) {
          // Skipped while the window staged, the window comes back at once.
          if (shown) logged(intro.finish(QUICK_LIFT_MS));
          else await intro.release()?.catch((error: unknown) => console.error(error));
        } else {
          staged.current = shown;
          if (shown) latest.current.onClipped(true);
        }
      }
      let nextClock: (() => number) | null = null;
      if (loaded === "loaded") {
        try {
          const played = await playWelcomeSound();
          if (!live) return played.stop();
          latest.current.onSound(played.stop);
          nextClock = played.clock;
        } catch (error) {
          console.error("the welcome sound can't play", error);
        }
      }
      if (!live) return;
      if (!nextClock) {
        const begun = performance.now();
        nextClock = () => (performance.now() - begun) / 1000;
      }
      setClock(() => nextClock);
      latest.current.onClock(nextClock);
    })();
    return () => {
      live = false;
    };
  }, [step]);

  // Scrubs the mark, headline words, Continue button, and main-process staging cues from the audio clock.
  useEffect(() => {
    if (step !== "intro" || !clock || settled) return;
    const markEl = markRef.current;
    const goEl = goRef.current;
    if (!markEl || !goEl) return;

    const rect = markEl.getBoundingClientRect();
    const dropY = rect.height > 0 ? Math.round(window.innerHeight / 2 - (rect.top + rect.height / 2)) : FALLBACK_DROP_Y;

    // Each element owns a short track so CSS filter: blur is active ONLY during its own blur window.
    const markUpAnim = markUpFrames(dropY);
    let markPhase: "before" | "in" | "hold" | "up" | "done" = "before";
    let markAnim: Animation | null = null;
    markEl.dataset.pending = "";

    const tracks: Track[] = [
      ...wordRefs.current.flatMap((el, i) => {
        if (!el) return [];
        const start = INTRO_T.words + i * INTRO_T.wordGap;
        return [blurTrack(el, start, start + INTRO_T.wordDur, 16, 0.35, 5)];
      }),
      blurTrack(goEl, INTRO_T.go[0], INTRO_T.go[1], 10, 0.4, 0),
    ];

    const setMark = (phase: typeof markPhase, anim: Animation | null, blurring: boolean) => {
      markAnim?.cancel();
      markAnim = anim;
      markPhase = phase;
      delete markEl.dataset.pending;
      if (blurring) markEl.dataset.animating = "";
      else delete markEl.dataset.animating;
      anim?.pause();
    };

    const updateMark = (t: number) => {
      if (markPhase === "done" || t < INTRO_T.markIn[0]) return;
      if (t >= INTRO_T.markUp[1]) return setMark("done", null, false);
      if (t < INTRO_T.markIn[1]) {
        if (markPhase !== "in") {
          setMark(
            "in",
            markEl.animate(
              [
                { opacity: 0, filter: "blur(8px)", transform: `translateY(${dropY}px) scale(1.25)` },
                { opacity: 1, filter: "blur(0px)", transform: `translateY(${dropY}px) scale(1)` },
              ],
              { duration: (INTRO_T.markIn[1] - INTRO_T.markIn[0]) * 1000, easing: EASE_OUT_CUBIC, fill: "both" },
            ),
            true,
          );
        }
        markAnim!.currentTime = (t - INTRO_T.markIn[0]) * 1000;
      } else if (t < INTRO_T.markUp[0]) {
        if (markPhase !== "hold") {
          // Crisp hold at window centre: transform only, filter is "none".
          const hold = { transform: `translateY(${dropY}px)` };
          setMark("hold", markEl.animate([hold, hold], { duration: 1, fill: "both" }), false);
          markAnim!.currentTime = 0;
        }
      } else {
        if (markPhase !== "up") {
          setMark("up", markEl.animate(markUpAnim, { duration: (INTRO_T.markUp[1] - INTRO_T.markUp[0]) * 1000, fill: "both" }), true);
        }
        markAnim!.currentTime = (t - INTRO_T.markUp[0]) * 1000;
      }
    };

    let dimmed = false;
    let shaped = false;
    let dimmingOut = false;
    let lit = false;
    let raf = 0;
    const tick = () => {
      const t = clock();
      if (!dimmed && t >= INTRO_T.dimIn[0]) {
        dimmed = true;
        if (staged.current) logged(intro.dim());
      }
      if (!shaped && t >= INTRO_T.popEnd) {
        shaped = true;
        setPageStaged(false);
        latest.current.onClipped(false);
        if (staged.current) logged(intro.shaped());
      }
      if (!dimmingOut && t >= INTRO_T.dimOut[0]) {
        dimmingOut = true;
        if (staged.current) logged(intro.dimOut((INTRO_T.dimOut[1] - INTRO_T.dimOut[0]) * 1000));
      }
      if (!lit && t >= INTRO_T.lights) {
        lit = true;
        if (staged.current) logged(intro.lights());
      }
      if (t >= INTRO_T.dimOut[1]) staged.current = false;

      updateMark(t);
      for (const track of tracks) scrubTrack(track, t);

      if (t >= INTRO_T.go[1]) {
        setReady(true);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      markAnim?.cancel();
      delete markEl.dataset.pending;
      delete markEl.dataset.animating;
      for (const track of tracks) {
        track.anim?.cancel();
        delete track.el.dataset.pending;
        delete track.el.dataset.animating;
      }
    };
  }, [step, clock, settled]);

  // Escape during the intro shows its end; so does the window ending the intro itself.
  useEffect(() => {
    if (step !== "intro" || settled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      settle();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    const unlisten = intro.onEnded(settle);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      unlisten();
    };
  }, [step, settled, settle]);

  const leave = useCallback(() => {
    if (leaveTimer.current) return;
    setLeaving(true);
    latest.current.onLeaving(true);
    leaveTimer.current = setTimeout(() => latest.current.onContinue(), reducedMotion() ? 0 : tokenMs("--intro-leave"));
  }, []);

  // Once Continue is there, Enter continues wherever the focus is.
  useEffect(() => {
    if (step !== "intro" || !ready) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      if (!event.repeat && !(event.altKey || event.shiftKey || event.ctrlKey || event.metaKey)) leave();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => window.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [step, ready, leave]);

  // Leaving with the window still staged restores it.
  useEffect(
    () => () => {
      clearTimeout(leaveTimer.current);
      setPageStaged(false);
      if (staged.current) logged(intro.finish(0));
    },
    [],
  );

  const nameFormId = useId();
  const [nameValue, setNameValue] = useState(name);
  const trimmedName = nameValue.trim();

  return (
    <div
      className="welcome app-drag"
      data-step={step}
      data-started={clock !== null || undefined}
      data-settled={settled || undefined}
      data-ready={ready || undefined}
      data-keep-mark={keepMark || undefined}
      data-leaving={(step === "intro" && leaving) || undefined}
    >
      <div className="welcome-copy">
        <div className="welcome-hero">
          <div ref={markRef} className="welcome-intro-mark" aria-hidden>
            <IntroMark clock={clock} settled={settled || step !== "intro"} still={reducedMotion()} className="block size-full overflow-visible" />
          </div>
          {step === "intro" ? (
            <h1 className="welcome-title" aria-label={TITLE_LABEL}>
              <span className="welcome-title-line">
                <span ref={(el) => { wordRefs.current[0] = el; }} className="welcome-title-word" aria-hidden>
                  Brigadier,
                </span>
              </span>
              <span className="welcome-title-line welcome-title-sub">
                <span ref={(el) => { wordRefs.current[1] = el; }} className="welcome-title-word" aria-hidden>
                  at
                </span>{" "}
                <span ref={(el) => { wordRefs.current[2] = el; }} className="welcome-title-word" aria-hidden>
                  your
                </span>{" "}
                <span ref={(el) => { wordRefs.current[3] = el; }} className="welcome-title-word" aria-hidden>
                  command
                </span>
                <span ref={(el) => { wordRefs.current[4] = el; }} className="welcome-title-word" aria-hidden>
                  .
                </span>
              </span>
            </h1>
          ) : (
            <NameForm id={nameFormId} value={nameValue} error={nameError} onChange={setNameValue} onSubmit={() => trimmedName && onName(trimmedName)} />
          )}
        </div>
        {step === "intro" ? (
          <div
            ref={goRef}
            className="welcome-continue app-no-drag relative"
            // Out of reach until it has come in, without the disabled look.
            inert={!ready}
          >
            <ContinueButton ready={ready} intro onClick={leave} />
            {/* The intro once more, as the first time: a new window plays it (main.ts). Nothing to replay where it never played. */}
            {!reducedMotion() && !canvasUnavailable && <ReplayButton onClick={() => logged(replayIntro())} />}
          </div>
        ) : (
          <div className="welcome-continue app-no-drag">
            <ContinueButton ready={trimmedName !== ""} form={nameFormId} />
          </div>
        )}
      </div>
    </div>
  );
}

/** "What should we call you?" directly under the shared mark: one borderless field. */
function NameForm({ id, value, error, onChange, onSubmit }: { id: string; value: string; error: string | null; onChange: (value: string) => void; onSubmit: () => void }) {
  const input = useFocusOnMount<HTMLInputElement>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };

  return (
    <form id={id} className="welcome-name-form app-no-drag" onSubmit={submit}>
      <h1 className="welcome-heading text-balance">What should we call you?</h1>
      <label htmlFor={`${id}-name`} className="sr-only">
        Your name
      </label>
      {/* Borderless: the words alone, centred under the question. */}
      <input
        ref={input}
        id={`${id}-name`}
        autoComplete="given-name"
        placeholder="Your name"
        maxLength={80}
        value={value}
        aria-invalid={error !== null || undefined}
        onChange={(event) => onChange(event.target.value)}
        className="w-full max-w-80 bg-transparent text-center text-lg outline-none placeholder:text-setup-hint"
      />
      <ErrorLine size="sm" error={error} className="mt-3" />
    </form>
  );
}
