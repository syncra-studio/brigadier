import { useEffect } from "react";

import { useLid as useDaemonLid } from "../daemon-hooks";
import { announce, errorText, run, store } from "../onboarding/api";
import { changesOver, chatLayout, type LidState, type Settings, lidHint } from "../../../shared/settings";

export { lidHint };

export type { Settings } from "../../../shared/settings";

const settings = store<{ value?: Settings; error?: string }>({});
export const useSettings = settings.use;
export const getSettings = () => settings.get().value;

const changes = changesOver(store<Settings | undefined>(undefined), (value) => value && settings.set({ value }));
let saving: Promise<unknown> = Promise.resolve();
let reading = 0;

/** A later read or local save takes precedence. */
export async function loadSettings(): Promise<void> {
  if (changes.busy()) return;
  const request = ++reading;
  await run(["settings"]).then(
    (reply) => { if (request === reading) changes.land(reply as Settings); },
    (cause) => { if (request === reading && !settings.get().value) settings.set({ error: errorText(cause) }); },
  );
}

/** Shown at once; the caller says why one failed. */
export const setSetting = <K extends keyof Settings>(key: K, value: Settings[K]) => saveShown({ [key]: value }, ["settings", key, String(value)]);

/** Typing in a box that saves itself is saved once it pauses this long. */
const AUTOSAVE_MS = 800;
const SAVED_MS = 2000;

/** Each text's words not saved yet and why, kept past its page: a save that fails as it goes shows when it's back. */
type Typed = { draft: string | null; error: string | null; saved: boolean };
const NOT_TYPED: Typed = { draft: null, error: null, saved: false };
const typed = store<Record<string, Typed>>({});
const typedOf = (key: string) => typed.get()[key] ?? NOT_TYPED;
const putTyped = (key: string, change: Partial<Typed>) => typed.set({ ...typed.get(), [key]: { ...typedOf(key), ...change } });

function saveTyped(key: string, send: (text: string) => Promise<unknown>) {
  const { draft } = typedOf(key);
  if (draft === null) return;
  putTyped(key, { error: null });
  send(draft).then(
    // Typing on while it saves keeps what's typed since.
    () => putTyped(key, { saved: true, error: null, ...(typedOf(key).draft === draft && { draft: null }) }),
    (cause) => putTyped(key, { error: errorText(cause) }),
  );
}

/** A text as typed over `kept`, saved with `send` as its page goes, on `save`, and with `autosave` once typing pauses; `saved` for a moment after. */
export function useTyped(key: string, kept: string, send: (text: string) => Promise<unknown>, autosave = false) {
  const { draft, error, saved } = typed.use()[key] ?? NOT_TYPED;
  const save = () => saveTyped(key, send);
  useEffect(() => {
    if (draft === null) return;
    putTyped(key, { saved: false });
    if (!autosave) return;
    const timer = setTimeout(save, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [draft]);
  useEffect(() => {
    if (!saved) return;
    const timer = setTimeout(() => putTyped(key, { saved: false }), SAVED_MS);
    return () => clearTimeout(timer);
  }, [saved]);
  // Leaving the page saves what was typed.
  useEffect(() => save, []);
  return { text: draft ?? kept, typing: draft !== null, type: (draft: string) => putTyped(key, { draft }), save, undo: () => putTyped(key, NOT_TYPED), saved, error };
}

export const setChatLayout = (mode: Settings["message_layout"]) => saveShown(chatLayout(mode), ["settings", "chat-layout", mode]);

addEventListener("storage", (event) => event.key === "settingsSaved" && void loadSettings());

async function saveShown(change: Partial<Settings>, args: string[]): Promise<void> {
  reading++;
  const settle = changes.add((was) => was && { ...was, ...change });
  const save = saving.then(() => run(args));
  saving = save.catch(() => undefined);
  let reply: Settings | undefined;
  try {
    reply = (await save) as Settings;
    // Other windows read them again; here the pickers do, and loadSettings skips while this change is pending.
    announce("settingsSaved", `${Object.keys(change)} ${Date.now()}`);
  } finally {
    settle(Boolean(reply), reply);
  }
}

/** With the lid closed too, as the daemon pushes it: held now, this discharge's low-battery warning, and the sleep a low battery brought, until seen. */
export type LidHold = { held: boolean; warned: { at: number; percent: number } | null; slept: { at: number; percent: number } | null };
const lid = store<{ state?: LidState; settingUp?: boolean }>({});
/** Asked again as the daemon takes the lid's hold or lets it go, so a hint on screen stays true. */
export function useLid() {
  const held = useDaemonLid()?.held;
  useEffect(() => {
    if (held !== undefined) loadLid();
  }, [held]);
  return lid.use();
}

/** Asked as the Power row or the Keep awake menu shows; a failure keeps what was shown. */
function loadLid(): void {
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
