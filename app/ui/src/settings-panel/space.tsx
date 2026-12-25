import { type KeyboardEvent, useState, use } from "react";

import { useProfiles } from "../browser/profiles";
import { Button } from "../components/button";
import { CheckboxMark } from "../components/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../components/collapsible";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { Input } from "../components/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { Segmented } from "../components/segmented";
import { Select } from "../components/select";
import { ChevronDown, ChevronRight, FolderPlus, Plus, Trash, Warning } from "../icons";
import { SimpleSmile } from "../icons/note";
import { orderProjects, type Project, setProject, type Shown, useAllProjects, useProjects } from "../projects/projects";
import { openAddProject } from "../projects/store";
import { useScopes } from "../pull-requests/sections";
import { RowsHere } from "../session/thread";
import { heldProject, PROJECT_DRAG } from "../sidebar/drop";
import { ProjectMenuItems } from "../sidebar/project-row";
import { ProjectBadge, TAGS } from "../sidebar/row";
import { IconField, LookDot, lookName, ThemePanel } from "../sidebar/space-look";
import { SpaceMark, spaceTint } from "../sidebar/space-mark";
import { deleting } from "../sidebar/space-menu";
import { createSpace, draftPicks, draftSpace, putProject, removingAll, saveSpace, useSpaces } from "../sidebar/spaces";
import { useTileDrag } from "../sidebar/tile-drag";
import { loginOf } from "../../../shared/projects";
import { ALL_SPACES, type Space } from "../../../shared/spaces";
import { plural } from "../../../shared/words";
import { CARD, Failed, LINE, loginOn, Login, NameField, PRESS, Profile, Row, Title, useFolders, useSave } from "./parts";
import { attempt, openProject, openSpace, stepBack } from "./store";

/*
 * A space's page of the settings panel: its icon and name, its theme and view, its projects, and what its projects
 * use; All spaces has the spaces it shows instead. New space is the same page before the space is made.
 */

type Change = (part: Partial<Space>, field: string) => void;

const VIEWS = [
  { value: "inbox", label: "Inbox" },
  { value: "projects", label: "Projects" },
] as const;

/** The colours at hand; opened, the whole pad in their place. */
function Theme({ look, onChange }: { look: Space; onChange: Change }) {
  const [open, setOpen] = useState(false);
  const pick = (part: Partial<Space>) => onChange(part, "theme");
  return (
    <div data-field="theme" className={cx(CARD, "divide-y-0!")}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger className={cx(LINE, PRESS)}>
          <span className="flex-1">Theme</span>
          <LookDot look={look} className="size-2.5" />
          <span className="text-muted-foreground">{lookName(look)}</span>
          <ChevronDown className={cx("size-icon-sm text-faint-foreground transition-transform", open && "rotate-180")} />
        </CollapsibleTrigger>
        {!open && (
          <div role="radiogroup" aria-label="Colours" className="grid grid-cols-10 justify-items-center px-2 pb-2.5">
            {TAGS.map((_, colour) => {
              const dot = { name: "", colour };
              const on = look.hue == null && !look.depth && spaceTint(look) === colour;
              return (
                <button key={colour} type="button" role="radio" aria-label={lookName(dot)} title={lookName(dot)} aria-checked={on} onClick={() => pick({ colour, hue: null, depth: null })} className="flex size-7 cursor-pointer items-center justify-center rounded-capsule hover:bg-fill focus-visible:focus-ring">
                  <LookDot look={dot} className={cx("size-4.5", on && "outline-2 outline-offset-2 outline-foreground")} />
                </button>
              );
            })}
          </div>
        )}
        <CollapsibleContent>
          <ThemePanel look={look} onLook={pick} />
        </CollapsibleContent>
      </Collapsible>
      <Failed field="theme" />
    </div>
  );
}

const ViewCard = ({ space, onChange }: { space: Space; onChange: Change }) => (
  <div className={CARD}>
    <Row label="View" field="view">
      <Segmented label="View" value={space.view ?? "inbox"} options={VIEWS} onChange={(view) => onChange({ view }, "view")} />
    </Row>
  </div>
);

