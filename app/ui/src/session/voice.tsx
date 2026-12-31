import { type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { ArrowUp, Spinner, X } from "../icons";
import { Stop } from "../icons/thread";
import { Mic } from "../icons/browser";
import { keysOf, matches } from "../shortcuts";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Kbd } from "../components/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { showToast } from "../components/toast";
import { ask } from "../daemon";
import { base64 } from "./files";
import { clipSettled, followModel, type Heard, micStep, type Recording, VOICE, VOICE_LIMIT_MS, VOICE_WORDS as W, type VoiceModel } from "../../../shared/session/voice";

const BARS = 200;
/** How often a bar is added, and how far the wave glides meanwhile: a bar and its gap. */
const TICK = 100;
const PITCH = 5;
/** A level bar's heights, quiet (a dot) to loud; nothing between the dot and the first bar, so the mic's hiss stays a flat line. */
const HEIGHTS = ["h-0.5", "h-1.5", "h-2", "h-2.5", "h-3", "h-3.5", "h-4", "h-5", "h-6"];
const QUIET = { n: 0, levels: Array<number>(BARS).fill(0) };
type Recorder = Awaited<ReturnType<typeof recorder>>;
const call = <T,>(args: readonly string[]) => new Promise<T & { ok: boolean; error?: string }>((done) => ask({ op: "run", args }, (reply) => done(reply as never)));

/**
 * The composer's mic [D151, D152, D163]: tap to record; the footer becomes ✕, a scrolling waveform, ■ and
 * ↑ (an empty composer, that row alone). ■, Esc or the shortcut stop and put the words in at the caret for review; ↑
 * stops and sends them; ✕ drops the clip. The computer turns it into text after the stop, ■ a spinner meanwhile; a
 * failed clip stays for Retry. `onSend` is the composer's own send, absent while it can't send.
 */
