// Where New chat and Add project go from the sessions list: into the slide's own space or, on All spaces, into the space
// a new chat starts in, its computer brought to the front first.
import { useCallback } from "react";
import { ALL_SPACES } from "../../../app/shared/spaces";
import { focus, macNow } from "../link";
import type { Listed, ListedProject, ListedSpace } from "../mac/mac";
import { type buildSlides, lastProject } from "./layout";
import { ownHome } from "./spaces";

export function useBegin({ meta, rows, pcs, connectedSet, onNew, onChat, onAddProject }: { meta: ReturnType<typeof buildSlides>; rows: Listed[]; pcs: { pk: string }[]; connectedSet: ReadonlySet<string>; onNew: (project: ListedProject) => void; onChat: () => void; onAddProject: (space: ListedSpace) => void }) {
  const { byName, selectedSpace, spaceList } = meta;
  const ensureConnectedFocus = useCallback(() => {
    if (!connectedSet.has(macNow()) && pcs[0]) focus(pcs[0].pk);
  }, [connectedSet, pcs]);

  const homeOf = useCallback((sp: ListedSpace) => ownHome(sp, spaceList, connectedSet), [spaceList, connectedSet]);

  const startNewInSpace = useCallback((asked: ListedSpace | null = selectedSpace) => {
    const target = asked?.id === ALL_SPACES ? null : asked;
    ensureConnectedFocus();
    if (asked && !target) focus(homeOf(asked).mac);
    if (target) focus(target.mac);
    const spaceProjects = target ? byName.filter((p) => p.mac === target.mac && meta.spaceKeyOfProject(p) === `${target.mac}:${target.id}`) : byName.filter((p) => connectedSet.has(p.mac));
    const pickedProj = lastProject(rows, spaceProjects) ?? spaceProjects[0];
    if (pickedProj) onNew(pickedProj);
    else onChat();
  }, [ensureConnectedFocus, homeOf, connectedSet, selectedSpace, byName, meta, rows, onNew, onChat]);

  /** A chat in no project, in `sp`. */
  const startChatIn = (sp: ListedSpace) => (ensureConnectedFocus(), focus(homeOf(sp).mac), onChat());

  const addProjectTo = (sp: ListedSpace) => {
    const home = homeOf(sp);
    ensureConnectedFocus();
    focus(home.mac);
    onAddProject(home);
  };

  return { homeOf, startNewInSpace, startChatIn, addProjectTo };
}
