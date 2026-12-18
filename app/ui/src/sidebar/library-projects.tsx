import { useEffect, useRef, useState } from "react";

import { cx } from "../components/cx";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../components/menu";
import { useSidebar } from "../components/sidebar";
import { newSession } from "../home/start";
import { ArrowRight, DotsHorizontal, Pencil, Pin, PinFilled, Plus } from "../icons";
import { keepInSidebar } from "../projects/projects";
import { openAddProject, showProject } from "../projects/store";
import { SearchField } from "../settings/archived-toolbar";
import { CardButton } from "./card-button";
import { when } from "./library-archive";
import { askProjectRename, ProjectMenuItems } from "./project-row";
import { ProjectBadge, SessionRowItem } from "./row";
import type { Space } from "./space";
import { useSpaces } from "./spaces";
import type { SessionRow } from "./words";
import { attentionOf } from "../../../shared/rows";
import { plural, SIDEBAR_WORDS } from "../../../shared/words";

const placeOf = (row: SessionRow) => row.placed ?? row.sent;
const byPinThenSend = (a: SessionRow, b: SessionRow) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || placeOf(b) - placeOf(a);
/** When a project was last used: its latest session, else when it was added. */
const lastUsed = (each: Space) => Math.max(each.project!.added, ...each.rows.map(placeOf));

/**
 * Projects: a search over one list of the projects added, in sections (each space's, then the rest newest first), each row
 * with its sidebar toggle; beside it the chosen project's sessions and Open, which lands on its space. ↑↓ choose, ↵ opens.
 */
