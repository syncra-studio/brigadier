import { type KeyboardEvent, type ReactNode, use, useState } from "react";

import { useProfiles } from "../browser/profiles";
import { Button } from "../components/button";
import { CheckboxMark } from "../components/checkbox";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Select } from "../components/select";
import { FolderPlus, Plus, Trash, Warning } from "../icons";
import { Settings } from "../icons/sidebar";
import { shortPath } from "../onboarding/sources";
import { orderProjects, type Project, setProject, type Shown, useAllProjects, useProjects } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { useScopes } from "../pull-requests/sections";
import { RowsHere } from "../session/thread";
import { heldProject, PROJECT_DRAG } from "../sidebar/drop";
import { ProjectMenuItems } from "../sidebar/project-row";
import { kept, lookOf, wear } from "../sidebar/look";
import { ProjectBadge } from "../sidebar/row";
import { IconField } from "../sidebar/space-look";
import { deleting } from "../sidebar/space-menu";
import { createSpace, draftPicks, draftSpace, putProject, saveSpace, useSpaces } from "../sidebar/spaces";
import { useTileDrag } from "../sidebar/tile-drag";
import { loginOf } from "../../../shared/projects";
import type { Space } from "../../../shared/spaces";
import { CARD, Columns, Crumbs, Failed, LINE, loginOn, NAME, NameField, Remove, Row, Title, useFolders, useSave } from "./parts";
import { attempt, openProject, openSpace, stepBack } from "./store";
import { Studio } from "./studio";

/*
 * A space's page: its icon and name, its projects and what they use, how its sidebar lists chats, and beside them its
 * colour. New space is the same page before the space is made.
 */

type Change = (part: Partial<Space>, field: string) => void;

const VIEWS = [
  { value: "inbox", label: "Inbox" },
  { value: "projects", label: "Projects" },
] as const;

/** Two ways its sidebar lists chats, each drawn with the chats it has, on its own ground. */
function Views({ space, projects, onChange }: { space: Space; projects: Project[]; onChange: Change }) {
  const { ofRow } = useSpaces();
  const chats = (use(RowsHere) ?? []).filter((row) => !row.archived && !row.worker && ofRow(row) === space.id);
  const { "data-g1": g1, "data-g2": g2, "data-g3": g3 } = wear(lookOf(space));
  const badge = (each: Project | undefined) => <ProjectBadge id={each?.id} name={each?.name ?? null} icon={each?.icon} colour={each?.colour} />;
  const line = (key: string, title: string, mark: ReactNode, look?: string) => (
    <span key={key} className={cx("flex h-5.5 w-full items-center gap-2 text-xs", look)}>
      {mark}
      <span className="min-w-0 truncate">{title}</span>
    </span>
  );
  const drawn = {
    inbox: chats.slice(0, 6).map((row) => line(row.id, row.title || "New chat", badge(projects.find((each) => each.id === row.project)))),
    projects: projects.slice(0, 3).flatMap((each) => [
      line(each.id, each.name, badge(each), "font-medium"),
      ...chats.filter((row) => row.project === each.id).slice(0, 1).map((row) => line(row.id, row.title || "New chat", null, "ps-6")),
    ]),
  };
  return (
    <section data-field="view" className="mt-7">
      <Title>Sidebar view</Title>
      <div role="radiogroup" aria-label="Sidebar view" className="grid grid-cols-2 gap-4">
        {VIEWS.map(({ value, label }) => {
          const on = (space.view ?? "inbox") === value;
          return (
            <div key={value} className="flex min-w-0 flex-col">
              <button type="button" role="radio" aria-checked={on} aria-label={label} data-g1={g1} data-g2={g2} data-g3={g3} onClick={() => onChange({ view: value }, "view")} className="view-tile flex min-h-27.5 w-full flex-1 cursor-pointer flex-col overflow-hidden rounded-surface px-4 py-3 text-start">
                {drawn[value].length > 0 ? drawn[value] : <span className="m-auto text-xs text-faint-foreground">{value === "inbox" ? "No chats yet" : "No projects yet"}</span>}
              </button>
              <span className={cx("mt-2.5 block text-center text-label", on ? "font-medium" : "text-muted-foreground")}>{label}</span>
            </div>
          );
        })}
      </div>
      <Failed field="view" className="mt-2" />
    </section>
  );
}

