import type { ReactNode } from "react";

import { Button } from "../components/button";
import { Checkbox } from "../components/checkbox";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { ChevronRight, Mcp, ToolsSkills, Trash } from "../icons";
import type { Item, Kind, Plugins, Scope } from "./plugins";
import { AgentTile } from "./plugins-marks";
import { Marked, type Place } from "./plugins-row";
import { isAddress, scopesOf, type Thing, whenOf, worksIn } from "./plugins-things";

const Head = ({ children }: { children: ReactNode }) => <h4 className="flex h-control-xs items-center text-xs text-faint-foreground">{children}</h4>;

/** A skill or server inside, opened by its words where there is something to read. */
function Part({ icon, name, line, query, onOpen, end }: { icon: ReactNode; name: string; line: string; query: string; onOpen?: () => void; end?: ReactNode }) {
  const words = (
    <>
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-label font-medium">
          <Marked text={name} query={query} />
        </span>
        <span className="truncate text-xs text-quiet-foreground" title={line}>
          <Marked text={line} query={query} />
        </span>
      </span>
    </>
  );
  const look = "flex min-w-0 flex-1 items-center gap-2.5 rounded-control px-2 py-2 text-start";
  return (
    <div className={cx("flex min-w-0 items-center gap-2 rounded-control pe-2", onOpen && "hover:bg-fill-subtle")}>
      {onOpen ? (
        <button type="button" onClick={onOpen} title={`Read ${name}`} className={cx("group/part cursor-pointer focus-visible:focus-ring", look)}>
          {words}
          <ChevronRight aria-hidden className="size-icon-xs shrink-0 text-faint-foreground opacity-0 group-hover/part:opacity-100" />
        </button>
      ) : (
        <div className={look}>{words}</div>
      )}
      {end}
    </div>
  );
}

type TrayActs = {
  /** Only for the user's own. */
  onScope?: (to: (scope: Scope) => Scope) => void;
  onRemove?: () => void;
  onSignOut?: (item: Item) => void;
  /** Reads a part's files: the library's key, and the one shown first. */
  onRead: (key: string, kind: Kind, at?: string) => void;
};

