// Mockup only: three directions for the Inbox with nothing in it, drawn into the real empty Inbox list in place of its
// lone New session row. Throwaway until the owner picks one.
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { EmptyState } from "../../src/components/empty-state";
import { Kbd } from "../../src/components/kbd";
import { NavRow } from "../../src/components/nav";
import { newChat } from "../../src/home/start";
import { Plus, Tray } from "../../src/icons";
import { SectionLabel } from "../../src/sidebar/space";
import { keysOf } from "../../src/shortcuts";

/** The one way to start, the row a full list ends with. */
const Start = () => (
  <NavRow className="group/new text-faint-foreground hover:text-foreground" onClick={newChat}>
    <Plus />
    <span className="flex-1">New session</span>
    <Kbd className="opacity-0 group-hover/new:opacity-100">{keysOf("new-session")[0]}</Kbd>
  </NavRow>
);

const LOOKS: Record<string, () => ReactNode> = {
  // A: a project's empty space, said for the Inbox: the row, then one quiet line on what lands here.
  a: () => (
    <div className="flex flex-col gap-1.5">
      <Start />
      <p role="status" className="px-2 text-2xs text-faint-foreground">
        Nothing waiting. What needs you lands here.
      </p>
    </div>
  ),
  // B: inbox zero, in the middle of the list: the tray, one line, and the row under it.
  b: () => (
    <div className="flex flex-1 flex-col items-center justify-center pb-16">
      <EmptyState variant="centered" icon={Tray} title="All caught up" detail="Nothing needs you right now." />
      <Start />
    </div>
  ),
  // C: the Inbox's own first section, empty: says what it is for before anything is in it.
  c: () => (
    <div className="flex flex-col">
      <SectionLabel>Needs you</SectionLabel>
      <EmptyState icon={Tray} title="Nothing needs you" className="text-faint-foreground" />
      <Start />
    </div>
  ),
};

export function showLook(look: string) {
  const draw = LOOKS[look];
  if (!draw) return;
  const place = () => {
    const list = document.querySelector<HTMLElement>('[data-space-id="all"] [data-space-list]');
    const today = list?.querySelector<HTMLElement>(":scope > button");
    if (!list || !today) return requestAnimationFrame(place);
    today.hidden = true;
    const host = list.insertBefore(document.createElement("div"), list.firstChild);
    host.className = "flex flex-1 flex-col";
    createRoot(host).render(draw());
  };
  place();
}
