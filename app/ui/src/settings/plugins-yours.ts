import { useRef, useState } from "react";

import { errorText } from "../onboarding/api";
import type { Addon } from "../../../shared/plugins";
import type { Access, Device, PluginActions, Plugins } from "./plugins";
import { glide } from "./plugins-glide";

/** The user's library as the page shows it: each edit at once, then what Rust says; and the sign-ins going on. */
export function useYours(value: Plugins | null, actions: PluginActions) {
  // Shown over the page: an edit still on its way whatever page comes, then Rust's answer till a newer page.
  const [mine, setMine] = useState<{ over: Plugins | null | "any"; shown: Plugins } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [devices, setDevices] = useState<Record<string, Device>>({});
  const ops = useRef(0);
  const page = useRef(value);
  page.current = value;
  const tries = useRef<Record<string, number>>({});
  const shown = mine && (mine.over === "any" || mine.over === value) ? mine.shown : value;

  const change = async (next: Plugins, send: () => Promise<Plugins>) => {
    const op = ++ops.current;
    setFailed(null);
    const back = send();
    void glide(() => setMine({ over: "any", shown: next }));
    const show = (shown: Plugins) => op === ops.current && setMine({ over: page.current, shown });
    try {
      show(await back);
    } catch (cause) {
      if (op === ops.current) setFailed(errorText(cause));
      // Some of it may be done: what Rust has, not what was before.
      show(await actions.read());
    }
  };
  const edit = (key: string, next: (addon: Addon) => Addon, send: () => Promise<Plugins>) => shown && void change({ ...shown, addons: shown.addons.map((each) => (each.key === key ? next(each) : each)) }, send);

  /** Its one switch, or where and for whom it works. Turned on, what Rust had off in it comes back with its answer. */
  const set = (addon: Addon, patch: { on?: boolean } & Partial<Access>) =>
    edit(addon.key, (each) => ({ ...each, ...patch, parts: patch.on === undefined ? each.parts : each.parts.map((part) => ({ ...part, on: patch.on! })) }), () => actions.set(addon.key, patch));
  /** One part's. Turned on in a bundle that is off, it comes on alone. */
  const setPart = (addon: Addon, part: string, on: boolean) =>
    edit(addon.key, (each) => ({ ...each, on: each.on || on, parts: each.parts.map((one) => (one.key === part ? { ...one, on } : each.on ? one : { ...one, on: false })) }), () => actions.set(addon.key, { part, on }));
  /** All of it, or with `part` only that. */
  const taken = (removed: boolean) => (addon: Addon, part?: string) =>
    edit(addon.key, (each) => (part ? { ...each, parts: each.parts.map((one) => (one.key === part ? { ...one, removed } : one)) } : { ...each, removed }), () => (removed ? actions.remove : actions.restore)(addon.key, part));

  /** Shows what an add came back with; `also` changes with it, so the row is seen going up to yours. */
  const added = (back: Plugins, also: () => void) => {
    ops.current++;
    return glide(() => (setMine({ over: page.current, shown: back }), also()));
  };

  const clear = (key: string) => {
    setBusy(({ [key]: _, ...rest }) => rest);
    setDevices(({ [key]: _, ...rest }) => rest);
  };
  /** Runs `send` for a server with `word` on its row till it's done; Cancel moves its number on, so the one stopped ends quietly. */
  const work = async (key: string, word: string, send: () => Promise<unknown>) => {
    const mine = (tries.current[key] = (tries.current[key] ?? 0) + 1);
    setFailed(null);
    setBusy((now) => ({ ...now, [key]: word }));
    try {
      await send();
    } catch (cause) {
      if (tries.current[key] === mine) setFailed(errorText(cause));
    }
    if (tries.current[key] === mine) clear(key);
  };
  const signIn = (key: string, onDevice: () => void) => void work(key, "Waiting for your browser", () => actions.signIn(key, (device) => (setDevices((now) => ({ ...now, [key]: device })), onDevice())));
  const cancel = (key: string) => {
    tries.current[key] = (tries.current[key] ?? 0) + 1;
    clear(key);
    void actions.cancel(key).catch(() => {});
  };
  const retry = (key: string) => void work(key, "Trying again", actions.refresh);
  const signOut = (key: string) => void work(key, "Signing out", () => actions.signOut(key));

  return { shown, failed, setFailed, busy, devices, set, setPart, remove: taken(true), restore: taken(false), added, signIn, cancel, retry, signOut };
}
