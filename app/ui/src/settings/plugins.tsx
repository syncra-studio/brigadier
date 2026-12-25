import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { useOnline } from "../daemon";
import { errorText, run, useAgents } from "../onboarding/api";
import { Plus } from "../icons";
import { dropExtensionPin } from "../sidebar/pin-store";
import { SearchField } from "./archived-toolbar";
import { SettingsPage } from "./parts";
import { type AddFirst, AddDialog, type Draft, InstallDialog, RemoveDialog, StartDialog } from "./plugins-dialogs";
import type { Found } from "./plugins-browse";
import { AddCatalog, CapsList } from "./plugins-list";
import { setCapsView, useCapsView } from "./plugins-nav";
import { DetailsPage, type Device } from "./plugins-details";
import { AddIntegrationDialog, IntegrationDetailsPage, type ModActions } from "./plugins-integrations";
import { PluginMark } from "./plugins-marks";
import { type Shown, ViewDialog } from "./plugins-view";
import type { App } from "./plugins-app";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { type Item, type Kind, PLUGINS_LINE, type Scope } from "../../../shared/plugins";

export type { Item, Kind, Scope } from "../../../shared/plugins";
/** One of Browse's catalog, shipped with Brigadier [D566, D569]: a service (its server, and the skills that come with it) or a skill from a GitHub repo; `installed` the library's key for it. */
export type Entry = {
  kind: Kind;
  id: string;
  name: string;
  line: string;
  about: string;
  maker: string;
  category: string;
  popular?: boolean;
  url?: string;
  website?: string;
  privacy?: string;
  skills?: { skill: string; name: string; line: string }[];
  app?: App;
  installed: string | null;
};
export type Plugins = { items: Item[]; projects: { id: string; name: string }[]; catalog?: { categories: string[]; entries: Entry[] } };

/** An agent's own sign-in step for a server; `here`: its CLI is installed, so the page can run it [D72]. */
export type Step = { agent: string; label: string; step: string; here: boolean };

