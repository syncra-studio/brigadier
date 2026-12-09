import { Fragment, type ReactNode, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { ChevronDown, Mcp, ToolsSkills } from "../icons";
import { maskEmails } from "../../../shared/accounts";
import { chipOf, type Item, type Kind, type Plugins, STATUS, type Status } from "./plugins";
import { Category, Pick, PickGrid } from "./plugins-browse";
import { PluginMark } from "./plugins-marks";

/** A problem worth a badge in the title row [D737]; Signed in and Off say nothing there. */
const PROBLEM: Partial<Record<Status, true>> = { needs_sign_in: true, cant_reach: true };

/** Browse's grey line [D737]: "<scope> · <description or command>", one line; a command in code's letters. */
function lineOf(chip: string | null, text: ReactNode) {
  const parts = [chip, text].filter(Boolean);
  return parts.map((part, at) => (
    <Fragment key={at}>
      {at > 0 && " · "}
      {part}
    </Fragment>
  ));
}

/** The item's name, with its problem (Needs sign-in, Can't reach, ...) as a badge right after it [D737]. */
function titleOf(name: string, status: Status | null) {
  const problem = status && PROBLEM[status];
  if (!problem) return name;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span className="truncate">{name}</span>
      {problem && <Badge variant={STATUS[status].variant} className="-my-px">{STATUS[status].label}</Badge>}
    </span>
  );
}

