import { type RefObject, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import type { OpenKind } from "../components/composer/chip";
import { openWorker } from "../workers/live";
import type { ComposerFieldHandle } from "../components/composer/field";
import { type Commands, type Mention, type SlashCommand } from "../components/composer/menus";
import { PlusMenu } from "../components/composer/plus-menu";
import { TOOL_COMMANDS } from "../components/composer/tools";
import { viewImage } from "../components/image-viewer";
import { showToast, toastManager } from "../components/toast";
import { ask } from "../daemon";
import { isPasteLabel, PASTE_LABEL } from "../shell/attachment-tab";
import { openAttachment, openFile, openTab, selectTab } from "../shell/tab-store";
import { daemonRun, type Runner } from "./composer";
import { SETTINGS_PAGES, type SettingsPageId } from "../settings/pages";
import { ROUTING_ROWS } from "../settings/routing";
import { openSettings, openSettingsRoute } from "../settings/shell";
import { HOME_DRAFT } from "./draft";
import { type ListedCommand, listedCommand, typedChip, uniqueById } from "../../../shared/menus";
import type { Draft } from "../components/composer/draft";
import { OFFER_WORDS, type Raise, raiseOffer } from "../../../shared/offer-state";
import { failure } from "../../../shared/session/run";
import { useOwnCommands } from "./own-commands";
import { urlOf } from "./files";

type Listed = ListedCommand & { path?: string | null };

/**
 * A composer's `/` menu, its + menu and what a chip opens, for `owner` (a session's id, or Home's draft): the agent's
 * own commands from Rust, kept per agent and project, plus `extra` (Brigadier's /new and /overnight, which runs its own); an instant one runs at once
 * through the agent's own call [D164, D315, D2009, D2011]. Asked again when `fresh` changes (a turn starts or ends) or a menu opens (Settings › Plugins may have changed since).
 * Home's `backend`: undefined until its project and model are known, the menu loading meanwhile; null, no agent to ask [D178].
 */
export function useComposerCommands({ owner, run, field, backend, project, extra: more = [], own = false, fresh, onFiles }: { owner: string; run: Runner; field: RefObject<ComposerFieldHandle | null>; backend?: string | null; project?: string | null; extra?: (SlashCommand & { run?: () => void })[]; /** Brigadier's own controls (/model, /rename, …): a chat's [D54]. */ own?: boolean; fresh?: unknown; onFiles: (files: File[]) => void }) {
  const owned = useOwnCommands(owner, own);
  const extra = [...owned.rows, ...more];
  // Kept with what it was asked for: another agent's or project's list reads as loading, never as this one's [D178].
  const [kept, setKept] = useState<{ key: string; list: SlashCommand[]; /** The extensions' tools that are off. */ off?: string[] } | null>(null);
  const [chats, setChats] = useState<Mention[]>([]);
  const [picks, setPicks] = useState<string[]>([]);
  const [opened, setOpened] = useState(0);
  const home = owner === HOME_DRAFT;
  const key = `${owner} ${backend} ${project}`;
  const listed = kept?.key === key ? kept.list : null;
  useEffect(() => {
    if (home && backend === undefined) return;
    if (home && !backend) return setKept({ key, list: [] });
    let live = true;
    void run(["commands", owner, ...(home ? ["--backend", backend!, ...(project ? ["--project", project] : [])] : [])]).then((reply) => {
      if (!live) return;
      const list: Listed[] = reply.ok ? (reply.commands ?? []) : [];
      if (reply.ok) setPicks(reply.picks ?? []);
      const next = { key, list: list.map((each) => ({ ...listedCommand(each), source: each.path ?? undefined })), off: reply.tools_off };
      // The same list stays the same array: the open menu keeps its place.
      setKept((now) => (JSON.stringify(now) === JSON.stringify(next) ? now : next));
    });
    ask({ op: "mention", owner, q: "", ...(project ? { project } : {}) }, (reply) => {
      if (live && reply.ok) setChats(reply.groups.flatMap((group: { items: Mention[] }) => group.items.filter((item) => item.type === "chat")));
    });
    return () => {
      live = false;
    };
  }, [owner, backend, project, fresh, opened]);

  useEffect(() => {
    if (!listed) return;
    listedOf.set(owner, listed);
    for (const heard of hearing) heard();
  }, [owner, listed]);

  // The same array until the list changes: a new one each render re-ran the `/` menu, whose update re-rendered Home, and so on. `extra`'s length says what it holds.
  // Brigadier's tools first, so an agent's own command of the same name is the one typing it makes.
  const all = useMemo(() => listed && uniqueById([...TOOL_COMMANDS.filter((tool) => !kept?.off?.includes(tool.id)), ...listed, ...extra]), [listed, extra.length]);
  const commands: Commands = {
    commands: all,
    onMenu: () => setOpened((times) => times + 1),
    picks,
    onPicked: (pick) => {
      setPicks((now) => [pick, ...now.filter((each) => each !== pick)]);
      void run(["commands", owner, "picked", pick]);
    },
    onRun: (command) => {
      const own = extra.find((each) => each.id === command.id)?.run;
      if (own) return own();
      // Home has no session to run it in yet: the old app's hint (its instant ones are /compact) [D2098].
      if (home) return void showToast("Send a message before compacting.");
      void run(["command", owner, command.label.slice(1)]).then((reply) => {
        if (!reply.ok) showToast(String(reply.error ?? `Couldn't run ${command.label}`), { tone: "error" });
      });
    },
  };

  const onOpen = (kind: OpenKind, id: string, name?: string) => openChip(owner, kind, id, listed?.find((each) => each.id === id), run, name);

  const plus = (
    <>
      <PlusMenu onFiles={onFiles} field={field} commands={commands} chats={chats} />
      {owned.dialog}
    </>
  );
  /** The draft with a listed command typed whole at its start as its chip (`typedChip`). */
  const chipped = (parts: Draft["parts"]): Draft["parts"] => {
    const [first, ...rest] = parts;
    const chip = typeof first === "string" && all ? typedChip(first, all) : null;
    return chip && typeof first === "string" ? [chip, first.slice(first.indexOf(chip.label) + chip.label.length), ...rest] : parts;
  };
  return { commands, onOpen, plus, typed: owned.typed, chipped };
}

/** Each session's `/` list as its composer last read it, for the chips its answers draw [D251]. */
const listedOf = new Map<string, SlashCommand[]>();
const hearing = new Set<() => void>();
const hear = (heard: () => void) => {
  hearing.add(heard);
  return () => void hearing.delete(heard);
};
export const useListedCommands = (owner: string | undefined) => useSyncExternalStore(hear, () => (owner ? listedOf.get(owner) : undefined));

/** The settings page a Brigadier tool's chip opens, and the row it brings into view; the mockup tool has none. */
// A function, so ROUTING_ROWS is read on a click, not while modules load (settings pages reach this one).
const toolPage = (id: string): [SettingsPageId, string?] | undefined =>
  (({ computer: ["computerUse"], browser: ["browser"], image: ["routing", ROUTING_ROWS.images.label], research: ["routing", ROUTING_ROWS.jobs.label], workers: ["routing", ROUTING_ROWS.jobs.label] }) as Record<string, [SettingsPageId, string?]>)[id];

const pluginPage = (key: string) => openSettingsRoute(`plugins/${encodeURIComponent(key)}`);
/** A name as the library keys it, as crates/core/src/library.rs `key_name`: `plugin:slack:slack` → `slack`, `my_db` → `my-db`. */
const plainName = (name: string) =>
  Array.from(name.slice(name.lastIndexOf(":") + 1), (c) => (/[a-zA-Z0-9]/.test(c) ? c : "-"))
    .slice(0, 64)
    .join("")
    .replace(/^-+/, "");

/** A tool or server not ready yet puts up its setup card in `owner`'s chat; one that is, or that no card fits, opens its page. */
function setUpOr(owner: string, to: Raise, page: () => void) {
  if (owner === HOME_DRAFT) return page();
  const id = `raise:${to.feature}:${to.target ?? ""}`;
  // Looking may take a moment: said only then.
  const slow = setTimeout(() => showToast(OFFER_WORDS.checking, { id, stays: true }), 400);
  void raiseOffer(daemonRun, owner, to).then((reply) => {
    clearTimeout(slow);
    toastManager.close(id);
    if (reply.error === "disconnected") return void showToast(failure(reply), { tone: "error", report: false });
    if (reply.ready || !reply.ok) page();
  });
}

/**
 * One plain click on a chip, in the composer or a sent message: in a new tab, the chat as its session, a worker in
 * its panel, an image in the viewer, a paste in its tab, a skill, server or tool its settings page, or its setup card if it isn't ready [D146, D151, D2022 #19, D2107]. `command`: a command chip's entry in the `/` list;
 * `name`: a paste's chip's words, its tab's title when it's a PR's ("Pull request #n") [D696].
 */
export function openChip(owner: string, kind: OpenKind, id: string, command?: SlashCommand, run?: Runner, name?: string) {
  const home = owner === HOME_DRAFT;
  if (kind === "chat") return void (location.hash = `#thread/${id}`);
  if (kind === "tab") return selectTab(owner, id);
  if (kind === "note") return openTab(owner, "note", id);
  const server = (key: string) => setUpOr(owner, { feature: "mcp", target: key }, () => pluginPage(key));
  if (kind === "plugin") return id.startsWith("server:") ? server(id) : pluginPage(id);
  if (kind === "worker") return openWorker(owner, id);
  if (kind === "image") return viewImage([{ name: "Image", url: urlOf(owner, id) }], 0);
  // Editable in its own tab, as the old app's composer paste [D2098].
  if (kind === "paste") return openAttachment(owner, id, name && isPasteLabel(name) ? name : PASTE_LABEL);
  // Its page under Plugins by the library's key (one not in it lands on Plugins); a prompt, its server's: Claude's `mcp__<server>__<prompt>`,
  // a library server there `b-<name>` (a prompt's chip from before prompts had their own kind is an "mcp" one).
  const listed = id.slice(id.indexOf(":") + 1);
  if (kind === "skill") return pluginPage(`skill:${plainName(listed)}`);
  if (kind === "mcp" || kind === "prompt") return server(`server:${plainName(listed.startsWith("mcp__") ? (listed.split("__")[1] ?? "").replace(/^b-/, "") : listed)}`);
  if (kind === "tool") {
    const [page, row] = toolPage(id) ?? [];
    if (!page || !(page === "computerUse" || page === "simulators" || SETTINGS_PAGES.some((each) => each.id === page))) return;
    const open = () => openSettings(page, row);
    return id === "computer" || id === "browser" ? setUpOr(owner, { feature: id }, open) : open();
  }
  if (home) return;
  if (kind === "file") {
    // Asked about from an attachment's own tab: named by its place in the session's folder, not the checkout.
    const [, attachment, file] = id.match(new RegExp(`[\\\\/]sessions[\\\\/]${owner}[\\\\/](?:attachments|viewed)[\\\\/]([\\w-]+)[\\\\/](.+)$`)) ?? [];
    return attachment ? void openAttachment(owner, attachment, file!) : void openFile(owner, id, { preview: false });
  }
  if (kind === "folder") {
    return ask({ op: "run", args: ["source", owner, "reveal", id] }, (reply) => {
      if (!reply.ok) showToast(`Couldn't reveal ${id}: ${String(reply.error)}`, { tone: "error" });
    });
  }
  const path = command?.source;
  // Outside the checkout it shows in Finder, as the old app's file links [D2098].
  if (path?.startsWith("/") && run) {
    return void run(["commands", owner, "reveal", command!.label.slice(1)]).then((reply) => {
      if (!reply.ok) showToast(String(reply.error ?? `Couldn't reveal ${path}`), { tone: "error" });
    });
  }
  if (path) openFile(owner, path, { preview: false });
}