export type PluginActions = {
  add: (draft: Draft & { on: true; scope: Scope }) => Promise<Plugins & { added?: string }>;
  install: (id: string, scope: Scope, clientId?: string) => Promise<Plugins & { added?: string }>;
  set: (key: string, change: { on?: boolean; scope?: Scope }) => Promise<Plugins>;
  remove: (key: string) => Promise<Plugins>;
  refresh: () => Promise<Plugins>;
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

type Open =
  | { type: "add"; remote: boolean; first?: AddFirst; added?: () => void }
  | { type: "remove"; key: string }
  | { type: "start"; keys: string[] }
  | { type: "catalog"; entry: Entry; own?: boolean }
  | { type: "sign-in"; key: string }
  | { type: "view"; key: string; title: string; kind: Kind; at?: string };

export const markOf = (entry: Entry) => ({ kind: entry.kind, name: entry.name, detail: entry.url ?? "", logo: entry.id });
export const inCategory = (entry: Entry, category: string) => (category === "Popular" ? Boolean(entry.popular) : entry.category === category);

/** Extensions in the main window's sheet: Browse is its page, and `title` names the list. */
export function ExtensionsPage({
  value,
  mods,
  onMods,
  error,
  offline = false,
  marks,
  actions,
  modActions,
  detail,
  onDetail,
  remote,
  title = "Extensions",
  onShown,
}: {
  value: Plugins | null;
  mods: ModsPageData | null;
  onMods: (next: ModsPageData) => void;
  error?: string | null;
  offline?: boolean;
  marks: Record<string, string | null>;
  actions: PluginActions;
  modActions: ModActions;
  detail: string | null;
  onDetail: (key: string | null) => void;
  remote: boolean;
  title?: string;
  onShown?: (shown: Plugins | null) => void;
}) {
  const { show, add } = useCapsView();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [mine, setMine] = useState<{ base: Plugins; shown: Plugins } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [installingMod, setInstallingMod] = useState<string | null>(null);
  const ops = useRef(0);
  const confirmed = useRef<{ base: Plugins; shown: Plugins } | null>(null);
  const shown = mine && mine.base === value ? mine.shown : value;
  useEffect(() => onShown?.(shown), [shown]);

  const change = (next: Plugins, send: () => Promise<Plugins>): Promise<boolean> => {
    if (!value || !shown) return Promise.resolve(false);
    const op = ++ops.current;
    const base = value;
    setMine({ base, shown: next });
    setFailed(null);
    return send().then(
      (back) => {
        confirmed.current = { base, shown: back };
        if (op === ops.current) setMine(confirmed.current);
        return true;
      },
      (cause: unknown) => {
        if (op === ops.current) {
          setMine(confirmed.current?.base === value ? confirmed.current : null);
          setFailed(errorText(cause));
        }
        return false;
      },
    );
  };
  const withItem = (key: string, patch: Partial<Item>) =>
    shown && { ...shown, items: shown.items.map((item) => (item.key === key || (item.kind === "skill" && key === `skillset:${item.with ?? item.set}`) ? { ...item, ...patch } : item)) };
  const set = (key: string, patch: { on?: boolean; scope?: Scope }) => void change(withItem(key, patch)!, () => actions.set(key, patch));
  // Any server a project's own file names waits for the user's yes before any of its row is switched on [D418].
  const onSwitch = (keys: string[], on: boolean) => (on && shown?.items.some((each) => keys.includes(each.key) && each.repo) ? setOpen({ type: "start", keys }) : keys.forEach((key) => set(key, { on })));
  const remove = (key: string) => {
    if (!shown) return Promise.resolve(false);
    return change({ ...shown, items: shown.items.filter((item) => item.key !== key) }, () => actions.remove(key)).then((done) => {
      if (done) onDetail(null);
      return done;
    });
  };
  const onInstallMod = (mod: ModItem) => {
    if (installingMod) return;
    setFailed(null);
    setInstallingMod(mod.id);
    void modActions
      .install(mod.id)
      .then((next) => {
        onMods(next);
        onDetail(`mod:${mod.id}`);
      })
      .catch((cause: unknown) => setFailed(errorText(cause)))
      .finally(() => setInstallingMod(null));
  };
  const onSwitchMod = (id: string, on: boolean) => {
    setFailed(null);
    if (mods) onMods({ ...mods, installed: mods.installed.map((each) => (each.id === id ? { ...each, on } : each)) });
    void modActions.set(id, { on }).then(onMods, (cause: unknown) => setFailed(errorText(cause)));
  };

  const entries = shown?.catalog?.entries ?? [];
  const modId = detail?.startsWith("mod:") ? detail.slice(4) : null;
  const modDetail = modId ? (mods?.installed.find((each) => each.id === modId) ?? mods?.catalog.find((each) => each.id === modId) ?? null) : null;
  const asked = detail?.startsWith("catalog:") ? entries.find((each) => `catalog:${each.id}` === detail) : undefined;
  const item = shown?.items.find((each) => each.key === (asked ? asked.installed : detail));
  const entry = asked ?? entries.find((each) => each.id === item?.catalog && each.kind === item.kind);
  const installed = (back: Plugins & { added?: string }) => {
    setMine((confirmed.current = { base: value!, shown: back }));
    const added = back.items.find((each) => each.key === back.added);
    return added?.sign_in === "brigadier" && !added.signed_in ? added.key : null;
  };
  const close = () => setOpen(null);
  const toAdd = () => setCapsView({ add: "catalog" });
  const unadd = () => setCapsView({ add: null });
  let page;
  const controls = (
    <>
      <div className="flex w-64 min-w-28">
        <SearchField label="Search capabilities" value={query} onChange={setQuery} />
      </div>
      <Button size="sm" disabled={!shown} onClick={toAdd}>
        <Plus aria-hidden />
        Add
      </Button>
    </>
  );
  const onEntry = { onOpen: (entry: Entry) => onDetail(`catalog:${entry.id}`), onInstall: (entry: Entry) => setOpen({ type: "catalog", entry }) };
  const catalog = shown && (
    <AddCatalog
      value={shown}
      mods={mods}
      browse={actions.browse}
      onEntry={onEntry}
      onOpen={onDetail}
      onAdd={(first, added) => setOpen({ type: "add", remote, first, added })}
      onOpenMod={(id) => onDetail(`mod:${id}`)}
      onInstallMod={onInstallMod}
      installingMod={installingMod}
      onWay={(way) => setOpen({ type: "add", remote, first: { form: { kind: way === "folder" ? "skill" : "server", remote } } })}
    />
  );
  if (modDetail) {
    page = <IntegrationDetailsPage mod={modDetail} projects={mods?.projects ?? shown?.projects ?? []} actions={modActions} onBack={() => onDetail(null)} onChange={onMods} />;
  } else if (shown && (item || asked)) {
    page = (
      <DetailsPage
        value={shown}
        item={item}
        entry={entry}
        marks={marks}
        actions={actions}
        onInstall={(own) => entry && setOpen({ type: "catalog", entry, own })}
        onScope={(scope) => item && set(item.key, { scope })}
        onSwitch={(on) => item && onSwitch([item.key], on)}
        onRemove={() => item && setOpen({ type: "remove", key: item.key })}
        onView={(key, kind, at) => setOpen({ type: "view", key, kind, at, title: entry?.name ?? item?.name ?? key })}
      />
    );
  } else if (add === "catalog" && shown) {
    page = catalog;
  } else {
    page = (
      <SettingsPage title={title} description={PLUGINS_LINE} actions={controls}>
        {!shown ? (
          error ? (
            <ErrorLine error={error} className="py-6 text-center" />
          ) : (
            <p role="status" className="py-6 text-center text-label text-quiet-foreground">
              Loading capabilities…
            </p>
          )
        ) : (
          <CapsList
            value={shown}
            mods={mods}
            show={show}
            query={query}
            installingMod={installingMod}
            actions={{
              onOpen: onDetail,
              onSwitch,
              onSignIn: (key) => setOpen({ type: "sign-in", key }),
              onOpenMod: (id) => onDetail(`mod:${id}`),
              onSwitchMod,
              onInstallMod,
              onAdd: toAdd,
            }}
          />
        )}
      </SettingsPage>
    );
  }
  const target = open?.type === "remove" ? shown?.items.find((each) => each.key === open.key) : undefined;
  const signing = open?.type === "sign-in" ? shown?.items.find((each) => each.key === open.key) : undefined;
  const start = open?.type === "start" ? shown?.items.filter((each) => open.keys.includes(each.key)) : undefined;
  return (
    <div className="@container relative flex h-full min-w-0 flex-1">
      <div inert={offline} className={cx("flex min-w-0 flex-1", offline && "opacity-disabled")}>
        {page}
      </div>
      <ErrorLine error={failed} className="absolute inset-x-5 bottom-4 bg-background" />
      {add === "extension" && <AddIntegrationDialog projects={mods?.projects ?? shown?.projects ?? []} actions={modActions} onAdded={(next) => (onMods(next), setCapsView({ show: "extension" }))} onClose={unadd} />}
      {signing && shown && (
        <InstallDialog
          name={signing.name}
          mark={<PluginMark item={{ ...signing, logo: signing.catalog, icon: signing.icon }} large />}
          line=""
          projects={shown.projects}
          install={null}
          signKey={signing.key}
          actions={actions}
          onClose={close}
        />
      )}
      {((open?.type === "add" && shown) || ((add === "folder" || add === "server") && shown)) && (
        <AddDialog
          key={open?.type === "add" ? "found" : add!}
          remote={remote}
          first={open?.type === "add" ? open.first : { form: { kind: add === "folder" ? "skill" : "server", remote } }}
          projects={shown.projects}
          pickFolder={actions.pickFolder}
          onAdd={(draft) =>
            actions.add(draft).then(
              (back) => {
                if (open?.type === "add") open.added?.();
                return installed(back);
              },
              (cause: unknown) => {
                setFailed(errorText(cause));
                throw cause;
              },
            )
          }
          actions={actions}
          onClose={() => (close(), add !== "catalog" && unadd())}
        />
      )}
      {open?.type === "catalog" && shown && (
        <InstallDialog
          name={open.entry.name}
          mark={<PluginMark item={markOf(open.entry)} large />}
          line={open.entry.app ? `Choose how your agents reach ${open.entry.name}.` : open.entry.skills?.length ? `Comes with its server and ${open.entry.skills.length} skills, for every agent.` : "Every agent gets it, in the projects you pick."}
          projects={shown.projects}
          app={open.entry.app}
          own={open.own}
          install={(scope, clientId) => actions.install(open.entry.id, scope, clientId).then(installed)}
          actions={actions}
          onClose={close}
        />
      )}
      {open?.type === "view" && <ViewDialog title={open.title} kind={open.kind} at={open.at} read={() => actions.show(open.key)} reveal={(name) => actions.reveal(`skill:${name}`)} onClose={close} />}
      {start?.length ? <StartDialog items={start} onStart={() => (start.forEach((each) => set(each.key, { on: true })), close())} onClose={close} /> : null}
      {target && (
        <RemoveDialog
          item={target}
          onRemove={() => {
            void remove(target.key);
            close();
          }}
          onClose={close}
        />
      )}
    </div>
  );
}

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

/** Every extension, server and skill by name, for ⌘K: as last read, and read again as it opens. */
export function useExtensionNames(): { mods: ModItem[]; items: Item[] } {
  const online = useOnline();
  const [, reread] = useState(0);
  useEffect(() => {
    if (!online) return;
    const again = () => reread((count) => count + 1);
    // What can't be read keeps its last names; Extensions' page says why.
    send().then(again, () => {});
    run(["mods"]).then((page) => ((lastMods = page as ModsPageData), again()), () => {});
  }, [online]);
  const mods = lastMods ? [...lastMods.installed, ...lastMods.catalog] : [];
  return { mods: [...new Map(mods.map((each) => [each.id, each])).values()], items: last?.items ?? [] };
}

/** What Extensions' page reads and does, for its sheet. */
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
      return send("sync").then((page) => (void asked().then(setValue, () => {}), page));
    },
    signIn: async (key, onDevice) => {
      const started = await run(["plugins", "signin", key]);
      if (typeof started.code === "string") onDevice({ code: started.code, page: String(started.url) });
      window.brigadier?.openLink(String(started.url));
      setValue((last = (await run(["plugins", "wait", key])) as Plugins));
    },
    cancel: (key) => send("cancel", key).then(setValue),
    signOut: (key) => send("signout", key).then(setValue),
    show: async (key) => (await run(["plugins", "show", key])).files as Shown[],
    through: (key) => run(["plugins", "through", key]),
    signInThrough: (key, agent) => run(["plugins", "through", key, "--sign-in", agent]),
    cancelThrough: (key, agent) => run(["plugins", "through", key, "--cancel", agent]),
    reveal: (key) => run(["plugins", "reveal", key]),
    pickFolder: async () => (await window.brigadier?.pickFolder()) ?? null,
    browse: async (kind, query) => (await run(["plugins", "browse", kind, query])).found as Found[],
  };
  const modActions: ModActions = {
    install: (id, scope) => (scope ? sendMods("install", id, JSON.stringify(scope)) : sendMods("install", id)),
    add: (draft) => sendMods("add", JSON.stringify(draft)),
    set: (id, change) => sendMods("set", id, JSON.stringify(change)),
    remove: (id) => sendMods("remove", id).then((page) => (dropExtensionPin(`mod:${id}`), page)),
    reveal: (id) => run(["mods", "reveal", id]),
    pickFolder: async () => (await window.brigadier?.pickFolder()) ?? null,
  };
  const onMods = (next: ModsPageData) => {
    lastMods = next;
    setMods(next);
  };
  return { value, mods, onMods, error, offline: !online, marks, actions, modActions, remote: true };
}
