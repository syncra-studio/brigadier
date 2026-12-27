import { flushSync } from "react-dom";

import { Sheet } from "../components/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { useDaemon } from "../daemon";
import { ChevronDown } from "../icons";
import { newSession } from "../home/start";
import { ProjectSources } from "../onboarding/projects";
import { draftSpace, useSpaces } from "../sidebar/spaces";
import { addPicks, type Picked } from "./adding";
import { addSheet, daemonSource, showProject } from "./store";

/*
 * Add project (owner, 13 Dec): a sheet over the window with onboarding's sources in it, This Mac, the GitHub accounts and
 * New. It shuts at once and each pick adds by itself (adding.ts) in the space it was opened from (its title's menu
 * changes it), a new space kept by it; Home's composer opens on the first with the keyboard in it.
 */

const close = (landed = false) => addSheet.set({ ...addSheet.get(), open: false, landed });
const FOCUS = {
  initialFocus: () => document.querySelector<HTMLElement>("[data-source-field]:enabled") ?? true,
  // Escaped, back where it was; after an add it's in Home's composer already.
  finalFocus: () => !addSheet.get().landed,
};

export function AddProjectSheet() {
  const { open, path, space } = addSheet.use();
  const seen = useSpaces();
  const draft = draftSpace.use();
  const into = draft?.id === space ? draft : (seen.list.find((each) => each.id === space) ?? seen.list[0]!);
  return (
    <Sheet open={open} onClose={() => close()} title={`Add to ${into.name}`} focus={FOCUS}>
      <Inside space={into.id} name={into.name} path={path} />
    </Sheet>
  );
}

/** The title's space: with more than one, a small menu to change where the add goes. */
function SpacePick({ space, name }: { space: string; name: string }) {
  const { list } = useSpaces();
  if (list.length < 2) return name;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger className="-mx-1 flex cursor-pointer items-center gap-0.5 rounded-control px-1 py-0.5 outline-none hover:bg-fill focus-visible:focus-ring aria-expanded:bg-fill">
        {name}
        <ChevronDown aria-hidden className="size-icon-sm text-faint-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup value={space} onValueChange={(id: string) => addSheet.set({ ...addSheet.get(), space: id })}>
          {list.map((each) => (
            <DropdownMenuRadioItem key={each.id} value={each.id}>
              {each.name}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The sheet's inside, mounted only while it's open: the sources are read then, and each opening starts over. */
function Inside({ space, name, path }: { space: string; name: string; path: string }) {
  const { daemon } = useDaemon();
  const add = (picks: Picked[]) => {
    // Enter again while it fades out adds nothing twice.
    if (!addSheet.get().open) return;
    // Shut first: while it's open it takes back any focus put behind it.
    flushSync(() => close(true));
    addPicks(picks, space);
  };
  return (
    <ProjectSources
      source={daemonSource}
      offline={!daemon}
      initialPath={path}
      // One added already opens, in its own space.
      onExisting={(id) => (flushSync(() => close(true)), showProject(id), newSession(id))}
      onPicks={add}
      header={
        <header className="flex shrink-0 items-center gap-1 px-6 pt-6 font-display text-base leading-none font-medium">
          Add to <SpacePick space={space} name={name} />
        </header>
      }
      inset="mt-5 pb-5"
      one="Add"
      wide
    />
  );
}