/** What the space's projects can use, each with more than one to pick from: a pick signed out of or removed since stays shown, so it can be seen and changed. */
function useUses(space: Space) {
  const scopes = useScopes();
  const signedIn = scopes?.githubAccounts ?? (scopes?.accounts ?? []).filter((each) => !each.includes(":") || each.startsWith("github:"));
  const profiles = useProfiles().filter((each) => !each.deleting);
  const account = space.github_account ?? "";
  const profile = space.browser_profile ?? "";
  const accounts = [...new Set([...signedIn, ...(account ? [account] : [])])];
  return { account, accounts, github: accounts.length > 1 || Boolean(account), profile, profiles, browser: profiles.length > 1 || Boolean(profile) };
}
type Uses = ReturnType<typeof useUses>;
const own = { value: "", label: "Default" };

const Account = ({ uses: { account, accounts }, onChange }: { uses: Uses; onChange: Change }) => (
  <Select label="GitHub account" value={account} className="max-w-full" options={[own, ...accounts.map((login) => ({ value: login, label: `@${loginOn(login)}` }))]} onChange={(login) => onChange({ github_account: login || null }, "github")} />
);
const Browser = ({ uses: { profile, profiles }, onChange }: { uses: Uses; onChange: Change }) => (
  <Select
    label="Browser profile"
    value={profile}
    className="max-w-full"
    options={[own, ...profiles.map((each) => ({ value: each.id, label: each.name })), ...(profile && !profiles.some((each) => each.id === profile) ? [{ value: profile, label: "Removed profile" }] : [])]}
    onChange={(id) => onChange({ browser_profile: id || null }, "browser")}
  />
);

/** What they all use, where one has no pick of its own; those with another are named, with a way back. */
function AllProjects({ uses, projects, onChange }: { uses: Uses; projects: Project[]; onChange: Change }) {
  const { account, profile, profiles } = uses;
  // One on another server never follows the space's account.
  const elsewhere = projects.filter(({ github, github_account: own, follows }) => account && own && follows?.github?.space && loginOf(github, own) !== loginOf(github, follows.github.value));
  const apart = projects.filter(({ browser_profile: own, follows }) => profile && follows?.browser?.space && own !== follows.browser.value && profiles.some((each) => each.id === own));
  const others = [...new Set([...elsewhere, ...apart])];
  const change = () => {
    elsewhere.forEach((each) => void attempt(each.id, each.name, "github", () => setProject(each, { github_account: null }, ["--github-account", ""])));
    apart.forEach((each) => void attempt(each.id, each.name, "browser", () => setProject(each, { browser_profile: null }, ["--browser-profile", ""])));
  };
  return (
    <div>
      <div data-all data-uses={Number(uses.github) + Number(uses.browser)} className="projects-grid min-h-13.75 ps-4 pe-2 text-label">
        <span className="flex min-w-0 flex-col">
          <span className="font-medium">All projects</span>
          <span className="flex min-w-0 items-center gap-1.5 text-2xs text-faint-foreground">
            <span className="min-w-0 truncate">{others.length === 0 ? "Unless one has its own" : others.length === 1 ? `${others[0]!.name} uses another` : `${others.length} projects use another`}</span>
            {others.length > 0 && (
              <Button variant="link-blue" size="inline" className="shrink-0 text-2xs!" onClick={change}>
                {others.length === 1 ? "Change it" : "Change them"}
              </Button>
            )}
          </span>
        </span>
        {uses.github && (
          <span data-use data-field="github" className="min-w-0">
            <Account uses={uses} onChange={onChange} />
          </span>
        )}
        {uses.browser && (
          <span data-use data-field="browser" className="min-w-0">
            <Browser uses={uses} onChange={onChange} />
          </span>
        )}
      </div>
      <Failed field="github" className="px-4 pb-2.5" />
      <Failed field="browser" className="px-4 pb-2.5" />
    </div>
  );
}

