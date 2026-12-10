import { useEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { ErrorLine } from "../components/error-line";
import { Segmented } from "../components/segmented";
import { useDaemon } from "../daemon";
import { errorText, run, useAgents } from "../onboarding/api";
import { ChevronDown, Mcp, Plugin, Reload, ToolsSkills } from "../icons";
import { SearchField } from "./archived-toolbar";
import { SettingsPage } from "./parts";
import { type AddFirst, AddDialog, type Draft, InstallDialog, RemoveDialog, StartDialog } from "./plugins-dialogs";
import { BrowseTab, entryRow, type Found, PickGrid, SearchResults } from "./plugins-browse";
import { MyTab } from "./plugins-mine";
import { DetailsPage, type Device } from "./plugins-details";
import { AddIntegrationDialog, IntegrationDetailsPage, IntegrationsTab, type ModActions } from "./plugins-integrations";
import { PluginMark } from "./plugins-marks";
import { type Shown, ViewDialog } from "./plugins-view";
import type { App } from "./plugins-app";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { type Item, type Kind, PLUGINS_LINE, type Scope } from "../../../shared/plugins";

export type { Item, Kind, Scope, Status } from "../../../shared/plugins";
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

/** Capabilities tabs: Browse · Integrations · Skills · MCPs. */
export type Tab = "browse" | "integration" | "skill" | "server";
export const TAB_LABEL: Record<Tab, string> = { browse: "Browse", integration: "Integrations", skill: "Skills", server: "MCPs" };
const TABS: Tab[] = ["browse", "integration", "skill", "server"];
export { PLUGINS_ROWS, STATUS, chipOf } from "../../../shared/plugins";

export const matches = (query: string, ...texts: string[]) => texts.join(" ").toLowerCase().includes(query.trim().toLowerCase());

type Open =
  | { type: "add"; remote: boolean; first?: AddFirst; added?: () => void }
  | { type: "add-mod" }
  | { type: "remove"; key: string }
  | { type: "start"; key: string }
  | { type: "catalog"; entry: Entry; own?: boolean }
  | { type: "view"; key: string; title: string; kind: Kind; at?: string };

export const markOf = (entry: Entry) => ({ kind: entry.kind, name: entry.name, detail: entry.url ?? "", logo: entry.id });
export const inCategory = (entry: Entry, category: string) => (category === "Popular" ? Boolean(entry.popular) : entry.category === category);

function CapabilitiesPage({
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
  tab: firstTab = "browse",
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
  tab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(() => (detail?.startsWith("mod:") ? "integration" : value?.items.find((item) => item.key === detail)?.kind ?? firstTab));
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<Open | null>(null);
  const [checking, setChecking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [mine, setMine] = useState<{ base: Plugins; shown: Plugins } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const ops = useRef(0);
  const confirmed = useRef<{ base: Plugins; shown: Plugins } | null>(null);
  const shown = mine && mine.base === value ? mine.shown : value;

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
  const onSwitch = (key: string, on: boolean) => (on && shown?.items.find((each) => each.key === key)?.repo ? setOpen({ type: "start", key }) : set(key, { on }));
  const remove = (key: string) => {
    if (!shown) return Promise.resolve(false);
    return change({ ...shown, items: shown.items.filter((item) => item.key !== key) }, () => actions.remove(key)).then((done) => {
      if (done) onDetail(null);
      return done;
    });
  };
  const refresh = () => {
    if (!shown || checking) return;
    const before = new Set(shown.items.map((item) => item.key));
    setChecking(true);
    void change(shown, async () => {
      const back = await actions.refresh();
      const found = back.items.filter((item) => !before.has(item.key));
      const connections = (page: Plugins) => page.items.map((item) => item.connections);
      const changed = JSON.stringify(connections(shown)) !== JSON.stringify(connections(back));
      setSaid(found.length ? `Found on this machine and installed: ${found.map((item) => item.name).join(", ")}.` : changed ? "Updated connections." : "Nothing changed. There are no new skills or MCP servers on this machine.");
      return back;
    }).finally(() => setChecking(false));
  };

  const onInstallMod = (mod: ModItem) => {
    setFailed(null);
    void modActions
      .install(mod.id)
      .then((next) => {
        onMods(next);
        onDetail(`mod:${mod.id}`);
      })
      .catch((cause: unknown) => setFailed(errorText(cause)));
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
  const category = detail?.startsWith("category:") ? detail.slice(9) : null;
  const installed = (back: Plugins & { added?: string }) => {
    setMine((confirmed.current = { base: value!, shown: back }));
    const added = back.items.find((each) => each.key === back.added);
    return added?.sign_in === "brigadier" && !added.signed_in ? added.key : null;
  };
  const close = () => setOpen(null);
  const toAdd = (kind: Kind) => setOpen({ type: "add", remote, first: { form: { kind, remote } } });
  let page;
  const controls = (
    <>
      <div className="flex w-64 min-w-28">
        <SearchField label="Search capabilities" value={query} onChange={setQuery} />
      </div>
      <Button variant="ghost" size="icon" aria-label="Refresh" disabled={!shown || checking} aria-busy={checking} onClick={refresh}>
        <Reload aria-hidden className={cx(checking && "animate-spin motion-reduce:animate-none")} />
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" disabled={!shown} />}>
          Add
          <ChevronDown aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => setOpen({ type: "add-mod" })}>
            <Plugin aria-hidden />
            Integration
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => toAdd("skill")}>
            <ToolsSkills aria-hidden />
            Skill from a folder
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => toAdd("server")}>
            <Mcp aria-hidden />
            MCP server
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
  const toCategory = (name: string) => () => onDetail(`category:${name}`);
  const onEntry = { onOpen: (entry: Entry) => onDetail(`catalog:${entry.id}`), onInstall: (entry: Entry) => setOpen({ type: "catalog", entry }) };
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
        onSwitch={(on) => item && onSwitch(item.key, on)}
        onRemove={() => item && setOpen({ type: "remove", key: item.key })}
        onView={(key, kind, at) => setOpen({ type: "view", key, kind, at, title: entry?.name ?? item?.name ?? key })}
      />
    );
  } else if (shown && category) {
    const listed = entries.filter((each) => !each.installed && inCategory(each, category) && matches(query, each.name, each.line, each.maker));
    page = (
      <SettingsPage title={category} description={category === "Popular" ? "Services most people connect first." : undefined} actions={controls}>
        {listed.length ? (
          <PickGrid>{listed.map((each) => entryRow(each, onEntry))}</PickGrid>
        ) : (
          <p className="py-6 text-center text-label text-quiet-foreground">{query.trim() ? `Nothing matches “${query.trim()}”.` : "Everything here is installed."}</p>
        )}
      </SettingsPage>
    );
  } else {
    const count = (which: Exclude<Tab, "browse">) => {
      if (which === "integration") return mods?.installed.length ?? 0;
      return new Set(shown?.items.filter((each) => each.kind === which).map((each) => each.with ?? each.set ?? each.key)).size;
    };
    page = (
      <SettingsPage title="Capabilities" description={PLUGINS_LINE} actions={controls}>
        <div className="-mt-4 flex flex-col gap-9.5">
          {!query.trim() && (
            <Segmented
              label="Capabilities"
              value={tab}
              options={TABS.map((each) => ({
                value: each,
                label:
                  each === "browse" ? (
                    TAB_LABEL[each]
                  ) : (
                    <>
                      {TAB_LABEL[each]} <span className="text-faint-foreground">{count(each)}</span>
                    </>
                  ),
              }))}
              onChange={(next) => setTab((lastTab = next))}
            />
          )}
          {said && (
            <p role="status" className="text-label text-quiet-foreground">
              {said}
            </p>
          )}
          {!shown ? (
            error ? (
              <ErrorLine error={error} className="py-6 text-center" />
            ) : (
              <p role="status" className="py-6 text-center text-label text-quiet-foreground">
                Loading capabilities…
              </p>
            )
          ) : query.trim() ? (
            <SearchResults value={shown} mods={mods} asked={query.trim()} browse={actions.browse} onEntry={onEntry} onOpen={onDetail} onAdd={(first, added) => setOpen({ type: "add", remote, first, added })} onOpenMod={(id) => onDetail(`mod:${id}`)} onInstallMod={onInstallMod} />
          ) : tab === "browse" ? (
            <BrowseTab value={shown} mods={mods} onEntry={onEntry} onCategory={(name) => toCategory(name)()} onOpenMod={(id) => onDetail(`mod:${id}`)} onInstallMod={onInstallMod} />
          ) : tab === "integration" ? (
            <IntegrationsTab mods={mods} onOpen={(id) => onDetail(`mod:${id}`)} onSwitch={onSwitchMod} onBrowse={() => setTab((lastTab = "browse"))} onAdd={() => setOpen({ type: "add-mod" })} />
          ) : (
            <MyTab value={shown} kind={tab} onOpen={onDetail} onSwitch={onSwitch} onBrowse={() => setTab((lastTab = "browse"))} onAdd={() => toAdd(tab)} />
          )}
        </div>
      </SettingsPage>
    );
  }
  const target = open?.type === "remove" ? shown?.items.find((each) => each.key === open.key) : undefined;
  const start = open?.type === "start" ? shown?.items.find((each) => each.key === open.key) : undefined;
  return (
    <div className="@container relative flex h-full min-w-0 flex-1">
      <div inert={offline} className={cx("flex min-w-0 flex-1", offline && "opacity-disabled")}>
        {page}
      </div>
      <ErrorLine error={failed} className="absolute inset-x-5 bottom-4 bg-background" />
      {open?.type === "add-mod" && (
        <AddIntegrationDialog projects={mods?.projects ?? shown?.projects ?? []} actions={modActions} onAdded={(next) => (onMods(next), setTab((lastTab = "integration")))} onClose={close} />
      )}
      {open?.type === "add" && shown && (
        <AddDialog
          remote={open.remote}
          first={open.first}
          projects={shown.projects}
          pickFolder={actions.pickFolder}
          onAdd={(draft) =>
            actions.add(draft).then(
              (back) => {
                open.added?.();
                return installed(back);
              },
              (cause: unknown) => {
                setFailed(errorText(cause));
                throw cause;
              },
            )
          }
          actions={actions}
          onClose={close}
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
      {start && <StartDialog item={start} onStart={() => (set(start.key, { on: true }), close())} onClose={close} />}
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
let lastTab: Tab = "browse";
let chain: Promise<unknown> = Promise.resolve();
const send = (...args: string[]) => {
  const sent = chain.then(() => run(["plugins", ...args]) as Promise<Plugins>).then((page) => (last = page));
  chain = sent.catch(() => {});
  return sent;
};
const asked = () => run(["plugins", "ask"]).then((page) => (last = page as Plugins));
const notifyVoice = () => window.dispatchEvent(new Event("brigadier:voice-changed"));
const sendMods = (...args: string[]) =>
  run(["mods", ...args]).then((page) => {
    lastMods = page as ModsPageData;
    notifyVoice();
    return lastMods;
  });

/** Settings › Capabilities: Integrations, Skills and MCPs. */
export function PluginsSettings({ detail }: { detail?: string }) {
  const online = Boolean(useDaemon().daemon);
  const agents = useAgents().list;
  const [value, setValue] = useState<Plugins | null>(last);
  const [mods, setMods] = useState<ModsPageData | null>(lastMods);
  const [error, setError] = useState<string | null>(null);
  lastTab = detail?.startsWith("mod:") ? "integration" : (detail && value?.items.find((item) => item.key === detail)?.kind) || lastTab;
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
    remove: (key) => send("remove", key),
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
    remove: (id) => sendMods("remove", id),
    reveal: (id) => run(["mods", "reveal", id]),
    pickFolder: async () => (await window.brigadier?.pickFolder()) ?? null,
  };
  return (
    <CapabilitiesPage
      value={value}
      mods={mods}
      onMods={(next) => {
        lastMods = next;
        setMods(next);
      }}
      error={error}
      offline={!online}
      marks={marks}
      actions={actions}
      modActions={modActions}
      detail={detail ?? null}
      onDetail={(key) => (location.hash = key ? `#settings/plugins/${encodeURIComponent(key)}` : "#settings/plugins")}
      remote
      tab={lastTab}
    />
  );
}
