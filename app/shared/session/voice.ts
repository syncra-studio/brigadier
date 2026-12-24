// Voice input's request, replies, states and words, once for both apps [D151, D152]; each app records and draws.
// The computer turns a clip into text (`brigadier voice`); the apps only record it and send it.

/** The speech model on the computer, as `voice status` and `voice get` answer. */
export type VoiceModel = { ok: true; state: "missing" | "downloading" | "ready" | "failed"; done: number; size: number; error?: string; installed?: boolean; on?: boolean };
/** `voice transcribe`'s answer: "" when it heard nothing; `missing` when the model isn't on the computer yet. */
export type Heard = { ok: true; text: string } | { ok: false; error: string; missing?: boolean };

/**
 * The `run` args of each voice request. A clip goes as base64: a 16 kHz wav from the desktop, an m4a from the phone.
 * `get` installs the voice extension and fetches its model, as Extensions' install does, and is what the phone may ask.
 */
export const VOICE = {
  status: ["voice", "status"],
  get: ["voice", "get"],
  transcribe: (clip: string) => ["voice", "transcribe", clip],
} as const;

/**
 * The mic's states: `asking` for the model's download, `getting` it, `recording`, `turning` the clip into text, and
 * `failed` with the clip kept for Retry.
 */
export type Recording = "idle" | "asking" | "getting" | "recording" | "turning" | "failed";

/** What a tap on the mic does, by the model's `status`: record, follow its download, or ask to download it. */
export const micStep = (model: VoiceModel): "recording" | "getting" | "asking" => (model.state === "ready" ? "recording" : model.state === "downloading" ? "getting" : "asking");

/**
 * What a clip's answer leaves: the mic's next state, the words to put in, and whether ↑'s send goes. Silence puts nothing
 * in and says nothing; a failed clip is kept, with its send, for Retry; the rest let both go.
 */
export const clipSettled = (heard: Heard, empty: boolean): { mode: Recording; text: string; goes: boolean } =>
  heard.ok ? { mode: "idle", text: heard.text, goes: Boolean(heard.text) || !empty } : { mode: heard.missing ? "asking" : "failed", text: "", goes: false };

/** Follows the model's download, asking every `every` ms: the answer it ended on, or null once `live` is false. */
export async function followModel<T extends VoiceModel | { ok: false }>(status: () => Promise<T>, live: () => boolean, onPct: (pct: number) => void, every: number): Promise<T | null> {
  for (;;) {
    const model = await status();
    if (!live()) return null;
    if (!model.ok || model.state !== "downloading") return model;
    onPct(Math.floor((model.done / model.size) * 100));
    await new Promise((done) => setTimeout(done, every));
  }
}

/** A clip's limit, a guard with nothing shown for it [D152, D163]. */
export const VOICE_LIMIT_MS = 5 * 60_000;

export const VOICE_WORDS = {
  mic: "Dictate",
  stop: "Stop dictation",
  cancel: "Cancel dictation",
  send: "Send",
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
  off: "Voice is turned off on your computer. Turn it on in Extensions.",
  /** The same in a chat, over the button that puts up its setup card. */
  offHere: "Voice is turned off on your computer.",
  turnOn: "Turn it on",
} as const;
