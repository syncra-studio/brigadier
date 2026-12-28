import { useEffect, useState } from "react";

import { useOnline } from "../daemon";
import { errorText, run, useAgents } from "../onboarding/api";
import { dropExtensionPin } from "../sidebar/pin-store";
import type { App } from "./plugins-app";
import type { Found } from "./plugins-browse";
import type { Draft } from "./plugins-dialogs";
import { glide } from "./plugins-glide";
import type { ModActions } from "./plugins-integrations";
import type { Device } from "./plugins-through";
import type { Shown } from "./plugins-view";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import type { AgentPlugin, Item, Kind, Scope } from "../../../shared/plugins";

export type { Item, Kind, Scope } from "../../../shared/plugins";
/** One of Browse's catalog, shipped with Brigadier [D566, D569]: a service (its server, and the skills that come with it) or a skill from a GitHub repo; `installed` the library's key for it. */
export type Entry = {
  kind: Kind;
  id: string;
  name: string;
  line: string;
  about: string;
  maker: string;
  /** The column of Browse it stands in. */
  shelf: string;
  url?: string;
  website?: string;
  privacy?: string;
  skills?: { skill: string; name: string; line: string }[];
  app?: App;
  installed: string | null;
};
export type Plugins = { items: Item[]; projects: { id: string; name: string }[]; plugins?: AgentPlugin[]; catalog?: { entries: Entry[] } };

/** An agent's own sign-in step for a server; `here`: its CLI is installed, so the page can run it [D72]. */
export type Step = { agent: string; label: string; step: string; here: boolean };

export type PluginActions = {
  add: (draft: Draft & { on: true; scope: Scope }) => Promise<Plugins & { added?: string }>;
  install: (id: string, scope: Scope, clientId?: string) => Promise<Plugins & { added?: string }>;
  set: (key: string, change: { on?: boolean; scope?: Scope }) => Promise<Plugins>;
  remove: (key: string) => Promise<Plugins>;
  refresh: () => Promise<unknown>;
  signIn: (key: string, onDevice: (device: Device) => void) => Promise<unknown>;
  cancel: (key: string) => Promise<unknown>;
  signOut: (key: string) => Promise<unknown>;
  pickFolder: () => Promise<string | null>;
  show: (key: string) => Promise<Shown[]>;
  through: (key: string) => Promise<{ through?: string; line?: string; steps?: Step[]; failed?: string | null }>;
  signInThrough: (key: string, agent: string) => Promise<{ open?: string }>;
  cancelThrough: (key: string, agent: string) => Promise<unknown>;
  reveal: (key: string) => Promise<unknown>;
  browse: (kind: Kind, query: string) => Promise<Found[]>;
};

export { PLUGINS_ROWS, STATUS } from "../../../shared/plugins";

export const matches = (query: string, ...texts: string[]) => texts.join(" ").toLowerCase().includes(query.trim().toLowerCase());

let last: Plugins | null = null;
let lastMods: ModsPageData | null = null;
let chain: Promise<unknown> = Promise.resolve();
const send = (...args: string[]) => {
  const sent = chain.then(() => run(["plugins", ...args]) as Promise<Plugins>).then((page) => (last = page));
  chain = sent.catch(() => {});
  return sent;
};
const asked = () => run(["plugins", "ask"]).then((page) => (last = page as Plugins));
// This window at once, the other (Settings or the app) through its storage event.
const notifyVoice = () => (window.dispatchEvent(new Event("brigadier:voice-changed")), localStorage.setItem("voiceChanged", String(Date.now())));
const sendMods = (...args: string[]) =>
  run(["mods", ...args]).then((page) => {
    lastMods = page as ModsPageData;
    notifyVoice();
    return lastMods;
  });

/** Whether extension `id` is installed and turned on. */
export const isModOn = (mods: readonly ModItem[], id: string): boolean => mods.some((each) => each.id === id && each.installed && each.on);