/** What is in the row above, opened under it: its parts at the left, where it works at the right. */
export function Tray({ thing, query, acts, children, notch, place, inset, projects, marks }: { thing: Thing; query: string; acts: TrayActs; children?: ReactNode; /** Where its row stands, for the little arrow. */ notch: string; place?: Place; inset?: boolean; projects: Plugins["projects"]; marks: Record<string, string | null> }) {
  const { onScope } = acts;
  const scopes = scopesOf(thing);
  const all = "all" in thing.scope;
  const ids = projects.map((each) => each.id);
  const pick = (id: string, on: boolean) =>
    onScope!((scope) => {
      if (on) return worksIn(scope, id) ? scope : { projects: [...("projects" in scope ? scope.projects : []), id] };
      return { projects: ("projects" in scope ? scope.projects : ids).filter((each) => each !== id) };
    });
  const skillIcon = <ToolsSkills aria-hidden className="size-icon-md shrink-0 text-ansi-magenta" />;
  const servers = thing.servers.map(({ name, detail, item }) => (
    <Part
      key={name}
      icon={<Mcp aria-hidden className="size-icon-md shrink-0 text-ansi-cyan" />}
      name={thing.kind === "plugin" ? (thing.servers.length > 1 ? name : `${thing.name}'s server`) : isAddress(detail) ? "Address" : "Command"}
      line={detail.replace(/^https:\/\//, "")}
      query={query}
      onOpen={item && (() => acts.onRead(item.key, "server"))}
      end={
        item?.sign_in === "brigadier" && item.signed_in ? (
          <span className="flex shrink-0 items-center gap-1">
            <span className="text-xs text-success">Signed in</span>
            <Button variant="ghost" size="xs" className="text-quiet-foreground" onClick={() => acts.onSignOut?.(item)}>
              Sign out
            </Button>
          </span>
        ) : thing.kind === "plugin" && thing.on && item && !item.on ? (
          <span className="shrink-0 text-xs text-faint-foreground">Off</span>
        ) : undefined
      }
    />
  ));
  const skill = thing.kind === "skill" ? thing.skills[0]?.view : undefined;
  const every = thing.agents.length >= Object.keys(marks).length;
  const hooked = Map.groupBy(thing.hooks, (hook) => hook.agent);
  // One an agent brings stays that agent's: switched off here, removed there.
  const from = thing.plugin ? `From ${thing.agents.join(" and ")}` : thing.items.find((each) => each.from)?.from;
  const theirs = Boolean(onScope) && !acts.onRemove;
  const link = (label: string, run: () => void) => (
    <Button variant="ghost" size="xs" className="text-quiet-foreground" onClick={run}>
      {label}
    </Button>
  );
  const address = thing.source && (thing.kind === "skill" ? "folder path" : isAddress(thing.source) ? "address" : "command");
  const { website, privacy } = thing.entry ?? {};
  return (
    <div data-line={place && place.line + 1} className={cx("tray-in relative col-span-full my-1.5 min-w-0", inset && "mx-3", place && "@reading:shelf-line")}>
      <span aria-hidden className={cx("absolute -top-1.25 size-2.5 rotate-45 rounded-xs bg-background", notch)} />
      <section aria-label={thing.name} className="relative flex flex-col gap-x-10 gap-y-6 rounded-settings bg-background p-5 @reading:flex-row">
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          {thing.about && <p className="max-w-prose text-label text-foreground">{thing.about}</p>}
          {children}
          {thing.kind === "plugin" && (
            <div className="flex flex-col gap-1">
              <Head>Inside</Head>
              <div className="-mx-2 grid grid-cols-1 gap-x-4 @card-one-row:grid-cols-2">
                {thing.skills.map((each) => (
                  <Part key={each.name} icon={skillIcon} name={each.name} line={each.line} query={query} onOpen={each.view ? () => acts.onRead(each.view!, "skill", each.name) : undefined} />
                ))}
                {servers}
              </div>
            </div>
          )}
          {thing.kind === "server" && <div className="-mx-2">{servers}</div>}
          {skill && (
            <div className="-mx-2">
              <Part icon={skillIcon} name="Read its text" line="The words your agents follow" query="" onOpen={() => acts.onRead(skill, "skill")} />
            </div>
          )}
          {[...hooked].map(([agent, hooks]) => (
            <div key={agent} className="flex flex-col gap-1">
              <Head>Runs by itself, only in {agent}</Head>
              <div className="-mx-2 grid grid-cols-1 gap-x-4 @card-one-row:grid-cols-2">
                {hooks.map((hook, at) => (
                  <Part
                    key={at}
                    // The agent's own mark, from its adapter (trusted, built in).
                    icon={marks[agent] ? <span aria-hidden className="grid size-icon-md shrink-0 place-items-center svg:size-full" dangerouslySetInnerHTML={{ __html: marks[agent]! }} /> : null}
                    name={whenOf(hook.event)}
                    line={hook.command}
                    query=""
                  />
                ))}
              </div>
            </div>
          ))}
          {(website || privacy || address) && (
            <div className="-ms-2 mt-auto flex flex-wrap items-center">
              {website && link("Website", () => window.brigadier?.openLink(website))}
              {privacy && link("Privacy policy", () => window.brigadier?.openLink(privacy))}
              {address && link(`Copy ${address}`, () => copyWithToast(thing.source, address))}
            </div>
          )}
        </div>
        <div className={cx("flex shrink-0 flex-col gap-x-8 gap-y-4", onScope && thing.kind !== "plugin" ? "@reading:flex-row" : "@reading:w-60")}>
          {onScope && (
            <div role="group" aria-label="Works in" className="flex flex-col gap-1 @reading:w-50">
              <Head>Works in</Head>
              <label className="flex h-control-sm shrink-0 cursor-pointer items-center gap-2.5 text-label">
                <Checkbox checked={all} indeterminate={!all} disabled={all && !ids.length} onCheckedChange={(next) => onScope(() => (next ? { all: true } : { projects: ids }))} />
                All projects, new ones too
              </label>
              <div className="flex max-h-60 flex-col gap-1 overflow-y-auto">
                {projects.map((project) => {
                  const on = worksIn(thing.scope, project.id);
                  const part = on && !scopes.every((each) => worksIn(each, project.id));
                  return (
                    <label key={project.id} className="flex h-control-sm shrink-0 cursor-pointer items-center gap-2.5 ps-6.5 text-label text-muted-foreground">
                      {/* It stays on somewhere: the last project on can't be turned off. */}
                      <Checkbox checked={on && !part} indeterminate={part} disabled={on && !part && ids.filter((id) => worksIn(thing.scope, id)).length === 1} onCheckedChange={(next) => pick(project.id, next)} />
                      <span className="truncate">{project.name}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          <div className="flex flex-1 flex-col gap-4 @reading:min-w-55">
            <div className="flex flex-col gap-1">
              <Head>{every ? "For every agent" : thing.agents.length === 1 ? "In this agent" : "In these agents"}</Head>
              <span className="flex flex-wrap gap-1.5">
                {thing.agents.map((agent) => (
                  <AgentTile key={agent} agent={agent} mark={marks[agent]} />
                ))}
              </span>
            </div>
            {!onScope && thing.entry?.url && <p className="text-xs text-pretty text-quiet-foreground">You sign in to {thing.name} once, after you add it.</p>}
            {theirs && <p className="text-xs text-pretty text-quiet-foreground">Remove it there, or switch it off here.</p>}
            <div className="mt-auto flex items-center justify-between gap-3">
              <span className="min-w-0 text-xs break-words text-faint-foreground" title={thing.source}>
                {[thing.maker && `By ${thing.maker}`, thing.found && `from ${thing.found.kind === "skill" ? "skills.sh" : "the MCP Registry"}`].filter(Boolean).join(", ") || from || (thing.kind === "skill" ? "From a folder of yours" : "Added by you")}
                {theirs && thing.maker && from && <span className="block">{from}</span>}
              </span>
              {acts.onRemove && (
                <Button variant="soft-destructive" size="sm" onClick={acts.onRemove}>
                  <Trash aria-hidden />
                  Remove
                </Button>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
