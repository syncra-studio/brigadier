// A terminal tab as both apps show it (the desktop's terminal/terminal.tsx, the phone's sheets/Terminal.tsx): its
// words, the 16 colours' theme tokens, and the base64 bytes the daemon streams.

export const TERMINAL_WORDS = {
  name: "Terminal",
  starting: "Starting…",
  ended: "The terminal ended",
  restart: "Restart",
  gone: "Session not found",
  new: "New terminal",
  none: "No terminal in this session yet.",
  close: "Close terminal",
};

/** The 16 colours' tokens: ansi-<name> and ansi-bright-<name>. */
export const ANSI = ["ansi-black", "ansi-red", "ansi-green", "ansi-yellow", "ansi-blue", "ansi-magenta", "ansi-cyan", "ansi-white"];

const nativeFromBase64 = (Uint8Array as unknown as { fromBase64?: (b64: string) => Uint8Array }).fromBase64;

export const bytesOf = (base64: string): Uint8Array => {
  if (nativeFromBase64) return nativeFromBase64(base64);
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
