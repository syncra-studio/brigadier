import { useRef, useState } from "react";

import { errorText } from "../onboarding/api";
import type { Item, PluginActions, Plugins, Scope } from "./plugins";
import { glide } from "./plugins-glide";
import type { Device } from "./plugins-through";
import { scopesOf, type Thing } from "./plugins-things";

/** The user's library as the page shows it: each edit at once, then what Rust says; and the sign-ins going on. */
export function useYours(value: Plugins | null, actions: PluginActions) {
  const [mine, setMine] = useState<{ base: Plugins; shown: Plugins } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [devices, setDevices] = useState<Record<string, Device>>({});
  const ops = useRef(0);
  const confirmed = useRef<{ base: Plugins; shown: Plugins } | null>(null);
  const tries = useRef<Record<string, number>>({});
  const shown = mine && mine.base === value ? mine.shown : value;

  const change = async (next: Plugins, send: () => Promise<Plugins>): Promise<boolean> => {
    const op = ++ops.current;
    const base = value!;
    setFailed(null);
    const back = send();
    void glide(() => setMine({ base, shown: next }));
    try {
      confirmed.current = { base, shown: await back };
      if (op === ops.current) setMine(confirmed.current);
      return true;
    } catch (cause) {
      if (op === ops.current) {
        setMine(confirmed.current?.base === value ? confirmed.current : null);
        setFailed(errorText(cause));
      }
      return false;
    }
  };
  /** Each in turn; Rust's last answer has them all. */
  const inTurn = (keys: string[], send: (key: string) => Promise<Plugins>) => () => keys.slice(1).reduce((before, key) => before.then(() => send(key)), send(keys[0]!));

  const set = (thing: Pick<Thing, "keys" | "items" | "plugin">, patch: { on?: boolean; scope?: Scope }) => {
    if (!shown) return;
    const held = new Set(thing.items.map((each) => each.key));
    const next = {
      ...shown,
      items: shown.items.map((each) => (held.has(each.key) ? { ...each, ...patch } : each)),
      plugins: shown.plugins?.map((each) => (each.key === thing.plugin?.key ? { ...each, ...patch } : each)),
    };
    void change(next, inTurn(thing.keys, (key) => actions.set(key, patch)));
  };

  /** Changes where it works; items that work in different places each keep their own. */
  const rescope = (thing: Thing, to: (scope: Scope) => Scope) => {
    if (!shown) return;
    const next = scopesOf(thing).map(to);
    if (next.every((each) => JSON.stringify(each) === JSON.stringify(next[0]))) return set(thing, { scope: next[0] });
    const by = new Map(thing.items.map((each, at) => [each.key, next[at]!]));
    void change({ ...shown, items: shown.items.map((each) => ({ ...each, scope: by.get(each.key) ?? each.scope })) }, inTurn([...by.keys()], (key) => actions.set(key, { scope: by.get(key) })));
  };

  /** Removing a service's server takes its skills with it; a set goes skill by skill. */
  const remove = (thing: Thing) => {
    if (!shown) return;
    const held = new Set(thing.items.map((each) => each.key));
    const servers = thing.items.filter((each) => each.kind === "server");
    void change({ ...shown, items: shown.items.filter((each) => !held.has(each.key)) }, inTurn((servers.length ? servers : thing.items).map((each) => each.key), actions.remove));
  };

  /** Shows what an add came back with; `also` changes with it, so the row is seen going up to yours. */
  const added = (back: Plugins, also: () => void) => {
    confirmed.current = { base: value!, shown: back };
    ops.current++;
    return glide(() => (setMine(confirmed.current), also()));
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
  const signIn = (item: Item, onDevice: () => void) => void work(item.key, "Finish in your browser", () => actions.signIn(item.key, (device) => (setDevices((now) => ({ ...now, [item.key]: device })), onDevice())));
  const cancel = (key: string) => {
    tries.current[key] = (tries.current[key] ?? 0) + 1;
    clear(key);
    void actions.cancel(key).catch(() => {});
  };
  const retry = (item: Item) => void work(item.key, "Trying again", actions.refresh);
  const signOut = (item: Item) => void work(item.key, "Signing out", () => actions.signOut(item.key));

  return { shown, failed, setFailed, busy, devices, set, rescope, remove, added, signIn, cancel, retry, signOut };
}
