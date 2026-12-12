// Mockup only: Extensions as a page in the main window, Pull Requests' shape (EeR6H) with the POC's content (B73GeD,
// rJWdv, Mh084, YvHF1, K5ttLY): a list card, then the picked part in a page card, from Settings' real parts.
import type { ComponentType, ReactNode } from "react";

import { Badge } from "../../src/components/badge";
import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { TooltipIconButton } from "../../src/components/icon-button";
import { NavRow } from "../../src/components/nav";
import { Switch } from "../../src/components/switch";
import { ArrowRotateCw, ChevronDown, Globe, type IconProps, Mcp, Plus, ToolsSkills } from "../../src/icons";
import { SearchField } from "../../src/settings/archived-toolbar";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { type Item, type PluginActions, PLUGINS_ROWS, STATUS } from "../../src/settings/plugins";
import { Category, Pick, PickGrid } from "../../src/settings/plugins-browse";
import { DetailsPage } from "../../src/settings/plugins-details";
import { IntegrationDetailsPage, ModMark, type ModActions } from "../../src/settings/plugins-integrations";
import { PluginMark } from "../../src/settings/plugins-marks";
import { CATALOG, ITEMS, LINEAR, MARKS, MODS, PROJECTS } from "./fake";

export type ExtView = "mcp" | "browse" | "voice" | "linear" | "skills";

// Every action answers nothing: the drawing never moves on.
const never = () => new Promise<never>(() => {});
const ACTIONS = new Proxy({}, { get: () => never }) as PluginActions & ModActions;
const projects = PROJECTS.map(({ id, name }) => ({ id, name }));
const here = PROJECTS[0]!;

/** ModMark's tile for what has no mod: the same classes, its own glyph and tone. Not a real component. */
export function Tile({ icon: Icon, tone }: { icon: ComponentType<IconProps>; tone: string }) {
  return (
    <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-control text-chat-title", tone)}>
      <Icon aria-hidden className="size-4.5" />
    </span>
  );
}

type Entry = { id: ExtView | string; mark: ReactNode; name: string; line: string; word: string; warn?: boolean };
export const SECTIONS: { title: string; rows: Entry[] }[] = [
  {
    title: "Built in",
    rows: [
      { id: "voice", mark: <ModMark mod={MODS[0]!} />, name: "Voice", line: "On", word: "On" },
      { id: "computer-use", mark: <ModMark mod={MODS[1]!} />, name: "Computer Use", line: "Needs Mac access", word: "Needs access", warn: true },
      { id: "simulators", mark: <ModMark mod={MODS[2]!} />, name: "Simulators", line: "Not installed", word: "Get" },
      { id: "connections", mark: <ModMark mod={MODS[3]!} />, name: "Phone Connections", line: "2 iPhones linked", word: "2 linked" },
    ],
  },
  {
    title: "Yours",
    rows: [
      { id: "skills", mark: <Tile icon={ToolsSkills} tone="bg-group-orange" />, name: "Skills", line: "5 skills", word: "5" },
      { id: "mcp", mark: <Tile icon={Mcp} tone="bg-group-purple" />, name: "MCP servers", line: "1 can't be reached", word: "6", warn: true },
    ],
  },
  { title: "Add more", rows: [{ id: "browse", mark: <Tile icon={Globe} tone="bg-group-teal" />, name: "Browse", line: "Services and skills to add", word: "" }] },
];