/** The GitHub account and browser profile the space's projects use where they have no pick of their own, each with more than one to pick from. */
function Accounts({ space, projects, onChange }: { space: Space; projects: Project[]; onChange: Change }) {
  const scopes = useScopes();
  const signedIn = scopes?.githubAccounts ?? (scopes?.accounts ?? []).filter((each) => !each.includes(":") || each.startsWith("github:"));
  const profiles = useProfiles().filter((each) => !each.deleting);
  const account = space.github_account ?? "";
  const profile = space.browser_profile ?? "";
  // A pick signed out of since stays shown, so it can be seen and changed.
  const accounts = [...new Set([...signedIn, ...(account ? [account] : [])])];
  if (accounts.length < 2 && !account && profiles.length < 2 && !profile) return null;
  const own = { value: "", label: "Default" };
  const others = (apart: Project[], change: (project: Project) => void) =>
    apart.length > 0 && (
      <p className="-mt-1 flex items-center gap-2 px-3 pb-2.5 text-xs text-faint-foreground">
        <span className="min-w-0 truncate">{apart.length === 1 ? `${apart[0]!.name} uses another` : `${apart.length} projects use another`}</span>
        <Button variant="link-blue" size="inline" className="shrink-0" onClick={() => apart.forEach(change)}>
          {apart.length === 1 ? "Change it" : "Change them"}
        </Button>
      </p>
    );
  // Those with a pick of their own in place of this space's; one on another server never follows its account.
  const elsewhere = projects.filter(({ github, github_account: own, follows }) => account && own && follows?.github?.space && loginOf(github, own) !== loginOf(github, follows.github.value));
  const apart = projects.filter(({ browser_profile: own, follows }) => profile && follows?.browser?.space && own !== follows.browser.value && profiles.some((each) => each.id === own));
  return (
    <section>
      <Title>Its projects use</Title>
      <div className={CARD}>
        {(accounts.length > 1 || account) && (
          <div>
            <Row label="GitHub account" field="github">
              <Select label="GitHub account" value={account} className="max-w-44" options={[own, ...accounts.map((login) => ({ value: login, label: <Login login={loginOn(login)} /> }))]} onChange={(login) => onChange({ github_account: login || null }, "github")} />
            </Row>
            {others(elsewhere, (each) => void attempt(each.id, each.name, "github", () => setProject(each, { github_account: null }, ["--github-account", ""])))}
          </div>
        )}
        {(profiles.length > 1 || profile) && (
          <div>
            <Row label="Browser profile" field="browser">
              <Select
                label="Browser profile"
                value={profile}
                className="max-w-44"
                options={[own, ...profiles.map((each) => ({ value: each.id, label: <Profile {...each} /> })), ...(profile && !profiles.some((each) => each.id === profile) ? [{ value: profile, label: "Removed profile" }] : [])]}
                onChange={(id) => onChange({ browser_profile: id || null }, "browser")}
              />
            </Row>
            {others(apart, (each) => void attempt(each.id, each.name, "browser", () => setProject(each, { browser_profile: null }, ["--browser-profile", ""])))}
          </div>
        )}
      </div>
    </section>
  );
}

const PICK = "flex min-h-menu-item w-full cursor-pointer items-center gap-2 rounded-menu-item px-2 text-start text-label hover:bg-fill focus-visible:focus-ring";

