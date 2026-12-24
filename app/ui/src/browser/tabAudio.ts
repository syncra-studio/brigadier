// Per-tab WebContents audio capture for live mobile viewing: captures the watched tab's Chromium audio
// stream via Electron's `getMediaSourceId` (`chromeMediaSource: "tab"` — zero OS screen recording prompt,
// works across YouTube, HTML5 video/audio, Web Audio, and cross-origin iframes), suppresses silence (DTX),
// and delivers compact Int16 PCM chunks to the daemon's `screen_audio` pump.

const TARGET_RATE = 24_000;
const RELAY_RATE = 12_000;
const BUFFER_SIZE = 2048;
const MAX_CHUNKS = 6;
const SILENCE_RMS = 0.00035;
const SILENCE_HOLD = 4;
const POLL_TIMEOUT_MS = 15_000;

type Capture = {
  tab: string;
  token: unknown;
  guest: number;
  muted: boolean;
  ended: boolean;
  rate: number;
  seq: number;
  chunks: Int16Array[];
  waiter?: (reply: object) => void;
  timer?: ReturnType<typeof setTimeout>;
  stream?: MediaStream;
  ctx?: AudioContext;
  node?: ScriptProcessorNode;
  source?: MediaStreamAudioSourceNode;
  silentFrames: number;
};

const captures = new Map<string, Capture>();

function toBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(out);
}

function releaseMedia(cap: Capture): void {
  try { cap.node?.disconnect(); } catch {}
  try { cap.source?.disconnect(); } catch {}
  cap.node = undefined;
  cap.source = undefined;
  if (cap.stream) {
    for (const track of cap.stream.getTracks()) track.stop();
    cap.stream = undefined;
  }
  if (cap.ctx) {
    void cap.ctx.close().catch(() => {});
    cap.ctx = undefined;
  }
}

function flushWaiter(cap: Capture): void {
  if (!cap.waiter || cap.chunks.length === 0) return;
  const take = cap.chunks.splice(0, 4);
  const total = take.reduce((sum, each) => sum + each.length, 0);
  const merged = new Int16Array(total);
  let offset = 0;
  for (const part of take) {
    merged.set(part, offset);
    offset += part.length;
  }
  const bytes = new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength);
  const resolve = cap.waiter;
  cap.waiter = undefined;
  if (cap.timer) {
    clearTimeout(cap.timer);
    cap.timer = undefined;
  }
  resolve({ ok: true, seq: ++cap.seq, rate: cap.rate, ch: 1, pcm: toBase64(bytes) });
}

async function beginStream(cap: Capture): Promise<void> {
  if (cap.ended || cap.muted || captures.get(cap.tab) !== cap) return;
  try {
    const sourceId = await window.brigadierShell.agent({ call: "mediaSourceId", guest: cap.guest });
    if (typeof sourceId !== "string" || !sourceId || cap.ended || cap.muted || captures.get(cap.tab) !== cap) return;

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: "tab",
          chromeMediaSourceId: sourceId,
        },
      } as unknown as MediaTrackConstraints,
      video: false,
    });
    if (cap.ended || cap.muted || captures.get(cap.tab) !== cap) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const ctx = new AudioContext({ sampleRate: cap.rate });
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    const source = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(cap.rate === RELAY_RATE ? BUFFER_SIZE / 2 : BUFFER_SIZE, 1, 1);
    const zero = ctx.createGain();
    zero.gain.value = 0;

    cap.stream = stream;
    cap.ctx = ctx;
    cap.source = source;
    cap.node = node;
    cap.rate = ctx.sampleRate;
    cap.silentFrames = 0;

    node.onaudioprocess = (event) => {
      if (cap.ended || cap.muted) return;
      const input = event.inputBuffer.getChannelData(0);
      let energy = 0;
      for (let i = 0; i < input.length; i++) energy += input[i]! * input[i]!;
      const rms = Math.sqrt(energy / input.length);
      if (rms < SILENCE_RMS) {
        cap.silentFrames++;
        if (cap.silentFrames > SILENCE_HOLD) return;
      } else {
        cap.silentFrames = 0;
      }

      const pcm = new Int16Array(input.length);
      for (let i = 0; i < input.length; i++) {
        const s = Math.max(-1, Math.min(1, input[i]!));
        pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
      }
      if (cap.chunks.length >= (cap.rate === RELAY_RATE ? 1 : MAX_CHUNKS)) cap.chunks.shift();
      cap.chunks.push(pcm);
      flushWaiter(cap);
    };

    source.connect(node);
    node.connect(zero);
    zero.connect(ctx.destination);
  } catch {
    // Tab audio capture unavailable; video streaming continues unaffected.
  }
}

/** Starts capturing Chromium tab audio for `(tab, token)` while a phone watches it. */
export function startTabAudio(tab: string, token: unknown, guest: number, relay: boolean): void {
  stopTabAudio(tab);
  const cap: Capture = { tab, token, guest, muted: false, ended: false, rate: relay ? RELAY_RATE : TARGET_RATE, seq: 0, chunks: [], silentFrames: 0 };
  captures.set(tab, cap);
  void beginStream(cap);
}

/** Long-polls the next non-silent PCM chunk for `(tab, token)`, or `{ idle: true }` on timeout. */
export function pollTabAudio(tab: string, token: unknown): Promise<object> {
  const cap = captures.get(tab);
  if (!cap || cap.token !== token || cap.ended) return Promise.resolve({ ended: true });
  if (cap.chunks.length > 0) {
    return new Promise((resolve) => {
      cap.waiter = resolve;
      flushWaiter(cap);
    });
  }
  return new Promise((resolve) => {
    if (cap.waiter) {
      clearTimeout(cap.timer);
      cap.waiter({ ok: true, idle: true });
    }
    cap.waiter = resolve;
    cap.timer = setTimeout(() => {
      if (cap.waiter === resolve) {
        cap.waiter = undefined;
        cap.timer = undefined;
        resolve({ ok: true, idle: true });
      }
    }, POLL_TIMEOUT_MS);
  });
}

/** Mutes or unmutes phone audio capture; muting stops the tab capture stream so Mac audio resumes cleanly. */
export function muteTabAudio(tab: string, token: unknown, muted: boolean, guest: number): { ok: true } {
  const cap = captures.get(tab);
  if (!cap || cap.token !== token || cap.ended) return { ok: true };
  cap.muted = muted;
  cap.guest = guest;
  if (muted) {
    cap.chunks = [];
    releaseMedia(cap);
  } else if (!cap.stream) {
    void beginStream(cap);
  }
  return { ok: true };
}

/** Stops tab audio capture and wakes any pending poll so the daemon thread exits cleanly. */
export function stopTabAudio(tab: string, token?: unknown): void {
  const cap = captures.get(tab);
  if (!cap) return;
  if (token !== undefined && cap.token !== token) return;
  cap.ended = true;
  captures.delete(tab);
  releaseMedia(cap);
  if (cap.timer) {
    clearTimeout(cap.timer);
    cap.timer = undefined;
  }
  if (cap.waiter) {
    const resolve = cap.waiter;
    cap.waiter = undefined;
    resolve({ ended: true });
  }
}