/** Every extension, server and skill by name, for ⌘K: as last read, and read again as it opens. */
export function useExtensionNames(): { mods: ModItem[]; items: Item[] } {
  const online = useOnline();
  const [, reread] = useState(0);
  useEffect(() => {
    const again = () => reread((count) => count + 1);
    window.addEventListener("brigadier:voice-changed", again);
    if (online) {
      // What can't be read keeps its last names; the Plugins page says why.
      send().then(again, () => {});
      run(["mods"]).then((page) => ((lastMods = page as ModsPageData), again()), () => {});
    }
    return () => window.removeEventListener("brigadier:voice-changed", again);
  }, [online]);
  const mods = lastMods ? [...lastMods.installed, ...lastMods.catalog] : [];
  return { mods: [...new Map(mods.map((each) => [each.id, each])).values()], items: last?.items ?? [] };
}

/** What the Plugins page reads and does. */
export function usePlugins() {
  const online = useOnline();
  const agents = useAgents().list;
  const [value, setValue] = useState<Plugins | null>(last);
  const [mods, setMods] = useState<ModsPageData | null>(lastMods);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!online) return;
    setError(null);
    send().then(setValue, (cause) => setError(errorText(cause)));
    run(["mods"]).then((page) => setMods((lastMods = page as ModsPageData)), () => {});
    send("sync").then(setValue).then(asked).then(setValue, () => {});
  }, [online]);
  const downloading = mods?.installed.some((each) => each.status === "downloading");
  useEffect(() => {
    if (!online || !downloading) return;
    const timer = window.setInterval(() => {
      void run(["mods"]).then((page) => {
        setMods((lastMods = page as ModsPageData));
        notifyVoice();
      }, () => {});
    }, 500);
    return () => window.clearInterval(timer);
  }, [online, downloading]);
  const marks = Object.fromEntries((agents ?? []).map((agent) => [agent.label, agent.mark]));
  const actions: PluginActions = {
    add: (draft) => send("add", JSON.stringify(draft)),
    install: (id, scope, clientId = "") => send("install", id, JSON.stringify(scope), clientId),
    set: (key, change) => send("set", key, JSON.stringify(change)),
    remove: (key) => send("remove", key).then((page) => (dropExtensionPin(key), page)),
    refresh: () => {
      void run(["mods"]).then((page) => setMods((lastMods = page as ModsPageData)), () => {});
      return send("sync").then(asked).then((page) => glide(() => setValue(page)));
    },
    signIn: async (key, onDevice) => {
      const started = await run(["plugins", "signin", key]);
      if (typeof started.code === "string") onDevice({ code: started.code, page: String(started.url) });
      window.brigadier?.openLink(String(started.url));
      last = (await run(["plugins", "wait", key])) as Plugins;
      await glide(() => setValue(last));
    },
    cancel: (key) => send("cancel", key).then((page) => glide(() => setValue(page))),
    signOut: (key) => send("signout", key).then((page) => glide(() => setValue(page))),
    show: async (key) => (await run(["plugins", "show", key])).files as Shown[],
    through: (key) => run(["plugins", "through", key]),
    signInThrough: (key, agent) => run(["plugins", "through", key, "--sign-in", agent]),
    cancelThrough: (key, agent) => run(["plugins", "through", key, "--cancel", agent]),
    reveal: (key) => run(["plugins", "reveal", key]),
    pickFolder: async () => (await window.brigadier?.pickFolder()) ?? null,
    browse: async (kind, query) => (await run(["plugins", "browse", kind, query])).found as Found[],
  };
  const modActions: ModActions = {
    install: (id) => sendMods("install", id),
    set: (id, change) => sendMods("set", id, JSON.stringify(change)),
    remove: (id) => sendMods("remove", id).then((page) => (dropExtensionPin(`mod:${id}`), page)),
    reveal: (id) => run(["mods", "reveal", id]),
  };
  const onMods = (next: ModsPageData) => {
    lastMods = next;
    setMods(next);
    notifyVoice();
  };
  return { value, mods, onMods, error, offline: !online, marks, actions, modActions };
}
