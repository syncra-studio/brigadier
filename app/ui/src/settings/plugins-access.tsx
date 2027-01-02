import type { ReactNode } from "react";

import { Checkbox } from "../components/checkbox";
import { cx } from "../components/cx";
import { useProjects } from "../projects/projects";
import { ProjectBadge } from "../sidebar/row";
import type { Access as At, Plugins } from "./plugins";
import { AgentTile } from "./plugins-marks";

/** What an add-on can be given to: the agents, each with its mark, and the projects. */
export type Places = { agents: Plugins["agents"]; projects: Plugins["projects"]; marks: Record<string, string | null> };

/** Which agents can use it, and in which projects; all of them takes in new ones too. `only`: the agents it can run in. */
export function Access({ at, places, only = null, onChange }: { at: At; places: Places; only?: string[] | null; onChange: (change: Partial<At>) => void }) {
  const faces = useProjects() ?? [];
  const agents = places.agents.filter((each) => !only || only.includes(each.id));
  const works = "projects" in at.scope ? at.scope.projects : null;
  return (
    <>
      <Group title="Who can use it">
        <Picks
          all="All agents, new ones too"
          list={agents.map((each) => ({ ...each, mark: <AgentTile agent={each.name} mark={places.marks[each.id]} /> }))}
          picked={at.agents}
          onChange={(next) => onChange({ agents: next })}
        />
        {only && agents.length < places.agents.length && <p className="mt-1 text-xs text-faint-foreground">{`It's made for ${agents.map((each) => each.name).join(" and ") || "another agent"}, so the others can't run it.`}</p>}
      </Group>
      <Group title="Works in">
        <Picks
          all="All projects, new ones too"
          list={places.projects.map((each) => {
            const face = faces.find((one) => one.id === each.id);
            return { ...each, mark: face ? <ProjectBadge {...face} colour={face.colour} size="size-4.5 text-badge" /> : null };
          })}
          picked={works}
          onChange={(next) => onChange({ scope: next ? { projects: next } : { all: true } })}
        />
      </Group>
    </>
  );
}

/** One line for all of them, and one for each. The last one left stays: none at all is its switch's to say. */
function Picks({ all, list, picked, onChange }: { all: string; list: { id: string; name: string; mark: ReactNode }[]; picked: string[] | null; onChange: (next: string[] | null) => void }) {
  const now = picked ?? list.map((each) => each.id);
  return (
    <>
      <Place name={all} checked={picked === null} disabled={list.length === 0} onChange={(on) => onChange(on ? null : now)} />
      {list.map(({ id, name, mark }) => (
        <Place key={id} name={name} mark={mark} checked={now.includes(id)} disabled={now.length === 1 && now[0] === id} onChange={(on) => onChange(on ? [...now, id] : now.filter((each) => each !== id))} />
      ))}
    </>
  );
}

function Place({ name, mark, checked, disabled, onChange }: { name: string; mark?: ReactNode; checked: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className={cx("flex h-8.5 items-center gap-2.5", disabled ? "cursor-default" : "cursor-pointer", !checked && "text-muted-foreground")}>
      {mark}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      <Checkbox checked={checked} disabled={disabled} onCheckedChange={onChange} aria-label={name} />
    </label>
  );
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-1.5 text-xs font-medium text-faint-foreground">{title}</h2>
      {children}
    </section>
  );
}