const ADD = "flex h-10 w-full shrink-0 cursor-pointer items-center gap-2.5 ps-4 text-start text-label text-muted-foreground hover:bg-fill-subtle hover:text-foreground focus-visible:focus-ring";
const PLUS = (
  <span className="flex size-6 items-center justify-center">
    <Plus className="size-icon-md" />
  </span>
);
const PICK = "flex min-h-menu-item w-full cursor-pointer items-center gap-2 rounded-menu-item px-2 text-start text-label hover:bg-fill focus-visible:focus-ring";

/** A new folder, or a project from another space. */
function AddProject({ space }: { space: Space }) {
  const { list, ofProject } = useSpaces();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const others = (useProjects() ?? []).filter((each) => !each.pending && !each.out_of_sidebar && ofProject(each) !== space.id);
  if (others.length === 0) {
    return (
      <button type="button" className={ADD} onClick={() => openAddProject("", space.id)}>
        {PLUS}
        Add project
      </button>
    );
  }
  const shown = others.filter((each) => each.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Popover open={open} onOpenChange={(to) => (setOpen(to), setQuery(""))}>
      <PopoverTrigger render={<button type="button" className={ADD} />}>
        {PLUS}
        Add project
      </PopoverTrigger>
      <PopoverContent side="bottom" align="start" aria-label="Add project" className="flex max-h-select-room w-64 flex-col">
        <button type="button" className={PICK} onClick={() => (setOpen(false), openAddProject("", space.id))}>
          <FolderPlus className="size-icon-md text-muted-foreground" />
          Choose a folder…
        </button>
        {others.length > 0 && (
          <>
            <div className="mx-1 my-1 h-px shrink-0 bg-border" />
            <div className="p-1">
              <Input aria-label="Find a project" placeholder="Move one here" value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
            </div>
            <div className="min-h-0 overflow-y-auto">
              {shown.map((each) => (
                <button key={each.id} type="button" className={PICK} onClick={() => (setOpen(false), void putProject(each, space.id))}>
                  <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
                  <span className="min-w-0 flex-1 truncate">{each.name}</span>
                  <span className="max-w-24 truncate text-xs text-faint-foreground">in {list.find((of) => of.id === ofProject(each))?.name}</span>
                </button>
              ))}
              {shown.length === 0 && <p className="px-2 py-1.5 text-xs text-faint-foreground">No projects match</p>}
            </div>
          </>
        )}
      </PopoverContent>
    </Popover>
  );
}

/** What a project uses: its own in full, the space's quietly. */
const Use = ({ own, followed }: { own: string | undefined; followed: string }) => (
  <span data-use className={cx("truncate ps-3", !own && "text-faint-foreground")}>
    {own ?? followed}
  </span>
);

