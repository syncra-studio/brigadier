// New chat's page colour and the space a chat of its own goes to: the project's space, else the one showing.
import { useSyncExternalStore } from "react";
import { macNow } from "../link";
import { activeSpace, INBOX_SPACE, ownSpace, pageTint } from "../lists/ground";
import { findSpaceFor } from "../lists/layout";
import { computers } from "../mac/mac";

/** A chat of its own, in the space showing on this computer, else the last shown (`--space`), as the desktop's; one that's gone goes to the first. */
export function scratch(): string[] {
  const key = ownSpace();
  const pk = macNow();
  const id = key.startsWith(`${pk}:`) ? key.slice(pk.length + 1) : undefined;
  return id && computers.get()[pk]?.spaces.some((each) => each.id === id) ? ["--scratch", "--space", id] : ["--scratch"];
}

export function useTint(project: string | undefined) {
  const spaceKey = useSyncExternalStore(activeSpace.subscribe, activeSpace.get);
  return useSyncExternalStore(computers.subscribe, () => {
    const pk = macNow();
    if (project) return pageTint(findSpaceFor(pk, project, null));
    if (spaceKey !== INBOX_SPACE) {
      const at = spaceKey.indexOf(":");
      if (at > 0) {
        const sp = computers.get()[spaceKey.slice(0, at)]?.spaces.find((s) => s.id === spaceKey.slice(at + 1));
        if (sp) return pageTint(sp);
      }
    }
    return pageTint(findSpaceFor(pk, null, null));
  });
}
