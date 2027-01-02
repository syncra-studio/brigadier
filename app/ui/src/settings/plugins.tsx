import { useEffect, useState } from "react";

import { useOnline } from "../daemon";
import { errorText, run, useAgents } from "../onboarding/api";
import { dropExtensionPin } from "../sidebar/pin-store";
import type { App } from "./plugins-app";
import type { Found } from "./plugins-browse";
import type { Draft } from "./plugins-dialogs";
import { glide } from "./plugins-glide";
import type { ModActions } from "./plugins-integrations";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import type { Addon, AgentPlugin, Group, Item, Kind, Scope } from "../../../shared/plugins";

export type { Item, Kind, Scope } from "../../../shared/plugins";
/** One of Browse's catalog, shipped with Brigadier [D566, D569]: a service (its server, and the skills that come with it) or a skill from a GitHub repo; `installed` the library's key for it. */
export type Entry = {
  kind: Kind;
  id: string;
  name: string;
  line: string;
  about: string;
  maker: string;
  group: Group;
  url?: string;
  website?: string;
  privacy?: string;
  skills?: { skill: string; name: string; line: string }[];
  app?: App;
  installed: string | null;
};
export type Plugins = { items: Item[]; projects: { id: string; name: string }[]; plugins?: AgentPlugin[]; catalog?: { entries: Entry[] }; agents: { id: string; name: string }[]; addons: Addon[] };
/** Where an add-on works and who may use it: every project or agent, new ones too, or only these. */
export type Access = { scope: Scope; agents: string[] | null };
export const EVERYWHERE: Access = { scope: { all: true }, agents: null };

/** One file as Rust's `plugins show` says it: a skill's SKILL.md (`own` where the user added it). */
export type Shown = { name: string; path: string; text: string; own?: boolean };

/** A device sign-in's one-time code and the page it's entered on (GitHub's). */
export type Device = { code: string; page: string };

export type PluginActions = {
  add: (draft: Draft & { on: true; scope: Scope; agents?: string[] | null }) => Promise<Plugins & { added?: string }>;
  install: (id: string, scope: Scope, clientId?: string, agents?: string[] | null) => Promise<Plugins & { added?: string }>;
  /** An add-on's, or with `part` only that part's. */
  set: (key: string, change: { on?: boolean } & (Partial<Access> | { part: string })) => Promise<Plugins>;
  /** An add-on, or one part of it. */
  remove: (key: string, part?: string) => Promise<Plugins>;
  /** Puts back what was removed, as it was. */
  restore: (key: string, part?: string) => Promise<Plugins>;
  /** The library as Rust has it now; as last read, where it can't be. */
  read: () => Promise<Plugins>;
  refresh: () => Promise<unknown>;
  signIn: (key: string, onDevice: (device: Device) => void) => Promise<unknown>;
  cancel: (key: string) => Promise<unknown>;
  signOut: (key: string) => Promise<unknown>;
  pickFolder: () => Promise<string | null>;
  show: (key: string) => Promise<Shown[]>;
  reveal: (key: string) => Promise<unknown>;
  browse: (kind: Kind, query: string) => Promise<Found[]>;
};

export { PLUGINS_ROWS } from "../../../shared/plugins";

export const matches = (query: string, ...texts: string[]) => texts.join(" ").toLowerCase().includes(query.trim().toLowerCase());

let last: Plugins | null = null;
let lastMods: ModsPageData | null = null;
let chain: Promise<unknown> = Promise.resolve();
const send = (...args: string[]) => {
  const sent = chain.then(() => run(["plugins", ...args]) as Promise<Plugins>).then((page) => (last = page));
  chain = sent.catch(() => {});
  return sent;
};
/** Outside the chain, as it can take a while; the page is then read in turn, so no edit made meanwhile is lost. */
const asked = () => run(["plugins", "ask"]).then(() => send());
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

/** Every add-on and what Brigadier brings by name, for ⌘K: as last read, and read again as it opens. */
export function useExtensionNames(): { mods: ModItem[]; addons: Addon[] } {
  const online = useOnline();
  const [, reread] = useState(0);
  useEffect(() => {
    const again = () => reread((count) => count + 1);
    window.addEventListener("brigadier:voice-changed", again);
    if (online) {
      // What can't be read keeps its last names; the Add-ons page says why.
      send().then(again, () => {});
      run(["mods"]).then((page) => ((lastMods = page as ModsPageData), again()), () => {});
    }
    return () => window.removeEventListener("brigadier:voice-changed", again);
  }, [online]);
  const mods = lastMods ? [...lastMods.installed, ...lastMods.catalog] : [];
  return { mods: [...new Map(mods.map((each) => [each.id, each])).values()], addons: last?.addons.filter((each) => !each.removed) ?? [] };
}

/** What the Add-ons page reads and does. */
export function usePlugins() {
  const online = useOnline();
  const agents = useAgents().list;
  const [value, setValue] = useState<Plugins | null>(last);
  const [mods, setMods] = useState<ModsPageData | null>(lastMods);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!online) return;
    setError(null);
    send().then(setValue, (cause) => setError(errorText(cause)));
    run(["mods"]).then((page) => setMods((lastMods = page as ModsPageData)), () => {});
    send("sync").then(setValue).then(asked).then(setValue, () => {});
  }, [online, tries]);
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
  const marks = Object.fromEntries((agents ?? []).map((agent) => [agent.name, agent.mark]));
  const actions: PluginActions = {
    add: (draft) => send("add", JSON.stringify(draft)),
    install: (id, scope, clientId = "", agents = null) => send("install", id, JSON.stringify(scope), clientId, JSON.stringify(agents)),
    set: (key, change) => send("set", key, JSON.stringify(change)),
    remove: (key, part) => send("remove", key, ...(part ? [part] : [])),
    restore: (key, part) => send("restore", key, ...(part ? [part] : [])),
    read: () => send().catch(() => last!),
    refresh: () => {
      void run(["mods"]).then((page) => setMods((lastMods = page as ModsPageData)), () => {});
      return send("sync").then(asked).then((page) => glide(() => setValue(page)));
    },
    signIn: async (key, onDevice) => {
      const started = await run(["plugins", "signin", key]);
      if (typeof started.code === "string") onDevice({ code: started.code, page: String(started.url) });
      window.brigadier?.openLink(String(started.url));
      await run(["plugins", "wait", key]);
      const page = await send();
      await glide(() => setValue(page));
    },
    // At once, not after the edits before it.
    cancel: (key) => run(["plugins", "cancel", key]).then(() => send()).then((page) => glide(() => setValue(page))),
    signOut: (key) => send("signout", key).then((page) => glide(() => setValue(page))),
    show: async (key) => (await run(["plugins", "show", key])).files as Shown[],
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
  return { value, mods, onMods, error, onRetry: () => setTries((last) => last + 1), offline: !online, marks, actions, modActions };
}