export function VoiceInput({ onText, onSend, empty }: { onText: (text: string) => void; onSend?: () => void; empty: boolean }) {
  const [enabled, setEnabled] = useState(false);
  const [mode, setMode] = useState<Recording>("idle");
  const [pct, setPct] = useState(0);
  // `n` counts the bars gone by, so each keeps its own element as it moves left.
  const [wave, setWave] = useState(QUIET);
  const strip = useRef<HTMLSpanElement>(null);
  const [error, setError] = useState<string | null>(null);
  const rec = useRef<Recorder | null>(null);
  const clip = useRef<string | null>(null);
  // What runs once the words are in (↑'s send), and which turn a cancel has made stale.
  const then = useRef<(() => void) | undefined>(undefined);
  const turn = useRef(0);
  const box = useRef<HTMLSpanElement>(null);
  const live = useRef(true);
  // Set while the mic opens, so an Esc pressed meanwhile still cancels.
  const opening = useRef(false);
  const [starting, setStarting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  useEffect(() => {
    const check = () =>
      void call<VoiceModel>(VOICE.status).then((model) => {
        if (live.current && model.ok) setEnabled(Boolean(model.installed && model.on));
      });
    const other = (event: StorageEvent) => event.key === "voiceChanged" && check();
    check();
    window.addEventListener("brigadier:voice-changed", check);
    window.addEventListener("storage", other);
    window.addEventListener("focus", check);
    return () => {
      live.current = false;
      rec.current?.end();
      window.removeEventListener("brigadier:voice-changed", check);
      window.removeEventListener("storage", other);
      window.removeEventListener("focus", check);
    };
  }, []);

  const cancel = () => {
    opening.current = false;
    setStarting(false);
    turn.current++;
    then.current = undefined;
    rec.current?.end();
    rec.current = null;
    clip.current = null;
    setMode("idle");
  };
  const send = () => {
    setMode("turning");
    const mine = ++turn.current;
    void call<Heard>(VOICE.transcribe(clip.current ?? "")).then((heard) => {
      if (!live.current || mine !== turn.current) return;
      const { mode, text, goes } = clipSettled(heard, empty);
      setMode(mode);
      if (mode === "failed") return setError(heard.error ?? null);
      clip.current = null;
      if (text) onText(text);
      const next = then.current;
      then.current = undefined;
      // After the field has taken the words.
      if (next && goes) setTimeout(next);
    });
  };
  const finish = async (andThen?: () => void) => {
    const was = rec.current;
    rec.current = null;
    if (!was) return;
    then.current = andThen;
    setMode("turning");
    const mine = turn.current;
    const wav = await was.stop();
    if (!live.current || mine !== turn.current) return;
    clip.current = base64(wav.buffer as ArrayBuffer);
    send();
  };
  const record = async () => {
    let opened: Recorder;
    try {
      opened = await recorder();
    } catch (cause) {
      opening.current = false;
      setStarting(false);
      const denied = cause instanceof DOMException && cause.name === "NotAllowedError";
      showToast(denied ? W.denied : String(cause), { tone: "error", actions: denied ? [{ label: W.openSettings, run: () => void window.brigadierShell.openPermissionSettings("microphone") }] : [] });
      return setMode("idle");
    }
    if (!live.current || !opening.current) return opened.end();
    opening.current = false;
    setStarting(false);
    rec.current = opened;
    const started = performance.now();
    setWave(QUIET);
    setMode("recording");
    rec.current.every(() => {
      const now = performance.now() - started;
      const level = rec.current?.level() ?? 0;
      setWave((was) => ({ n: was.n + 1, levels: [...was.levels.slice(1), level] }));
      // Past the limit, or its composer hidden (an approval took its place): the words so far go in.
      if (now >= VOICE_LIMIT_MS || !box.current?.querySelector("[data-slot=voice-bar]")?.checkVisibility()) void finish();
    });
  };
  // The model's download, shown in the bar until it's whole; the mic is then ready for a tap.
  const getting = () => {
    setMode("getting");
    void followModel(() => call<VoiceModel>(VOICE.status), () => live.current, setPct, 500).then((model) => {
      if (!model) return;
      setMode((was) => (was === "getting" ? "idle" : was));
      if (!model.ok || model.state === "failed") showToast(model.error ?? W.failed, { tone: "error" });
    });
  };
  const tap = async () => {
    // One start at a time: a second tap or shortcut while the mic opens is dropped.
    if (opening.current) return;
    opening.current = true;
    setStarting(true);
    const model = await call<VoiceModel>(VOICE.status);
    if (!live.current || !opening.current) return;
    const step = model.ok && micStep(model);
    if (step === "recording") return void record();
    opening.current = false;
    setStarting(false);
    if (!step) return void (setMode("idle"), showToast(model.error ?? W.failed, { tone: "error" }));
    if (step === "getting") return getting();
    setMode("asking");
  };

  // Recording with nothing typed marks its card, whose other rows step aside for one pill (pill-only in theme.css).
  const pill = (mode === "recording" || mode === "turning") && empty;
  useLayoutEffect(() => {
    const card = box.current?.closest("[data-slot=composer-card]");
    if (!pill || !card) return;
    card.setAttribute("data-pill", "");
    return () => card.removeAttribute("data-pill");
  }, [pill]);

  // Each new bar slides in from the right, so the wave glides and never steps.
  useLayoutEffect(() => {
    if (mode !== "recording" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    strip.current?.animate([{ transform: `translateX(${PITCH}px)` }, { transform: "none" }], { duration: TICK, easing: "linear" });
  }, [wave, mode]);

  const press = useEffectEvent((event: KeyboardEvent) => {
    // Esc stops and keeps the words, as ■; before the mic is open there are none, so it cancels the start.
    if ((mode === "recording" || opening.current) && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      return mode === "recording" ? void finish() : cancel();
    }
    // When Voice isn't enabled yet, the dictate shortcut offers 1-click install on the active/first composer.
    if (!matches(event, "dictate")) return;
    const composer = box.current?.closest("[data-slot=composer]");
    if (!composer?.checkVisibility() || composer.closest("[inert], [data-rest]")) return;
    const focused = document.activeElement?.closest("[data-slot=composer]");
    const first = [...document.querySelectorAll("[data-slot=voice]")].map((el) => el.closest("[data-slot=composer]")).find((el) => el?.checkVisibility() && !el.closest("[inert], [data-rest]"));
    if (focused ? focused !== composer : first !== composer) return;
    event.preventDefault();
    if (!enabled) {
      setMode("asking");
      return;
    }
    if (mode === "recording") void finish();
    else if (mode === "idle") void tap();
  });
  useEffect(() => {
    window.addEventListener("keydown", press, true);
    return () => window.removeEventListener("keydown", press, true);
  }, []);

  if (!enabled && mode === "idle") return <span ref={box} data-slot="voice" className="hidden" />;

  const shortcut = keysOf("dictate")[0];
  return (
    <span ref={box} data-slot="voice" className="contents">
      <TooltipIconButton tooltip={W.mic} shortcut={shortcut} look="bar" disabled={mode !== "idle" || starting} onClick={() => void tap()}>
        {starting ? <Spinner aria-hidden className="size-icon-sm animate-spin motion-reduce:animate-none" /> : <Mic />}
      </TooltipIconButton>
      {(mode === "recording" || mode === "turning") && (
        <div data-slot="voice-bar" className="absolute inset-0 z-10 flex items-center gap-1 bg-composer">
          <Round tip={W.cancel} ring onClick={cancel}>
            <X className="size-icon-sm" />
          </Round>
          {/* Newest at the right, older ones gliding off the left; a dim dot where it's quiet. */}
          <span aria-hidden className="mx-3 min-w-0 flex-1 overflow-hidden mask-x-from-85%">
            <span ref={strip} className="flex h-6 items-center justify-end gap-0.75">
              {wave.levels.map((level, i) => {
                const height = Math.round(level * (HEIGHTS.length - 1));
                return <span key={wave.n + i} className={cx("w-0.5 shrink-0 rounded-full bg-muted-foreground", height ? "opacity-70" : "opacity-40", HEIGHTS[height])} />;
              })}
            </span>
          </span>
          <Round tip={W.stop} keys="Esc" ring busy={mode === "turning"} onClick={() => void finish()}>
            <Stop className="size-icon-sm" />
          </Round>
          <Round tip={W.send} disabled={!onSend || mode === "turning"} onClick={() => void finish(onSend)}>
            <ArrowUp />
          </Round>
        </div>
      )}
      {(mode === "getting" || mode === "failed") && (
        <div data-slot="voice-bar" className="absolute inset-0 z-10 flex items-center gap-2 bg-composer pl-2">
          {mode === "getting" && <span className="flex-1 text-sm text-muted-foreground">{W.getting(pct)}</span>}
          {mode === "failed" && (
            <>
              <ErrorLine error={error ? `${W.failed}: ${error}` : W.failed} className="min-w-0 flex-1 truncate" />
              <Button variant="ghost" size="sm" onClick={cancel}>
                {W.discard}
              </Button>
              <Button variant="soft" size="sm" onClick={send}>
                {W.retry}
              </Button>
            </>
          )}
        </div>
      )}
      <ConfirmDialog
        open={mode === "asking"}
        onOpenChange={(open) => !open && !downloading && setMode("idle")}
        title={W.askTitle}
        description={W.ask}
        cancel={W.notNow}
        confirm={W.download}
        busy={downloading}
        onConfirm={() => {
          if (downloading) return;
          setDownloading(true);
          void call<VoiceModel>(VOICE.get).then((reply) => {
            if (!live.current) return;
            setDownloading(false);
            if (!reply.ok) {
              setMode("idle");
              return void showToast(reply.error ?? W.failed, { tone: "error" });
            }
            setEnabled(true);
            window.dispatchEvent(new Event("brigadier:voice-changed"));
            getting();
          });
        }}
      />
    </span>
  );
}

/** ✕, ■ and ↑ while recording: circles as the composer's Send, ✕ and ■ outlined (`ring`), ■ a spinner while the clip turns into text. */
function Round({ tip, keys, ring, busy, disabled, onClick, children }: { tip: string; keys?: string; ring?: boolean; busy?: boolean; disabled?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger
        delay={0}
        render={
          <Button aria-label={tip} size={null} {...(ring && { variant: null })} disabled={disabled || busy} onClick={onClick} className={cx("inline-flex size-control-sm shrink-0 rounded-capsule transition-all motion-safe:active:scale-press", ring && "border border-border text-foreground hover:bg-fill")}>
            {busy ? <Spinner className="size-icon-sm animate-spin motion-reduce:animate-none" /> : children}
          </Button>
        }
      />
      <TooltipContent side="bottom">
        {tip}
        {keys && <Kbd>{keys}</Kbd>}
      </TooltipContent>
    </Tooltip>
  );
}

/** The mic at 16 kHz mono, its level, and the clip as a 16-bit wav when stopped. */
async function recorder() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const context = new AudioContext({ sampleRate: 16_000 });
  const source = context.createMediaStreamSource(stream);
  const meter = context.createAnalyser();
  // As long as a bar's tick, so a bar is that whole stretch of sound and not a sliver of it.
  meter.fftSize = 2048;
  // shortcut: ScriptProcessor is deprecated, but the page's CSP leaves no blob: worklet; an AudioWorklet file if Chromium drops it.
  const tap = context.createScriptProcessor(4096, 1, 1);
  const chunks: Float32Array[] = [];
  let drained: (() => void) | undefined;
  tap.onaudioprocess = (event) => (chunks.push(event.inputBuffer.getChannelData(0).slice()), drained?.());
  source.connect(meter);
  source.connect(tap);
  tap.connect(context.destination);
  const wave = new Float32Array(meter.fftSize);
  let timer = 0;
  const end = () => {
    clearInterval(timer);
    stream.getTracks().forEach((track) => track.stop());
    void context.close();
  };
  return {
    every: (tick: () => void) => void (timer = window.setInterval(tick, TICK)),
    // Under the gate the room's hiss is 0, a dot; speech is curved up so it fills the height.
    level: () => {
      meter.getFloatTimeDomainData(wave);
      const loud = Math.sqrt(wave.reduce((sum, v) => sum + v * v, 0) / wave.length);
      return Math.min(1, (Math.max(0, loud - 0.01) * 12) ** 0.6);
    },
    end,
    // The buffer being filled comes with the next callback, so the last word isn't cut; a stalled context waits no more than 0.5 s.
    stop: () =>
      new Promise<Uint8Array>((done) => {
        let once = false;
        drained = () => void (once || ((once = true), end(), done(wav(chunks, context.sampleRate))));
        setTimeout(drained, 500);
      }),
  };
}

function wav(chunks: Float32Array[], rate: number): Uint8Array {
  const n = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const text = (at: number, word: string) => [...word].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + n * 2, true);
  text(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  text(36, "data");
  out.setUint32(40, n * 2, true);
  let at = 44;
  for (const chunk of chunks) for (const v of chunk) (out.setInt16(at, Math.max(-1, Math.min(1, v)) * 0x7fff, true), (at += 2));
  return new Uint8Array(out.buffer);
}
