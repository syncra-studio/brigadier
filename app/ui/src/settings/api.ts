import { useEffect } from "react";

import { useDaemon } from "../daemon";
import { errorText, run, store } from "../onboarding/api";
import { type LidState, type Settings, lidHint } from "../../../shared/settings";

export { lidHint };

export type { LidState, Settings } from "../../../shared/settings";

const settings = store<{ value?: Settings; error?: string }>({});
export const useSettings = settings.use;
export const getSettings = () => settings.get().value;

// Rust's last word, and the changes still on their way, oldest first: what's shown is the one with the others on top.
let confirmed: Settings | undefined;
const pending: Partial<Settings>[] = [];
let saving: Promise<unknown> = Promise.resolve();
let reading = 0;
const show = () => confirmed && settings.set({ value: pending.reduce<Settings>((all, change) => ({ ...all, ...change }), confirmed) });

/** A later read or local save takes precedence. */
export async function loadSettings(): Promise<void> {
  if (pending.length) return;
  const request = ++reading;
  await run(["settings"]).then(
    (reply) => {
      if (request !== reading) return;
      confirmed = reply as Settings;
      show();
    },
    (cause) => { if (request === reading && !settings.get().value) settings.set({ error: errorText(cause) }); },
  );
}

/**
 * Shown at once, saved one at a time so Rust's replies come in order; each reply keeps the changes still pending on
 * top, and a failure drops only its own change, and the caller says why [D30].
 */
export const setSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => saveShown({ [key]: value }, ["settings", key, String(value)]);

/** Bubbles or Stacked: the thread's width and its messages in one save, so a failure never leaves them apart [D914, D915]. */
export const setChatLayout = (mode: Settings["message_layout"]) =>
  saveShown({ thread_width: mode === "bubbles" ? "centered" : "full", message_layout: mode }, ["settings", "chat-layout", mode]);

/** Stars a model in the model picker, or takes its star off: shown at once, saved as `setSetting`. */
export function setStar(provider: string, id: string, on: boolean): Promise<void> {
  const model = `${provider}/${id}`;
  const others = (getSettings()?.models_starred ?? []).filter((each) => each !== model);
  return saveShown({ models_starred: on ? [...others, model] : others }, ["settings", "star", provider, id, on ? "on" : "off"]);
}

addEventListener("storage", (event) => event.key === "settingsSaved" && void loadSettings());

async function saveShown(change: Partial<Settings>, args: string[]): Promise<void> {
  reading++;
  pending.push(change);
  show();
  const save = saving.then(() => run(args));
  saving = save.catch(() => undefined);
  try {
    confirmed = (await save) as Settings;
    // The other window (Settings or the app) reads them again, as its storage event says.
    localStorage.setItem("settingsSaved", `${Object.keys(change)} ${Date.now()}`);
  } finally {
    pending.splice(pending.indexOf(change), 1);
    show();
  }
}

/** With the lid closed too, as the daemon pushes it: held now, this discharge's low-battery warning, and the sleep a low battery brought, until seen. */
export type LidHold = { held: boolean; warned: { at: number; percent: number } | null; slept: { at: number; percent: number } | null };
const lid = store<{ state?: LidState; settingUp?: boolean }>({});
/** Asked again as the daemon takes the lid's hold or lets it go, so a hint on screen stays true. */
export function useLid() {
  const held = useDaemon().lid?.held;
  useEffect(() => {
    if (held !== undefined) loadLid();
  }, [held]);
  return lid.use();
}

/** Asked as the Power row or the Keep awake menu shows; a failure keeps what was shown. */
export function loadLid(): void {
  run(["awake", "lid"]).then(
    (reply) => lid.set({ ...lid.get(), state: reply.lid as LidState }),
    (cause: unknown) => console.error(cause),
  );
}

/** Whether the lid's rows show: where Rust has a hold for it, which macOS always has, so it shows there before Rust answers. */
export const lidShown = (state: LidState | undefined): boolean => (state === undefined ? window.brigadier?.platform === "darwin" : state !== "unsupported");

/** The user has seen that a low battery slept the computer: Rust's next list drops it. */
export function seenSlept(at: number): void {
  run(["awake", "lid-seen", String(at)]).catch((cause: unknown) => console.error(cause));
}

let inSetup = false;

/** On or off; the first time on asks for the administrator password once, and without it stays off, as the old app. */
export async function setLid(on: boolean): Promise<void> {
  // Not yet known counts as no rule: Rust's lid-setup asks only when there isn't one.
  const state = lid.get().state;
  if (on && state !== "ready" && state !== "low") {
    // Before the switch shows waiting, a second click would set up twice, and its save could undo a later off.
    if (inSetup) return;
    inSetup = true;
    // Only a setup that takes a moment shows waiting: a rule already there answers at once, with no flash.
    const waiting = setTimeout(() => lid.set({ ...lid.get(), settingUp: true }), 300);
    try {
      lid.set({ state: (await run(["awake", "lid-setup"])).lid as LidState });
    } finally {
      clearTimeout(waiting);
      inSetup = false;
      lid.set({ ...lid.get(), settingUp: false });
    }
  }
  await setSetting("awake_lid", on);
  // The daemon applies it on its next pass.
  setTimeout(loadLid, 1000);
}