/** Its projects, what each uses beside it, each opening its settings; dragged or stepped with ⌥↑ and ⌥↓ to its place, or let go on a space at the foot. */
function Projects({ projects, uses }: { projects: Shown[]; uses: Uses }) {
  const all = useAllProjects() ?? [];
  const rows = use(RowsHere) ?? [];
  const { ofProject } = useSpaces();
  const folders = useFolders(projects.map((each) => each.folder));
  const order = (ids: string[]) => void orderProjects(all, ids);
  const hold = (each: Shown | null) => void Object.assign(heldProject, each ? { id: each.id, name: each.name, space: ofProject(each), pinned: Boolean(each.pinned) } : { id: "" });
  const { nav, lift, laid, zone, tileDrag } = useTileDrag(projects, PROJECT_DRAG, order, { hold });
  const login = ({ github }: Project, account: string | null | undefined) => (account ? `@${loginOn(loginOf(github, account))}` : undefined);
  const profile = (id: string | null | undefined) => uses.profiles.find((each) => each.id === id)?.name;
  const step = (at: number) => (event: KeyboardEvent) => {
    const by = event.altKey ? { ArrowUp: -1, ArrowDown: 1 }[event.key] : undefined;
    if (!by) return;
    event.preventDefault();
    const ids = laid.map((each) => each.id);
    if (ids[at + by]) order(ids.toSpliced(at, 1).toSpliced(at + by, 0, ids[at]!));
  };
  return (
    <div ref={nav} {...zone} className="flex flex-col divide-y divide-divider empty:hidden">
      {laid.map((each, at) => (
        <ContextMenu key={each.id} disabled={each.pending}>
          <ContextMenuTrigger render={<div data-tile-slot={each.id} data-lifted={lift?.id === each.id || undefined} className="data-lifted:*:invisible" {...(!each.pending && tileDrag(each))} />}>
            {/* One still being added has no settings yet. */}
            <button type="button" aria-label={`${each.name} settings`} title="Project settings" aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" disabled={each.pending} data-uses={Number(uses.github) + Number(uses.browser)} className="projects-grid project-row h-11.25 w-full cursor-pointer ps-4 pe-2 text-start text-label hover:bg-fill-subtle focus-visible:focus-ring disabled:cursor-default disabled:opacity-disabled" onClick={() => openProject(each.id)} onKeyDown={step(at)}>
              <span className="flex min-w-0 items-center gap-2.5">
                <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-6 text-2xs" />
                <span className="max-w-full min-w-0 shrink-0 truncate">{each.name}</span>
                {folders[each.folder]?.kind === "missing" ? (
                  <span className="flex shrink-0 items-center gap-1 text-xs text-warning">
                    <Warning className="size-icon-sm" />
                    Folder missing
                  </span>
                ) : (
                  <span className="min-w-0 truncate text-xs text-faint-foreground">{shortPath(each.folder)}</span>
                )}
              </span>
              {uses.github && <Use own={login(each, each.github_account)} followed={login(each, (each.follows?.github?.space !== false && uses.account) || each.follows?.github?.value) ?? "Default"} />}
              {uses.browser && <Use own={profile(each.browser_profile)} followed={profile(uses.profile) ?? profile(each.follows?.browser?.value) ?? "Default"} />}
              <span className="project-gear flex size-7 items-center justify-center rounded-control text-muted-foreground">
                <Settings className="size-icon-md" />
              </span>
            </button>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ProjectMenuItems project={each} chats={rows.filter((row) => row.project === each.id)} />
          </ContextMenuContent>
        </ContextMenu>
      ))}
    </div>
  );
}

export function SpacePage({ space }: { space: Space }) {
  const save = useSave();
  const { list, ofProject } = useSpaces();
  const mine = (useProjects() ?? []).filter((each) => !each.out_of_sidebar && ofProject(each) === space.id);
  // The name as typed, till the field is left; then the one kept, so an empty one goes back.
  const [typed, setTyped] = useState<string | null>(null);
  const only = list.length === 1;
  const change: Change = (part, field) => save(field, () => saveSpace(space.id, part));
  const uses = useUses(space);
  return (
    <Columns label="Colour" crumbs={<Crumbs steps={[{ name: space.name }]} />} aside={<Studio key={space.id} look={lookOf(space)} onLook={(look) => change(kept(look), "theme")} />}>
      <div className="flex items-center gap-4 pt-2 pb-7">
        <IconField space={space} onChange={(part) => change(part, "icon")} />
        <div className="min-w-0">
          <NameField label="Space name" text={typed ?? space.name} onText={(text) => (setTyped(text), text.trim() && change({ name: text.trim() }, "name"))} onBlur={() => setTyped(null)} onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.target as HTMLElement).blur()} />
          <Failed field="icon" className="px-2" />
        </div>
      </div>
      <section data-field="projects">
        <div data-uses={Number(uses.github) + Number(uses.browser)} className="projects-grid mb-2 pe-2 text-xs font-medium text-muted-foreground">
          <h2>Projects</h2>
          {uses.github && <span data-use className="ps-3">GitHub account</span>}
          {uses.browser && <span data-use className="ps-3">Browser profile</span>}
        </div>
        <div className={cx(CARD, "overflow-hidden")}>
          {(uses.github || uses.browser) && <AllProjects uses={uses} projects={mine} onChange={change} />}
          <Projects projects={mine} uses={uses} />
          <AddProject space={space} />
        </div>
      </section>
      <Views space={space} projects={mine} onChange={change} />
      <div className="mt-auto flex items-center gap-2 pt-3">
        <Remove disabled={only} onClick={() => deleting.set(space.id)}>
          <Trash />
          Delete space…
        </Remove>
        {only && <span className="text-xs text-faint-foreground">Your only space stays</span>}
      </div>
    </Columns>
  );
}

