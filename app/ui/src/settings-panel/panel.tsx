import { type ReactNode, useEffect, useRef, useState } from "react";

import { TooltipIconButton } from "../components/icon-button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "../components/menu";
import { ArrowLeft, Check, ChevronUpDown, Plus, X } from "../icons";
import { type Project, useProjects } from "../projects/projects";
import { blocked } from "../shell/titlebar";
import { useActiveSpace } from "../sidebar/active";
import { ProjectBadge } from "../sidebar/row";
import { SpaceMark } from "../sidebar/space-mark";
import { draftSpace, newSpace, useSpaces } from "../sidebar/spaces";
import { ALL_SPACES, type Space } from "../../../shared/spaces";
import { Owner } from "./parts";
import { ProjectPage } from "./project";
import { NewSpace, SpacePage } from "./space";
import { closePanel, follow, forget, isOpen, openProject, openSpace, panel, stepBack, type View } from "./store";

const Badge = ({ project }: { project: Project }) => <ProjectBadge id={project.id} name={project.name} icon={project.icon} colour={project.colour} />;

/** The title is the way to any other space or project without closing. */
function Switcher({ mark, name, current, home }: { mark: ReactNode; name: string; current: string; home: Space | undefined }) {
  const { all, list, ofProject } = useSpaces();
  const mine = (useProjects() ?? []).filter((each) => !each.pending && !each.out_of_sidebar && (home?.id === ALL_SPACES || ofProject(each) === home?.id));
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger aria-label={`${name}, switch settings`} className="group flex h-7.5 min-w-0 cursor-pointer items-center gap-2 rounded-control px-2 text-sm font-semibold hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
        {mark}
        <span className="truncate">{name}</span>
        <ChevronUpDown className="size-icon-sm shrink-0 text-faint-foreground group-hover:text-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60" finalFocus={() => document.getElementById("space-name") ?? true}>
        {mine.length > 0 && <DropdownMenuLabel variant="heading">Projects in {home?.name}</DropdownMenuLabel>}
        {mine.map((each) => (
          <DropdownMenuItem key={each.id} onClick={() => openProject(each.id)}>
            <Badge project={each} />
            <span className="min-w-0 flex-1 truncate">{each.name}</span>
            {current === each.id && <Check />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuLabel variant="heading">Spaces</DropdownMenuLabel>
        {[...(all ? [all] : []), ...list].map((each) => (
          <DropdownMenuItem key={each.id} onClick={() => openSpace(each.id)}>
            <SpaceMark space={each} />
            <span className="min-w-0 flex-1 truncate">{each.name}</span>
            {current === each.id && <Check />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem onClick={() => newSpace(list)}>
          <Plus />
          New space
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The page's slide in is done by then (theme.css's panel-page), and its closing fade. */
const SETTLED_MS = 320;
const FOUND_MS = 1200;

/** Space and project settings beside the sidebar, the chat still in view; one mounted in the window. */
export function SettingsPanel() {
  const { views, back, field } = panel.use();
  const draft = draftSpace.use();
  const { space: here } = useActiveSpace();
  const { all, list, ofProject } = useSpaces();
  const projects = useProjects();
  const box = useRef<HTMLDivElement>(null);
  const open = draft !== null || views.length > 0;
  // What it showed stays through its closing fade, then goes.
  const [kept, setKept] = useState<{ draft: Space | null; view: View | undefined } | null>(null);
  const view = draft ? undefined : views.at(-1);
  useEffect(() => {
    if (open) return setKept({ draft, view });
    const gone = setTimeout(() => setKept(null), SETTLED_MS);
    return () => clearTimeout(gone);
  }, [open, draft, view]);
  const now = open ? { draft, view } : kept;

  const every = [...(all ? [all] : []), ...list];
  const project = now?.view?.kind === "project" ? projects?.find((each) => each.id === now.view!.id) : undefined;
  const space = now?.view?.kind === "space" ? every.find((each) => each.id === now.view!.id) : undefined;
  const home = project && (here === ALL_SPACES ? all : list.find((each) => each.id === ofProject(project)));
  const shown = now?.draft ?? project ?? space;
  const key = now?.draft ? "new" : now?.view ? `${now.view.kind}:${now.view.id}` : "";

  useEffect(() => follow(here, project && ofProject(project)), [here]);
  const removed = view?.kind === "project" && projects !== undefined && !projects.some((each) => each.id === view.id);
  useEffect(() => void (removed && stepBack()), [removed]);
  const id = shown?.id;
  useEffect(() => () => void (id && forget(id)), [id]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || !isOpen() || blocked()) return;
      event.preventDefault();
      stepBack();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, []);

  // The setting asked for: scrolled to, lit once, and ready to type in.
  useEffect(() => {
    if (!field || !key) return;
    const wait = setTimeout(() => {
      const at = box.current?.querySelector<HTMLElement>(`[data-field="${field.name}"]`);
      if (!at) return;
      at.scrollIntoView({ block: "center" });
      const input = at.querySelector("input");
      input?.focus();
      if (field.name === "name") return input?.select();
      at.classList.add("found");
      setTimeout(() => at.classList.remove("found"), FOUND_MS);
    }, SETTLED_MS);
    return () => clearTimeout(wait);
  }, [field, key]);

  return (
    <div data-open={open || undefined} inert={!open} className="side-panel">
      {shown && (
        <aside aria-label={now?.draft ? "New space" : project ? "Project settings" : "Space settings"} className="flex flex-col overflow-clip">
          <header className="flex h-11 shrink-0 items-center gap-0.5 px-2">
            {project && (
              <TooltipIconButton tooltip={`Back to ${home?.name}`} size="icon-md" onClick={() => openSpace(home?.id ?? here, undefined, true)}>
                <ArrowLeft />
              </TooltipIconButton>
            )}
            {now?.draft && (
              <TooltipIconButton tooltip="Back" size="icon-md" onClick={stepBack}>
                <ArrowLeft />
              </TooltipIconButton>
            )}
            {project && <Switcher mark={<Badge project={project} />} name={project.name} current={project.id} home={home} />}
            {space && <Switcher mark={<SpaceMark space={space} />} name={space.name} current={space.id} home={space} />}
            {now?.draft && <h2 className="px-1.5 text-sm font-semibold">New space</h2>}
            <TooltipIconButton tooltip="Close" shortcut="esc" size="icon-md" className="ms-auto" onClick={closePanel}>
              <X />
            </TooltipIconButton>
          </header>
          <Owner value={{ id: shown.id, name: shown.name }}>
            <div key={key} ref={box} data-from={back ? "back" : undefined} className="panel-page scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-3 pt-1 pb-3">
              {project && <ProjectPage project={project} />}
              {space && <SpacePage space={space} />}
              {now?.draft && <NewSpace draft={now.draft} />}
            </div>
          </Owner>
        </aside>
      )}
    </div>
  );
}
