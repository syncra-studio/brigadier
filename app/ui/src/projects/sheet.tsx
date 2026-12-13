import { Sheet } from "../components/dialog";
import { useDaemon, view } from "../daemon";
import { newSession } from "../home/start";
import { ProjectSources } from "../onboarding/projects";
import { ALL, setSpaceHere } from "../sidebar/here";
import { draftSpace, keepDraft, putProject, useSpaces } from "../sidebar/spaces";
import { landing } from "./adding";
import { addSheet, daemonSource, showProject } from "./store";

/*
 * Add project (owner, 13 Dec): a sheet over the window with onboarding's sources in it, This Mac, the GitHub accounts and
 * New. What's added lands in the space it was opened from, a new space kept by it, and Home's composer opens on the first.
 */

const close = () => addSheet.set({ ...addSheet.get(), open: false });

export function AddProjectSheet() {
  const { open, path, space } = addSheet.use();
  const seen = useSpaces();
  const draft = draftSpace.use();
  const into = draft?.id === space ? draft : (seen.list.find((each) => each.id === space && space !== ALL) ?? seen.list[0]!);
  return (
    <Sheet open={open} onClose={close} title={`Add to ${into.name}`}>
      <Inside space={into.id} name={into.name} path={path} />
    </Sheet>
  );
}

/** The sheet's inside, mounted only while it's open: the sources are read then, and each opening starts over. */
function Inside({ space, name, path }: { space: string; name: string; path: string }) {
  const { daemon } = useDaemon();
  const done = async (ids: string[]) => {
    if (draftSpace.get()?.id === space && !(await keepDraft())) return;
    // Rust puts a new project in the first space; each goes where the sheet was opened.
    for (const id of ids) void putProject({ id, name: view.projects?.find((each) => each.id === id)?.name ?? "the project" }, space);
    close();
    setSpaceHere(space);
    if (!ids[0]) return;
    landing.set({ id: ids[0] });
    newSession(ids[0]);
  };
  return (
    <ProjectSources
      source={daemonSource}
      offline={!daemon}
      initialPath={path}
      // One added already opens, in its own space.
      onExisting={(id) => (close(), showProject(id), newSession(id))}
      onDone={done}
      header={
        <header aria-hidden className="shrink-0 px-6 pt-6 font-display text-base leading-none font-medium">
          Add to {name}
        </header>
      }
      inset="mt-5 pb-5"
      one="Add"
    />
  );
}