/** A new folder, or a project from another space. */
function AddProject({ space }: { space: Space }) {
  const { list, ofProject } = useSpaces();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const others = (useProjects() ?? []).filter((each) => !each.pending && !each.out_of_sidebar && ofProject(each) !== space.id);
  if (others.length === 0) {
    return (
      <button type="button" className={cx(LINE, PRESS, "text-muted-foreground")} onClick={() => openAddProject("", space.id)}>
        <Plus className="size-icon-md" />
        Add project
      </button>
    );
  }
  const shown = others.filter((each) => each.name.toLowerCase().includes(query.trim().toLowerCase()));
  return (
    <Popover open={open} onOpenChange={(to) => (setOpen(to), setQuery(""))}>
      <PopoverTrigger render={<button type="button" className={cx(LINE, PRESS, "text-muted-foreground")} />}>
        <Plus className="size-icon-md" />
        Add project
      </PopoverTrigger>
      <PopoverContent side="right" align="start" sideOffset={16} aria-label="Add project" className="flex max-h-select-room w-64 flex-col">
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

/** Its projects, each opening its settings; dragged or stepped with ⌥↑ and ⌥↓ to its place, or let go on a space at the foot. */
function Projects({ projects }: { projects: Shown[] }) {
  const all = useAllProjects() ?? [];
  const rows = use(RowsHere) ?? [];
  const { ofProject } = useSpaces();
  const folders = useFolders(projects.map((each) => each.folder));
  const order = (ids: string[]) => void orderProjects(all, ids);
  const hold = (each: Shown | null) => void Object.assign(heldProject, each ? { id: each.id, name: each.name, space: ofProject(each), pinned: Boolean(each.pinned) } : { id: "" });
  const { nav, lift, laid, zone, tileDrag } = useTileDrag(projects, PROJECT_DRAG, order, { hold });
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
            <button type="button" aria-label={`${each.name} settings`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" disabled={each.pending} className={cx(LINE, PRESS, "disabled:opacity-disabled")} onClick={() => openProject(each.id)} onKeyDown={step(at)}>
              <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
              <span className="min-w-0 flex-1 truncate">{each.name}</span>
              {folders[each.folder]?.kind === "missing" && (
                <span className="flex shrink-0 items-center gap-1 text-xs text-warning">
                  <Warning className="size-icon-sm" />
                  Folder missing
                </span>
              )}
              <ChevronRight className="size-icon-sm shrink-0 text-faint-foreground" />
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

/** The spaces All spaces shows together. */
function Spaces({ projects }: { projects: Shown[] }) {
  const { list, ofProject } = useSpaces();
  return (
    <section>
      <Title>Shows everything in</Title>
      <div className={CARD}>
        {list.map((each) => (
          <button key={each.id} type="button" className={cx(LINE, PRESS)} onClick={() => openSpace(each.id)}>
            <SpaceMark space={each} />
            <span className="min-w-0 flex-1 truncate">{each.name}</span>
            <span className="shrink-0 text-xs text-faint-foreground">{plural(projects.filter((of) => ofProject(of) === each.id).length, "project")}</span>
            <ChevronRight className="size-icon-sm shrink-0 text-faint-foreground" />
          </button>
        ))}
      </div>
    </section>
  );
}

export function SpacePage({ space }: { space: Space }) {
  const save = useSave();
  const { list, ofProject } = useSpaces();
  const listed = (useProjects() ?? []).filter((each) => !each.out_of_sidebar);
  const mine = listed.filter((each) => ofProject(each) === space.id);
  // The name as typed, till the field is left; then the one kept, so an empty one goes back.
  const [typed, setTyped] = useState<string | null>(null);
  const all = space.id === ALL_SPACES;
  const only = !all && list.length === 1;
  const change: Change = (part, field) => save(field, () => saveSpace(space.id, part));
  return (
    <>
      <div className="flex items-center gap-3.5 px-1 pt-1 pb-1">
        <IconField space={space} onChange={(part) => change(part, "icon")}>
          <SpaceMark space={space} size="size-9 text-base" />
        </IconField>
        <NameField label="Space name" text={typed ?? space.name} onText={(text) => (setTyped(text), text.trim() && change({ name: text.trim() }, "name"))} onBlur={() => setTyped(null)} onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && (event.target as HTMLElement).blur()} />
      </div>
      <Failed field="icon" className="px-1" />
      <Theme look={space} onChange={change} />
      <ViewCard space={space} onChange={change} />
      {all ? (
        <Spaces projects={listed} />
      ) : (
        <>
          <section data-field="projects">
            <Title>Projects</Title>
            <div className={CARD}>
              <Projects projects={mine} />
              <AddProject space={space} />
            </div>
          </section>
          <Accounts space={space} projects={mine} onChange={change} />
        </>
      )}
      <div className="flex items-center gap-2 pt-1">
        <Button variant={only ? "soft" : "soft-destructive"} size="sm" disabled={only} onClick={() => (all ? removingAll.set(true) : deleting.set(space.id))}>
          <Trash />
          {all ? "Remove All spaces…" : "Delete space…"}
        </Button>
        {only && <span className="text-xs text-faint-foreground">Your only space stays</span>}
      </div>
    </>
  );
}

/** Kept in the window till Create: the window wears its theme as it's picked. */
export function NewSpace({ draft }: { draft: Space }) {
  const picks = draftPicks.use();
  const { list, ofProject } = useSpaces();
  const offered = (useProjects() ?? []).filter((each) => !each.out_of_sidebar && !each.pending);
  const named = draft.name.trim() !== "";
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
      <div className="flex items-center gap-3.5 px-1 pt-1 pb-1">
        <IconField space={draft} onChange={change}>
          {draft.icon ? <SpaceMark space={draft} size="size-9 text-base" /> : <SimpleSmile className="size-7 text-faint-foreground" />}
        </IconField>
        <span className="min-w-0 flex-1">
          <Input id="space-name" autoFocus aria-label="Space name" placeholder="Space name" maxLength={80} value={draft.name} onChange={(event) => change({ name: event.currentTarget.value })} />
        </span>
      </div>
      <Theme look={draft} onChange={change} />
      <ViewCard space={draft} onChange={change} />
      {offered.length > 0 && (
        <section>
          <Title>Move projects here</Title>
          <div className={CARD}>
            {offered.map((each) => {
              const on = picks.includes(each.id);
              return (
                <button key={each.id} type="button" role="checkbox" aria-checked={on} className={cx(LINE, PRESS)} onClick={() => draftPicks.set(on ? picks.filter((id) => id !== each.id) : [...picks, each.id])}>
                  <CheckboxMark checked={on} />
                  <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} />
                  <span className="min-w-0 flex-1 truncate">{each.name}</span>
                  <span className="max-w-24 truncate text-xs text-faint-foreground">in {list.find((of) => of.id === ofProject(each))?.name}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}
      <Accounts space={draft} projects={[]} onChange={change} />
      <div className="flex gap-2 pt-1 *:flex-1">
        <Button variant="outline" onClick={stepBack}>
          Cancel
        </Button>
        <Button type="submit" disabled={!named}>
          Create space
        </Button>
      </div>
    </form>
  );
}
