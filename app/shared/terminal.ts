// A terminal tab as both apps show it (the desktop's terminal/terminal.tsx, the phone's sheets/Terminal.tsx): its
// words, the 16 colours' theme tokens, and the stream the daemon sends.
import type { Frame } from "./client";

export const TERMINAL_WORDS = {
  name: "Terminal",
  starting: "Starting…",
  ended: "The terminal ended",
  restart: "Restart",
  gone: "Session not found",
  new: "New terminal",
  none: "No terminal in this chat yet.",
  close: "Close terminal",
};

/** The 16 colours' tokens: ansi-<name> and ansi-bright-<name>. */
export const ANSI = ["ansi-black", "ansi-red", "ansi-green", "ansi-yellow", "ansi-blue", "ansi-magenta", "ansi-cyan", "ansi-white"];

const nativeFromBase64 = (Uint8Array as unknown as { fromBase64?: (b64: string) => Uint8Array }).fromBase64;

const bytesOf = (base64: string): Uint8Array => {
  if (nativeFromBase64) return nativeFromBase64(base64);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

/** What a stream draws on (each app's xterm). */
type Screen = { write(data: string | Uint8Array, done: () => void): void; reset(): void; resize(cols: number, rows: number): void };
/** What each app does with it: `watch` asks for the stream and returns its watch id; `current` false drops what comes late. */
type Stream = {
  watch: () => number;
  ack: (bytes: number) => void;
  error: (frame: Frame) => void;
  start: (spawn: number, cols: number, rows: number) => void;
  resized?: () => void;
  exited: () => void;
  drawn?: () => void;
  current?: () => boolean;
};

/** One terminal's stream onto its screen (crates/daemon/src/term.rs): `open` asks for it, `take` gets every frame. */
export function terminalStream(screen: Screen, on: Stream) {
  let mine = -1;
  const current = () => on.current?.() ?? true;
  const open = () => void (mine = on.watch());
  // Sizes, starts and ends apply after the bytes before them are drawn: xterm writes later.
  const inOrder = (apply: () => void) => screen.write("", () => current() && (apply(), on.drawn?.()));
  const take = (frame: Frame) => {
    if (frame.watch !== mine || !current()) return;
    if (frame.reset) return open();
    if (frame.error) return on.error(frame);
    if (frame.start) {
      const { spawn, cols, rows } = frame.start;
      inOrder(() => (screen.reset(), screen.resize(cols, rows), on.start(spawn, cols, rows)));
    } else if (frame.resize) inOrder(() => (screen.resize(frame.resize.cols, frame.resize.rows), on.resized?.()));
    else if (frame.exited) inOrder(on.exited);
    else if (frame.data) {
      const bytes = bytesOf(frame.data);
      // Acked once drawn, so the daemon sends no faster than xterm draws; a stream since replaced has its own count.
      screen.write(bytes, () => current() && frame.watch === mine && (on.ack(bytes.length), on.drawn?.()));
    }
  };
  return { open, take };
}
