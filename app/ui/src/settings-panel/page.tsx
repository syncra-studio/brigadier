import { Activity, useEffect, useRef } from "react";

import { Sheet } from "../components/dialog";
import { useProjects } from "../projects/projects";
import { pluginsAt } from "../settings/plugins-nav";
import { AppSettings } from "../settings/shell";
import { blocked, tabsBlocked } from "../shell/titlebar";
import { useActiveSpace } from "../sidebar/active";
import { draftSpace, useSpaces } from "../sidebar/spaces";
import { Owner } from "./parts";
import { ProjectPage } from "./project";
import { NewSpace, SpacePage } from "./space";
import { asked, beneath, closePanel, follow, forget, stepBack, useSettingsView, type View, viewAt } from "./store";

const FOUND_MS = 1200;

/** The app's, a space's or a project's settings, or a new space's, filling the main area. */
export function SettingsPage() {
  const view = useSettingsView();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || blocked()) return;
      event.preventDefault();
      stepBack();
    };
    addEventListener("keydown", onKeyDown);
    // Close tab closes the page, not the window.
    window.brigadier?.closesTab(true);
    const off = window.brigadier?.onMenu((command) => command === "close-tab" && !tabsBlocked() && closePanel());
    return () => {
      removeEventListener("keydown", onKeyDown);
      window.brigadier?.closesTab(false);
      off?.();
    };
  }, []);
  // A space's or project's stay under the app's own, unseen, with what was typed in them.
  const app = view?.kind === "settings" ? view : null;
  const owner = app ? viewAt(beneath) : view;
  return (
    <>
      {owner && <Activity mode={app ? "hidden" : "visible"}><OwnerSettings view={owner} /></Activity>}
      {app && <AppSettings route={app.id} />}
    </>
  );
}

/** The app's settings during the first launch, which has no main area or sidebar yet: a sheet over its step, which stays as it was. */
export function SetupSettings() {
  const view = useSettingsView();
  if (view?.kind !== "settings") return null;
  return (
    <Sheet open onClose={stepBack} title={pluginsAt(view.id) === null ? "Settings" : "Extensions"}>
      <AppSettings route={view.id} listed />
    </Sheet>
  );
}

function OwnerSettings({ view }: { view: View }) {
  const field = asked.use();
  const held = draftSpace.use();
  const { space: here } = useActiveSpace();
  const { list, ofProject } = useSpaces();
  const projects = useProjects();
  const box = useRef<HTMLDivElement>(null);

  const draft = held && held.id === view.id ? held : undefined;
  const project = view.kind === "project" ? projects?.find((each) => each.id === view.id) : undefined;
  const space = view.kind === "space" && !draft ? list.find((each) => each.id === view.id) : undefined;
  const shown = draft ?? project ?? space;

  useEffect(() => follow(here, project && ofProject(project)), [here]);
  // Removed since, or a new space's page that a reload lost.
  const gone = !shown && (view.kind === "project" ? projects !== undefined : list.length > 0);
  useEffect(() => void (gone && stepBack()), [gone]);
  const id = shown?.id;
  useEffect(() => () => void (id && forget(id)), [id]);

  // The setting asked for: scrolled to, lit once, and ready to type in.
  useEffect(() => {
    const at = field && id ? box.current?.querySelector<HTMLElement>(`[data-field="${field.name}"]`) : null;
    if (!at) return;
    at.scrollIntoView({ block: "center" });
    const input = at.querySelector("input");
    input?.focus();
    if (field!.name === "name") return input?.select();
    at.classList.add("found");
    const wait = setTimeout(() => at.classList.remove("found"), FOUND_MS);
    return () => (clearTimeout(wait), at.classList.remove("found"));
  }, [field, id]);

  return (
    <main ref={box} key={id} aria-label={draft ? "New space" : project ? "Project settings" : "Space settings"} className="@container min-h-0 flex-1 overflow-y-auto">
      {shown && (
        <Owner value={{ id: shown.id, name: shown.name }}>
          {draft && <NewSpace draft={draft} />}
          {project && <ProjectPage project={project} />}
          {space && <SpacePage space={space} />}
        </Owner>
      )}
    </main>
  );
}
