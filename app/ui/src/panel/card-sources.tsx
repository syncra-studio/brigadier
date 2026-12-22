import { useMemo, useRef, useState, useSyncExternalStore } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger, MenuRow } from "../components/menu";
import { TooltipIconButton } from "../components/icon-button";
import { threadSource } from "../daemon";
import { Link, Mcp, Paperclip, Plus, ToolsSkills } from "../icons";
import { Plugin } from "../icons/settings";
import { run } from "../onboarding/api";
import { attachInto, chipInto } from "../session/files";
import type { Item as PluginItem } from "../settings/plugins";
import { openExtensions } from "../settings/plugins-nav";
import { openTab } from "../shell/tab-store";
import type { Item } from "../thread/item";
import { shownLink, sourcesOf } from "../../../shared/session/sources";
import { CardSection } from "./card";
import { Line, Rows } from "./source/rows";

const NONE: readonly Item[] = [];

/**
 * Sources [D146 D153 D154 D155]: a row a link, opening in a browser tab, and a row a plugin the session
 * called, opening Settings › Plugins; folded as Attachments [D139, D151]. Its + uses a plugin (an @ chip in the
 * composer) or attaches files through the composer's own attach. None when there's nothing to list.
 */
export function SourcesCard({ owner }: { owner: string }) {
  const session = useSyncExternalStore(threadSource.subscribe, threadSource.get);
  const items = session?.id === owner ? session.items : NONE;
  const sources = useMemo(() => sourcesOf(items), [items]);
  const [plugins, setPlugins] = useState<PluginItem[] | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  if (sources.length === 0) return null;
  const linkCount = sources.filter((source) => source.kind === "link").length;
  const toolCount = sources.length - linkCount;
  const foldedSummary = [
    linkCount > 0 && `${linkCount} ${linkCount === 1 ? "link" : "links"}`,
    toolCount > 0 && `${toolCount} ${toolCount === 1 ? "tool" : "tools"}`,
  ]
    .filter(Boolean)
    .join(", ");
  const add = (
    <DropdownMenu modal={false} onOpenChange={(open) => open && void run(["plugins"]).then((page) => setPlugins(page.items.filter((each: PluginItem) => each.on)))}>
      <DropdownMenuTrigger render={<TooltipIconButton tooltip="Add source" size="icon-xs" className="text-muted-foreground hover:text-foreground" />}>
        <Plus />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <MenuRow icon={<Plugin />} title="Use plugins" />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {plugins?.length === 0 && <DropdownMenuItem disabled>No plugins on</DropdownMenuItem>}
            {plugins?.map((each) => (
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
      <CardSection title="Sources" fold="sources" defaultFolded count={sources.length} foldedSummary={foldedSummary} end={add}>
        <Rows items={sources} fold={3}>
          {(source) =>
            source.kind === "link" ? (
              <Line key={source.url} icon={<Link className="text-muted-foreground" />} title={source.url} onClick={() => openTab(owner, "browser", source.url)}>
                {shownLink(source.url)}
              </Line>
            ) : (
              <Line key={source.name} icon={source.kind === "server" ? <Mcp className="text-muted-foreground" /> : <ToolsSkills className="text-muted-foreground" />} onClick={() => openExtensions()}>
                {source.name}
              </Line>
            )
          }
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
