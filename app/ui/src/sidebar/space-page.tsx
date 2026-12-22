import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "../components/context-menu";
import { Input } from "../components/input";
import { ChevronRight, Plus } from "../icons";
import { orderProjects, type Shown, useAllProjects } from "../projects/projects";
import { openAddProject, openProject } from "../projects/store";
import { AccountsCard, IconField, ThemeRow } from "./create-space";
import { heldProject, PROJECT_DRAG } from "./drop";
import { spring, SPRINGS } from "./motion";
import { ProjectMenuItems } from "./project-row";
import { ProjectBadge } from "./row";
import { deleting } from "./space-menu";
import { SpaceMark } from "./space-mark";
import { editedSpace, removingAll, saveSpace, useSpaces } from "./spaces";
import { useTileDrag } from "./tile-drag";
import type { SessionRow } from "./words";
import { ALL_SPACES, type Space } from "../../../shared/spaces";

/*
 * Space settings, a page in the sidebar's own column over the space's list: its icon, name and theme, each kept as it
 * changes, the account and profile its projects take, then its projects, each opening its own settings.
 */

const ROW = "flex h-9 w-full cursor-pointer items-center gap-2 px-2.5 text-xs hover:bg-fill focus-visible:focus-ring";
const CARD = "flex shrink-0 flex-col overflow-hidden rounded-control bg-fill-subtle";

const done = () => editedSpace.set(null);

/** The page grows out of the pill's own mark, and settles under it. */
function useArrival() {
  const page = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = page.current;
    const motion = spring(SPRINGS.space);
    if (!el || !motion.duration) return;
    el.animate([{ opacity: 0, transform: "translateY(-10px)" }, { opacity: 1, transform: "none" }], { ...motion, fill: "backwards" });
    const from = document.querySelector("[data-pill-mark]")?.getBoundingClientRect();
    const mark = el.querySelector("[data-page-mark]");
    if (!from?.width || !mark) return;
    const to = mark.getBoundingClientRect();
    const by = `translate(${from.x + from.width / 2 - to.x - to.width / 2}px, ${from.y + from.height / 2 - to.y - to.height / 2}px) scale(${from.width / to.width})`;
    mark.animate([{ transform: by }, { transform: "none" }], { ...motion, fill: "backwards" });
  }, []);
  return page;
}

export function SpacePage({ space, projects, rows }: { space: Space; projects: Shown[]; rows: SessionRow[] }) {
  const page = useArrival();
  // The name as typed, till the field is left; then the one kept, so an empty or refused one goes back.
  const [typed, setTyped] = useState<string | null>(null);
  const only = useSpaces().list.length === 1;
  const isAll = space.id === ALL_SPACES;
  const save = (part: Partial<Space>) => saveSpace(space.id, part);
  return (
    <div
      ref={page}
      data-space-page
      className="col-start-1 row-start-1 flex min-h-0 min-w-0 flex-1 flex-col gap-4 px-1 pt-5"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        done();
      }}
    >
      <div className="hide-scrollbar scroll-edge-fade flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto">
        <header className="flex shrink-0 flex-col items-center gap-3 text-center">
          <div data-page-mark>
            <IconField space={space} onChange={save}>
              <SpaceMark space={space} size="size-9 text-xs" glyph="size-3/5" />
            </IconField>
          </div>
          <h2 className="text-sm font-semibold">Space settings</h2>
        </header>
        <Input
          id="space-name"
          autoFocus
          aria-label="Space name"
          placeholder="Space name"
          maxLength={80}
          className="shrink-0"
          value={typed ?? space.name}
          onChange={(event) => {
            setTyped(event.target.value);
            const name = event.target.value.trim();
            if (name) save({ name });
          }}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && done()}
        />
        <div className={CARD}>
          <ThemeRow label="Theme" space={space} onChange={save} />
        </div>
        {/* A project takes these from the space it is in, never from All spaces. */}
        {!isAll && <AccountsCard space={space} onChange={save} />}
        <section className="flex shrink-0 flex-col gap-1.5">
          <h3 className="px-1 text-xs font-medium text-faint-foreground">Projects</h3>
          <div className={CARD}>
            <ProjectList projects={projects} rows={rows} />
            <button type="button" className={`${ROW} text-muted-foreground hover:text-foreground`} onClick={() => openAddProject("", space.id)}>
              <span className="flex size-4 shrink-0 items-center justify-center">
                <Plus className="size-icon-xs" />
              </span>
              Add project
            </button>
          </div>
          <p className="px-1 text-2xs text-faint-foreground">
            {projects.length === 0 ? isAll ? "Add a folder you work in." : "Add a folder you work in, or move a project here from another space." : only ? "Drag to reorder." : "Drag to reorder, or onto a space below to move it."}
          </p>
        </section>
      </div>
      <footer className="flex shrink-0 flex-col gap-1">
        <Button className="w-full justify-center" onClick={done}>
          Done
        </Button>
        {(isAll || !only) && (
          <Button variant="ghost" className="w-full justify-center text-muted-foreground" onClick={() => (isAll ? removingAll.set(true) : deleting.set(space.id))}>
            {isAll ? "Remove All spaces…" : "Delete space…"}
          </Button>
        )}
      </footer>
    </div>
  );
}

/** The space's projects, each opening its settings; dragged or stepped with ⌥↑ and ⌥↓ to its place, or let go on a space at the foot. */
function ProjectList({ projects, rows }: { projects: Shown[]; rows: SessionRow[] }) {
  const all = useAllProjects() ?? [];
  const { ofProject } = useSpaces();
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
    <div ref={nav} {...zone}>
      {laid.map((each, at) => (
        <ContextMenu key={each.id} disabled={each.pending}>
          <ContextMenuTrigger render={<div data-tile-slot={each.id} data-lifted={lift?.id === each.id || undefined} className="data-lifted:*:invisible" {...(!each.pending && tileDrag(each))} />}>
            <button
              type="button"
              aria-label={`${each.name} settings`}
              aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
              // One still being added has no settings yet.
              disabled={each.pending}
              className={`${ROW} text-foreground disabled:opacity-disabled`}
              onClick={() => openProject(each.id)}
              onKeyDown={step(at)}
            >
              <ProjectBadge id={each.id} name={each.name} icon={each.icon} colour={each.colour} size="size-4 text-badge" />
              <span className="min-w-0 flex-1 truncate text-start">{each.name}</span>
              <ChevronRight className="size-icon-xs shrink-0 text-faint-foreground" />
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