/** Kept in the window till Create: the window wears its theme as it's picked. */
export function NewSpace({ draft }: { draft: Space }) {
  const picks = draftPicks.use();
  const { list, ofProject } = useSpaces();
  const offered = (useProjects() ?? []).filter((each) => !each.out_of_sidebar && !each.pending);
  const named = draft.name.trim() !== "";
  const uses = useUses(draft);
  const change = (part: Partial<Space>) => {
    const now = draftSpace.get();
    if (now) draftSpace.set({ ...now, ...part });
  };
  const create = () => {
    if (!named) return;
    void createSpace();
    openSpace(draft.id);
  };
  return (
    <form className="contents" onSubmit={(event) => (event.preventDefault(), create())}>
      <Columns label="Colour" crumbs={<Crumbs title="New space" steps={[]} />} aside={<Studio look={lookOf(draft)} onLook={(look) => change(kept(look))} />}>
        <div data-tour="new-space" className="flex items-center gap-4 pt-2 pb-7">
          <IconField space={draft} onChange={change} />
          <input id="space-name" autoFocus aria-label="Space name" placeholder="Space name" maxLength={80} spellCheck={false} value={draft.name} onChange={(event) => change({ name: event.currentTarget.value })} className={NAME} />
        </div>
        {offered.length > 0 && (
          <section>
            <Title>Move projects here</Title>
            <div className={cx(CARD, "overflow-hidden")}>
              {offered.map((each) => {
                const on = picks.includes(each.id);
                return (
                  <button key={each.id} type="button" role="checkbox" aria-checked={on} className={cx(LINE, "cursor-pointer hover:bg-fill-subtle focus-visible:focus-ring")} onClick={() => draftPicks.set(on ? picks.filter((id) => id !== each.id) : [...picks, each.id])}>
                    <CheckboxMark checked={on} />
                    <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
                    <span className="min-w-0 flex-1 truncate">{each.name}</span>
                    <span className="max-w-24 truncate pe-1.5 text-xs text-faint-foreground">in {list.find((of) => of.id === ofProject(each))?.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        )}
        <Views space={draft} projects={offered.filter((each) => picks.includes(each.id))} onChange={change} />
        {(uses.github || uses.browser) && (
          <section className="mt-7">
            <Title>Its projects use</Title>
            <div className={CARD}>
              {uses.github && (
                <Row label="GitHub account" field="github">
                  <Account uses={uses} onChange={change} />
                </Row>
              )}
              {uses.browser && (
                <Row label="Browser profile" field="browser">
                  <Browser uses={uses} onChange={change} />
                </Row>
              )}
            </div>
          </section>
        )}
        <div className="mt-auto flex justify-end gap-2 pt-5">
          <Button variant="outline" onClick={stepBack}>
            Cancel
          </Button>
          <Button type="submit" disabled={!named}>
            Create space
          </Button>
        </div>
      </Columns>
    </form>
  );
}
