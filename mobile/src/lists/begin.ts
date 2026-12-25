// Where New chat and Add project go from the sessions list: into the slide's own space,
// its computer brought to the front first.
import { useCallback } from "react";
import { focus, macNow } from "../link";
import type { Listed, ListedProject, ListedSpace } from "../mac/mac";
import { type buildSlides, lastProject } from "./layout";

export function useBegin({ meta, rows, pcs, connectedSet, onNew, onChat, onAddProject }: { meta: ReturnType<typeof buildSlides>; rows: Listed[]; pcs: { pk: string }[]; connectedSet: ReadonlySet<string>; onNew: (project: ListedProject) => void; onChat: () => void; onAddProject: (space: ListedSpace) => void }) {
  const { byName, selectedSpace } = meta;
  const ensureConnectedFocus = useCallback(() => {
    if (!connectedSet.has(macNow()) && pcs[0]) focus(pcs[0].pk);
  }, [connectedSet, pcs]);

  const startNewInSpace = useCallback((target: ListedSpace | null = selectedSpace) => {
    ensureConnectedFocus();
    if (target) focus(target.mac);
    const spaceProjects = target ? byName.filter((p) => p.mac === target.mac && meta.spaceKeyOfProject(p) === `${target.mac}:${target.id}`) : byName.filter((p) => connectedSet.has(p.mac));
    const pickedProj = lastProject(rows, spaceProjects) ?? spaceProjects[0];
    if (pickedProj) onNew(pickedProj);
    else onChat();
  }, [ensureConnectedFocus, connectedSet, selectedSpace, byName, meta, rows, onNew, onChat]);

  /** A chat in no project, in `sp`. */
  const startChatIn = (sp: ListedSpace) => (ensureConnectedFocus(), focus(sp.mac), onChat());

  const addProjectTo = (sp: ListedSpace) => {
    ensureConnectedFocus();
    focus(sp.mac);
    onAddProject(sp);
  };

  return { startNewInSpace, startChatIn, addProjectTo };
}
