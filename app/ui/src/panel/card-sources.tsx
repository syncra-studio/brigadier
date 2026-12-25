import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { TooltipIconButton } from "../components/icon-button";
import { threadSource } from "../daemon";
import { Link, Mcp, Paperclip, Plus, ToolsSkills, X } from "../icons";
import { Plugin } from "../icons/settings";
import { run, store } from "../onboarding/api";
import { attachInto, chipInto } from "../session/files";
import type { Item as PluginItem } from "../settings/plugins";
import { openExtensions } from "../settings/plugins-nav";
import { showSummary } from "../shell/summary-pane";
import { openTab } from "../shell/tab-store";
import type { Item, Turn } from "../thread/item";
import { type PageSource, shownLink, siteOf, SOURCE_WORDS, sourcesOf } from "../../../shared/session/sources";
import { CardSection } from "./card";
import { Line, Rows } from "./source/rows";

const NONE: readonly Item[] = [];
const NO_TURNS: readonly Turn[] = [];

/** The reply whose sources a chat's Sources shows, by its turn, till closed or its chat is left; `n` counts its presses. */
const focused = store<{ owner: string; turn: string; n: number } | null>(null);
let presses = 0;
export function openSources(owner: string, turn: string): void {
  focused.set({ owner, turn, n: ++presses });
  showSummary(owner);
}

const PageLine = ({ owner, url }: { owner: string; url: string }) => (
  <Line icon={<Link className="text-muted-foreground" />} title={url} onClick={() => openTab(owner, "browser", url)}>
    {shownLink(url)}
  </Line>
);

const GroupTitle = ({ children }: { children: string }) => <h4 className="px-2 pt-1.5 pb-0.5 text-xs text-faint-foreground">{children}</h4>;

/** One reply's sources, with what is known of each page: the links it gives, then apart from them what the agent only opened. */
function ReplySources({ owner, sources }: { owner: string; sources: readonly PageSource[] }) {
  const root = useRef<HTMLDivElement>(null);
  // In braces: scrolling gives a promise back, which React would call as the effect's cleanup.
  useEffect(() => {
    root.current?.closest("section")?.scrollIntoView({ block: "nearest" });
  }, []);
  const group = (title: string, pages: readonly PageSource[]) =>
    pages.length > 0 && (
      <>
        <GroupTitle>{title}</GroupTitle>
        <Rows items={pages} fold={5}>
          {({ url, title: name, snippet }) => (
            <button key={url} type="button" title={url} onClick={() => openTab(owner, "browser", url)} className="flex w-full min-w-0 cursor-pointer flex-col rounded-row px-2 py-1 text-start hover:bg-fill focus-visible:focus-ring">
              <span className="line-clamp-2 text-label wrap-anywhere">{name || shownLink(url)}</span>
              {name && <span className="truncate text-xs text-muted-foreground">{siteOf(url)}</span>}
              {snippet && <span className="line-clamp-2 text-xs text-faint-foreground wrap-anywhere">{snippet}</span>}
            </button>
          )}
        </Rows>
      </>
    );
  return (
    <CardSection
      title={SOURCE_WORDS.reply}
      fold="reply-sources"
      unfolded
      end={
        <TooltipIconButton tooltip={SOURCE_WORDS.all} size="icon-xs" className="text-muted-foreground hover:text-foreground" onClick={() => focused.set(null)}>
          <X />
        </TooltipIconButton>
      }
    >
      <div ref={root} className="flex min-w-0 flex-col">
        {group(SOURCE_WORDS.cited, sources.filter((source) => source.cited))}
        {group(SOURCE_WORDS.opened, sources.filter((source) => !source.cited))}
      </div>
    </CardSection>
  );
}

/**
 * Sources [D146 D153 D154 D155]: a row a link, opening in a browser tab, and a row a plugin the session
 * called, opening Settings › Plugins; folded as Attachments [D139, D151]. Its + uses a plugin (an @ chip in the
 * composer) or attaches files through the composer's own attach. None when there's nothing to list.
 */
export function SourcesCard({ owner }: { owner: string }) {
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const items = session?.id === owner ? session.items : NONE;
  const turns = session?.id === owner ? session.turns : NO_TURNS;
  const { cited, others, plugins: called } = useMemo(() => sourcesOf(items, turns), [items, turns]);
  const focus = focused.use();
  const [plugins, setPlugins] = useState<PluginItem[] | "error" | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // Leaving the chat goes back to all of it.
  useEffect(() => () => void (focused.get()?.owner === owner && focused.set(null)), [owner]);
  const reply = focus?.owner === owner ? turns.find((turn) => turn.id === focus.turn)?.sources : undefined;
  if (focus && reply) return <ReplySources key={focus.n} owner={owner} sources={reply} />;
  const linkCount = cited.length + others.length;
  const toolCount = called.length;
  if (linkCount + toolCount === 0) return null;
  const foldedSummary = [
    linkCount > 0 && `${linkCount} ${linkCount === 1 ? "link" : "links"}`,
    toolCount > 0 && `${toolCount} ${toolCount === 1 ? "tool" : "tools"}`,
  ]
    .filter(Boolean)
    .join(", ");
  const add = (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => {
        if (!open) return;
        setPlugins(null);
        void run(["plugins"]).then(
          (page) => setPlugins(page.items.filter((each: PluginItem) => each.on)),
          () => setPlugins("error"),
        );
      }}
    >
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Add source" size="icon-xs" className="text-muted-foreground hover:text-foreground" />}>
        <Plus />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <MenuRow icon={<Plugin />} title="Use plugins" />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {plugins === null && <DropdownMenuItem disabled>Loading…</DropdownMenuItem>}
            {plugins === "error" && <DropdownMenuItem disabled>Couldn’t load plugins</DropdownMenuItem>}
            {Array.isArray(plugins) && plugins.length === 0 && <DropdownMenuItem disabled>No plugins on</DropdownMenuItem>}
            {Array.isArray(plugins) &&
              plugins.map((each) => (
                <DropdownMenuItem key={each.key} onClick={() => chipInto(owner, { kind: "mention", id: each.key, type: "plugin", label: each.name })}>
                  <MenuRow icon={each.kind === "server" ? <Mcp /> : <ToolsSkills />} title={each.name} />
                </DropdownMenuItem>
              ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem onClick={() => picker.current?.click()}>
          <MenuRow icon={<Paperclip />} title="Attach files" />
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <>
      <CardSection title="Sources" fold="sources" startsFolded count={linkCount + toolCount} foldedSummary={foldedSummary} end={add}>
        {/* The links its replies give, apart from the rest. */}
        {cited.length > 0 && others.length > 0 && <GroupTitle>{SOURCE_WORDS.citedAll}</GroupTitle>}
        <Rows items={cited} fold={3}>
          {({ url }) => <PageLine key={url} owner={owner} url={url} />}
        </Rows>
        {cited.length > 0 && others.length > 0 && <GroupTitle>{SOURCE_WORDS.others}</GroupTitle>}
        <Rows items={others} fold={3}>
          {({ url }) => <PageLine key={url} owner={owner} url={url} />}
        </Rows>
        <Rows items={called} fold={3}>
          {({ kind, name }) => (
            <Line key={name} icon={kind === "server" ? <Mcp className="text-muted-foreground" /> : <ToolsSkills className="text-muted-foreground" />} onClick={() => openExtensions()}>
              {name}
            </Line>
          )}
        </Rows>
      </CardSection>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          attachInto(owner, [...(event.currentTarget.files ?? [])]);
          event.currentTarget.value = "";
        }}
      />
    </>
  );
}