export function ProjectsPane({ shown, spaces, active, offline, onOpen, onRename, onSpace, onClose }: {
  shown: boolean;
  /** Every project with its chats, in the sidebar or not. */
  spaces: Space[];
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onSpace: (id: string) => void;
  onClose: () => void;
}) {
  const { library } = useSidebar();
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const side = useRef<HTMLDivElement>(null);
  // The search takes the keys as Projects shows, not when it's mounted hidden.
  useEffect(() => {
    if (library && shown) side.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [library, shown]);
  const typed = query.trim().toLowerCase();
  const found = spaces.filter((each) => each.project?.name.toLowerCase().includes(typed));
  // Those in the sidebar under their space's name (no name with one space), then the rest newest first.
  const seen = useSpaces();
  const kept = found.filter((each) => !each.project!.out_of_sidebar);
  const sections: [string, Space[]][] = [
    ...seen.list.map((one): [string, Space[]] => [seen.list.length > 1 ? one.name : "", kept.filter((each) => seen.ofProject(each.project!) === one.id)]),
    [SIDEBAR_WORDS.notInSidebar, found.filter((each) => each.project!.out_of_sidebar).toSorted((a, b) => lastUsed(b) - lastUsed(a))],
  ];
  const order = sections.flatMap(([, list]) => list);
  const keys = order.map((each) => each.id);
  const chosenKey = keys.find((key) => key === picked) ?? keys[0];
  const chosen = order.find((each) => each.id === chosenKey);
  useEffect(() => {
    if (chosenKey) side.current?.querySelector(`[data-choose="${CSS.escape(chosenKey)}"]`)?.scrollIntoView({ block: "nearest" });
  }, [chosenKey]);
  const open = (each: Space) => {
    if (each.project!.out_of_sidebar) void keepInSidebar(each.project!, true);
    onSpace(seen.ofProject(each.project!));
    onClose();
  };
  const toggle = (each: Space) => void keepInSidebar(each.project!, Boolean(each.project!.out_of_sidebar));
  const now = Date.now();
  return (
    <div className="app-no-drag flex min-h-0 flex-1 gap-3 ps-3 py-2.5">
      <div
        ref={side}
        className="flex w-65.5 shrink-0 flex-col gap-2.5"
        onKeyDown={(event) => {
          const target = event.target as HTMLElement;
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step && chosenKey) {
            event.preventDefault();
            const to = keys[Math.min(Math.max(keys.indexOf(chosenKey) + step, 0), keys.length - 1)]!;
            setPicked(to);
            if (target.dataset.choose) side.current?.querySelector<HTMLElement>(`[data-choose="${CSS.escape(to)}"]`)?.focus();
          } else if (event.key === "Enter" && chosenKey && (target.tagName === "INPUT" || target.dataset.choose)) {
            event.preventDefault();
            if (chosen) open(chosen);
          }
        }}
      >
        <div className="flex shrink-0 items-center gap-1">
          <SearchField label={`Search ${plural(spaces.filter((each) => each.project).length, "project")}`} value={query} onChange={setQuery} />
          <CardButton tip="Add project" className="size-7 svg:size-icon-md" onClick={() => openAddProject()}>
            <Plus />
          </CardButton>
        </div>
        <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
          {keys.length === 0 ? (
            <div className="flex flex-col items-start gap-1 px-2 py-2">
              <p className="text-xs text-faint-foreground">{typed ? `No project matches “${query.trim()}”` : "No projects yet."}</p>
              <button type="button" className="cursor-pointer rounded-control text-xs text-link hover:underline focus-visible:focus-ring" onClick={() => openAddProject()}>
                Add project
              </button>
            </div>
          ) : (
            sections.map(([title, list], index) => list.length > 0 && (
              <section key={index} className="flex flex-col">
                {title ? <p className="px-2 pt-3 pb-1 text-2xs font-semibold text-faint-foreground">{title}</p> : <div className="pt-2" />}
                <ul className="flex flex-col gap-px">
                  {list.map((each) => {
                    const project = each.project!;
                    const kept = !project.out_of_sidebar;
                    const tip = kept ? SIDEBAR_WORDS.removeFromSidebar : SIDEBAR_WORDS.addToSidebar;
                    return (
                      <li key={each.id} className={cx("group/row flex h-row items-center rounded-control hover:bg-fill", each === chosen && "bg-fill")}>
                        <button
                          type="button"
                          data-choose={each.id}
                          aria-current={each === chosen || undefined}
                          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2.25 ps-2 pe-1 text-start text-label focus-visible:focus-ring"
                          onClick={() => setPicked(each.id)}
                        >
                          <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} size="size-4 text-badge" />
                          <span className="min-w-0 flex-1 truncate">{project.name}</span>
                          {attentionOf(each.rows, active) && <span className="size-1.5 shrink-0 rounded-capsule bg-link" />}
                          <span className="shrink-0 text-2xs text-faint-foreground">{kept ? each.rows.length || "" : when(lastUsed(each), now)}</span>
                        </button>
                        <CardButton
                          tip={tip}
                          aria-pressed={kept}
                          className={cx("me-1", kept ? "text-link hover:text-link" : "opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100")}
                          onClick={() => toggle(each)}
                        >
                          {kept ? <PinFilled /> : <Pin />}
                        </CardButton>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
      {chosen && <ProjectDetail item={chosen} active={active} offline={offline} onOpen={onOpen} onRename={onRename} onClose={onClose} onLand={() => open(chosen)} />}
    </div>
  );
}

/** The chosen project: its name with Rename and More, its sessions and New session, and Open at the foot. */
function ProjectDetail({ item, active, offline, onOpen, onRename, onClose, onLand }: {
  item: Space;
  active: string | null;
  offline: boolean;
  onOpen: (id: string) => void;
  onRename: (row: SessionRow) => void;
  onClose: () => void;
  onLand: () => void;
}) {
  const project = item.project!;
  const rows = item.rows.toSorted(byPinThenSend);
  return (
    <div className="library-detail flex min-w-0 flex-1 flex-col p-2">
      <header className="flex h-9.5 shrink-0 items-center gap-2.25 px-2 text-sm font-semibold">
        <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} size="size-5.5 text-badge" />
        <span className="min-w-0 flex-1 truncate">{project.name}</span>
        <CardButton tip="Rename" onClick={() => askProjectRename(project)}>
          <Pencil />
        </CardButton>
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger render={<CardButton tip="More" />}>
            <DotsHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-48">
            <ProjectMenuItems project={project} chats={item.rows} />
          </DropdownMenuContent>
        </DropdownMenu>
      </header>
      <div className="scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto pt-0.5">
        {rows.length > 0 ? (
          <ul className="flex flex-col gap-px">
            {rows.map((row) => (
              <SessionRowItem
                key={row.id}
                row={row}
                project={project}
                active={row.id === active}
                offline={offline}
                onOpen={(id) => {
                  onOpen(id);
                  onClose();
                }}
                onRename={onRename}
              />
            ))}
          </ul>
        ) : (
          <p className="px-2.5 py-1.5 text-xs text-faint-foreground">No chats yet.</p>
        )}
        <button
          type="button"
          className="flex h-nav-row shrink-0 cursor-pointer items-center gap-2 rounded-control px-2.5 text-start text-label text-muted-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring"
          onClick={() => {
            // In its space, back in the sidebar if it was out.
            newSession(project.id);
            showProject(project.id, false);
            onClose();
          }}
        >
          <Plus aria-hidden className="size-icon-sm shrink-0" />
          New chat
        </button>
      </div>
      <button
        type="button"
        className="flex h-nav-row shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-control text-label text-link hover:bg-fill focus-visible:focus-ring svg:size-icon-sm"
        onClick={onLand}
      >
        Open {project.name}
        <ArrowRight aria-hidden />
      </button>
    </div>
  );
}