/** One item, as a row of Browse's [D734]: its mark, name (with its problem's badge [D737]) and line, its switch where Browse has +; it opens its page. */
function PluginRow({ item, chip, onOpen, onSwitch }: { item: Item; chip: string | null; onOpen: () => void; onSwitch: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const connections = item.connections ?? [];
  const text = connections.length
    ? `${connections.length} ${connections.length === 1 ? "connection" : "connections"}`
    : item.description || <span className="font-mono">{item.detail}</span>;
  const status = item.on ? item.status : null;
  return (
    <div data-slot="plugin-row" data-key={item.key} data-off={!item.on || undefined}>
      <Pick
        dim={!item.on}
        mark={<PluginMark item={{ ...item, logo: item.catalog, icon: item.icon }} />}
        name={titleOf(item.name, status)}
        line={lineOf(chip, text)}
        onOpen={onOpen}
        end={
          <span className="flex items-center gap-2">
            {connections.length > 0 && (
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={`${open ? "Hide" : "Show"} ${item.name} connections`}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                <ChevronDown aria-hidden className={cx(open && "rotate-180")} />
              </Button>
            )}
            <Switch aria-label={item.name} checked={item.on} onCheckedChange={onSwitch} />
          </span>
        }
      />
      {open && (
        <ul className="ms-14 mb-2 flex flex-col gap-2 border-t border-divider pt-2">
          {connections.map((connection) => (
            <li
              key={JSON.stringify([connection.provider, connection.account, connection.name, connection.source, connection.place])}
              className="flex flex-col gap-0.5 py-1"
            >
              <span className="text-label font-medium">
                {connection.agent} · {maskEmails(connection.profile)}
              </span>
              {(connection.host || connection.source) && (
                <span className="break-all text-xs text-quiet-foreground">{[connection.host, connection.source].filter(Boolean).join(" · ")}</span>
              )}
              <span className="text-xs text-quiet-foreground">{connection.status === "unknown" ? "Sign-in status unknown" : STATUS[connection.status].label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The skills that came with a catalog service, or were found from one source (D720), as one row [D580]. */
function SkillsetRow({ id, skills, chip, value, onOpen, onSwitch }: { id: string; skills: Item[]; chip: string | null; value: Plugins; onOpen: (key: string) => void; onSwitch: (on: boolean) => void }) {
  const [open, setOpen] = useState(false);
  const entry = value.catalog?.entries.find((each) => each.id === id);
  const service = entry?.name ?? id;
  const on = skills.some((each) => each.on);
  return (
    <div data-slot="skillset" data-key={id} data-off={!on || undefined}>
      <Pick
        dim={!on}
        mark={<PluginMark item={{ kind: "skill", name: service, detail: "", logo: id }} />}
        name={`${service} skillset`}
        line={lineOf(chip, `${skills.length} skills · ${entry ? `came with ${service}` : skills[0]!.from}`)}
        onOpen={() => (entry ? onOpen(`catalog:${id}`) : setOpen(!open))}
        end={
          <span className="flex items-center gap-2">
            <Button variant="ghost" size="icon-xs" aria-label={open ? "Hide its skills" : "Show its skills"} aria-expanded={open} onClick={() => setOpen(!open)}>
              <ChevronDown aria-hidden className={cx(open && "rotate-180")} />
            </Button>
            <Switch aria-label={`${service} skillset`} checked={on} onCheckedChange={onSwitch} />
          </span>
        }
      />
      {open && (
        <div className="ms-14 mb-2 flex flex-col gap-1 border-t border-divider pt-2">
          {skills.map((each) => (
            <button key={each.key} type="button" onClick={() => onOpen(each.key)} className="flex cursor-pointer flex-col gap-0.5 rounded-control py-1.5 text-start focus-visible:focus-ring">
              <span className="text-label font-medium">{each.name}</span>
              <span className="text-xs text-quiet-foreground">{entry?.skills?.find((skill) => skill.skill === each.name)?.line ?? each.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Scope tag shown inside a section: hides redundant "Global" under All projects and single-project name under that project. */
function sectionChip(value: Plugins, item: Item, projectId: string | null): string | null {
  if ("all" in item.scope) return null;
  if (projectId && item.scope.projects.length === 1 && item.scope.projects[0] === projectId) return null;
  return chipOf(value, item);
}

/** One section of items (All projects, a specific project, or Unassigned) rendered in Browse's Category + PickGrid style. */
function SectionGrid({
  title,
  projectId,
  items,
  value,
  onOpen,
  onSwitch,
}: {
  title: string;
  projectId: string | null;
  items: Item[];
  value: Plugins;
  onOpen: (key: string) => void;
  onSwitch: (key: string, on: boolean) => void;
}) {
  const sets = Map.groupBy(
    items.filter((each) => each.with ?? each.set),
    (each) => (each.with ?? each.set)!,
  );
  const standalone = items.filter((each) => !(each.with ?? each.set));
  return (
    <Category title={title}>
      <PickGrid>
        {[...sets].map(([id, skills]) => (
          <SkillsetRow
            key={id}
            id={id}
            skills={skills}
            chip={sectionChip(value, skills[0]!, projectId)}
            value={value}
            onOpen={onOpen}
            onSwitch={(on) => onSwitch(`skillset:${id}`, on)}
          />
        ))}
        {standalone.map((each) => (
          <PluginRow
            key={each.key}
            item={each}
            chip={sectionChip(value, each, projectId)}
            onOpen={() => onOpen(each.key)}
            onSwitch={(on) => onSwitch(each.key, on)}
          />
        ))}
      </PickGrid>
    </Category>
  );
}

/** The Skills or MCPs tab, grouped into sections: All projects first, then one section per project. */
export function MyTab({
  value,
  kind,
  onOpen,
  onSwitch,
  onBrowse,
  onAdd,
}: {
  value: Plugins;
  kind: Kind;
  onOpen: (key: string) => void;
  onSwitch: (key: string, on: boolean) => void;
  onBrowse: () => void;
  onAdd: () => void;
}) {
  const items = value.items.filter((each) => each.kind === kind);
  if (items.length === 0) return <EmptyTab tab={kind} onBrowse={onBrowse} onAdd={onAdd} />;
  const known = new Set(value.projects.map((project) => project.id));
  const global = items.filter((each) => "all" in each.scope);
  const byProject = value.projects
    .map((project) => ({
      project,
      items: items.filter((each) => "projects" in each.scope && each.scope.projects.includes(project.id)),
    }))
    .filter((section) => section.items.length > 0);
  const unassigned = items.filter((each) => "projects" in each.scope && !each.scope.projects.some((id) => known.has(id)));
  return (
    <div className="flex flex-col gap-9.5">
      {global.length > 0 && <SectionGrid title="All projects" projectId={null} items={global} value={value} onOpen={onOpen} onSwitch={onSwitch} />}
      {byProject.map(({ project, items: list }) => (
        <SectionGrid key={project.id} title={project.name} projectId={project.id} items={list} value={value} onOpen={onOpen} onSwitch={onSwitch} />
      ))}
      {unassigned.length > 0 && <SectionGrid title="Other projects" projectId={null} items={unassigned} value={value} onOpen={onOpen} onSwitch={onSwitch} />}
    </div>
  );
}

/** A tab with nothing in it yet: Browse, or Add your own. */
function EmptyTab({ tab, onBrowse, onAdd }: { tab: Kind; onBrowse: () => void; onAdd: () => void }) {
  const Icon = tab === "server" ? Mcp : ToolsSkills;
  return (
    <SettingsCard data-slot="plugins-empty" split={false} className="items-center gap-2 px-6 py-12 text-center">
      <span className="flex size-11 items-center justify-center rounded-nav bg-fill-subtle">
        <Icon aria-hidden className="size-5 text-quiet-foreground" />
      </span>
      <span className="pt-2 text-sm font-medium">No {tab === "skill" ? "skills" : "MCP servers"} yet</span>
      <span className="text-label text-quiet-foreground">Install one once and every agent can use it, in all your projects or just some.</span>
      <span className="flex items-center gap-3 pt-3">
        <Button size="sm" onClick={onBrowse}>
          Browse
        </Button>
        <Button variant="ghost" size="sm" onClick={onAdd}>
          Add your own
        </Button>
      </span>
    </SettingsCard>
  );
}
