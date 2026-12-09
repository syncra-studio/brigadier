// Voice input's request, replies, states and words, once for both apps [D151, D152]; each app records and draws.
// The computer turns a clip into text (`brigadier voice`); the apps only record it and send it.

/** The speech model on the computer, as `voice status` and `voice get` answer. */
export type VoiceModel = { ok: true; state: "missing" | "downloading" | "ready" | "failed"; done: number; size: number; error?: string; installed?: boolean; on?: boolean };
/** `voice transcribe`'s answer: "" when it heard nothing; `missing` when the model isn't on the computer yet. */
export type Heard = { ok: true; text: string } | { ok: false; error: string; missing?: boolean };

/** The `run` args of each voice request. A clip goes as base64: a 16 kHz wav from the desktop, an m4a from the phone. */
export const VOICE = {
  status: ["voice", "status"],
  get: ["voice", "get"],
  remove: ["voice", "remove"],
  transcribe: (clip: string) => ["voice", "transcribe", clip],
} as const;

/**
 * The mic's states: `asking` for the model's download, `getting` it, `recording`, `turning` the clip into text, and
 * `failed` with the clip kept for Retry.
 */
export type Recording = "idle" | "asking" | "getting" | "recording" | "turning" | "failed";

/** A clip's limit, a guard with nothing shown for it [D152, D163]. */
export const VOICE_LIMIT_MS = 5 * 60_000;

export const VOICE_WORDS = {
  mic: "Dictate",
  stop: "Stop dictation",
  cancel: "Cancel dictation",
  send: "Send",
  turning: "Turning speech into text…",
  failed: "Couldn't turn that into text",
  retry: "Retry",
  discard: "Discard",
  askTitle: "Download the voice model?",
  ask: "Voice needs a 549 MB speech model on your computer. It stays on your computer and works offline.",
  download: "Download",
  notNow: "Not now",
  getting: (pct: number) => `Getting the voice model… ${pct}%`,
  phoneGetting: (pct: number) => `Your computer is getting the voice model… ${pct}%`,
  denied: "Brigadier can't use the microphone",
  openSettings: "Open Settings",
  offline: "Voice needs your computer. The keyboard's mic still works.",
  model: "Voice model",
  modelLine: "Turns speech into text on this computer, in 25 European languages",
  remove: "Remove",
  removeTitle: "Remove the voice model?",
  removeBody: "The mic offers to download it again next time.",
} as const;