/** The list card, as Pull Requests' (pull-requests/list.tsx): its title and Add, the search, then titled sections of two-line rows. */
function ExtList({ picked }: { picked: string }) {
  return (
    <nav aria-label="Extensions" className="page-card w-72.5 shrink-0 gap-2 px-2 pt-2 pb-3">
      <div className="flex h-7 shrink-0 items-center ps-2">
        <h1 className="min-w-0 flex-1 truncate text-base font-semibold">Extensions</h1>
        <TooltipIconButton look="bar" className="rounded-capsule" tooltip="Add">
          <Plus />
        </TooltipIconButton>
      </div>
      <div className="flex shrink-0">
        <SearchField label="Search extensions" value="" onChange={() => {}} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto">
        {SECTIONS.map((section) => (
          <section key={section.title} className="flex flex-col">
            <h2 className="flex h-5.5 items-center gap-1.5 px-2 text-xs text-faint-foreground">{section.title}</h2>
            <ul className="flex flex-col">
              {section.rows.map((row) => (
                <li key={row.id}>
                  <NavRow aria-current={row.id === picked ? "page" : undefined} className="gap-2.5 py-1.5">
                    {row.mark}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{row.name}</span>
                      <span className={cx("truncate text-xs", row.warn ? "text-warning" : "text-faint-foreground")}>{row.line}</span>
                    </span>
                  </NavRow>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}

/** A Yours page's top: its search, refresh and Add, as the list's toolbar puts them. */
const tools = (label: string) => (
  <>
    <div className="flex w-48">
      <SearchField label={label} value="" onChange={() => {}} />
    </div>
    <TooltipIconButton look="round" tooltip="Refresh">
      <ArrowRotateCw />
    </TooltipIconButton>
    <Button size="sm">
      Add
      <ChevronDown />
    </Button>
  </>
);

/** One library row as the list's ItemsRow draws it: mark, name with its standing, line, switch. */
function ItemPick({ item, line }: { item: Item; line?: string }) {
  const status = item.status && item.status !== "signed_in" ? STATUS[item.status] : null;
  const others = "projects" in item.scope ? item.scope.projects.filter((id) => id !== here.id).map((id) => PROJECTS.find((each) => each.id === id)!.name) : [];
  const about = [others.length && `Also in ${others.join(", ")}`, line ?? (item.description || item.detail)].filter(Boolean).join(" · ");
  return (
    <Pick
      dim={!item.on}
      mark={<PluginMark item={{ kind: item.kind, name: item.name, detail: item.detail, logo: item.catalog }} />}
      name={
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate">{item.name}</span>
          {status && <Badge variant={status.variant}>{status.label}</Badge>}
        </span>
      }
      line={item.kind === "server" && !item.catalog ? <span className="font-mono">{about}</span> : about}
      onOpen={() => {}}
      end={<Switch aria-label={item.name} checked={item.on} />}
    />
  );
}

/** A Yours page: Global, then this project's. */
function Library({ kind, title, line }: { kind: Item["kind"]; title: string; line: string }) {
  const mine = ITEMS.filter((each) => each.kind === kind && !(each.kind === "skill" && each.with));
  const global = mine.filter((each) => "all" in each.scope);
  const local = mine.filter((each) => "projects" in each.scope && each.scope.projects.includes(here.id));
  return (
    <SettingsPage title={title} description={line} actions={tools(kind === "server" ? "Search MCP servers" : "Search skills")}>
      <SettingsSection title="Global" description="On in every project">
        <PickGrid>
          {global.map((each) => (
            <ItemPick key={each.key} item={each} />
          ))}
        </PickGrid>
      </SettingsSection>
      <SettingsSection title={here.name} description="Only in this project">
        <PickGrid>
          {local.map((each) => (
            <ItemPick key={each.key} item={each} />
          ))}
        </PickGrid>
      </SettingsSection>
    </SettingsPage>
  );
}

function Browse() {
  const installed = new Set(ITEMS.map((each) => each.catalog).filter(Boolean));
  return (
    <SettingsPage title="Browse" description="MCP servers and skills to install, by category." actions={tools("Search the catalog")}>
      {CATALOG.map((group) => (
        <Category key={group.title} title={group.title} onOpen={() => {}}>
          <PickGrid>
            {group.entries.map((each) => (
              <Pick
                key={each.id}
                mark={<PluginMark item={{ kind: "server", name: each.name, detail: "", logo: each.id }} />}
                name={each.name}
                line={each.line}
                onOpen={() => {}}
                end={
                  installed.has(each.id) ? (
                    <Badge variant="secondary">Installed</Badge>
                  ) : (
                    <Button variant="ghost" size="icon-md" aria-label={`Install ${each.name}`}>
                      <Plus aria-hidden />
                    </Button>
                  )
                }
              />
            ))}
          </PickGrid>
        </Category>
      ))}
    </SettingsPage>
  );
}

export function Detail({ view }: { view: ExtView }) {
  if (view === "mcp") return <Library kind="server" title={PLUGINS_ROWS.server.label} line="Servers every agent can use, in every project or only some." />;
  if (view === "skills") return <Library kind="skill" title={PLUGINS_ROWS.skill.label} line={`${PLUGINS_ROWS.skill.description}.`} />;
  if (view === "browse") return <Browse />;
  if (view === "voice") return <IntegrationDetailsPage mod={MODS[0]!} projects={projects} actions={ACTIONS} onBack={() => {}} onChange={() => {}} />;
  const linear = ITEMS.find((each) => each.key === "linear")!;
  const value = { items: ITEMS, projects, catalog: { categories: [], entries: [LINEAR] } };
  return <DetailsPage value={value} item={linear} entry={LINEAR} marks={MARKS} actions={ACTIONS} onInstall={() => {}} onScope={() => {}} onSwitch={() => {}} onRemove={() => {}} onView={() => {}} />;
}

export function ExtensionsCards({ view }: { view: ExtView }) {
  return (
    <>
      <ExtList picked={view === "linear" ? "mcp" : view} />
      <main className="page-card flex-1">
        <Detail view={view} />
      </main>
    </>
  );
}
