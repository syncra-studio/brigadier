// Mockup only: the ways in to a space drawn with the real sidebar's parts: the New chat row and its folder-plus (A), the
// ghost project slot (B), the welcome block (C), Home's three cards (D). Nothing is wired. Not the app.
import { type ReactNode, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "../../src/components/button";
import { cx } from "../../src/components/cx";
import { NavRow } from "../../src/components/nav";
import { RowAction } from "../../src/components/row-action";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { Branch, Chat, ChatCompose, FolderOpen, FolderPlus, Plus } from "../../src/icons";
import { StarterCard } from "../../src/notes/starters";
import type { Look } from "../space-manage/data";
import { Mark } from "../space-manage/parts";

/** Today's quiet New chat row (QuietRow's look); `current`: lit as the page open, Home. */
export function NewChatRow({ current = false }: { current?: boolean }) {
  return (
    <NavRow data-active={current || undefined} className={cx("shrink-0", !current && "text-faint-foreground hover:text-foreground")}>
      <Plus />
      New chat
    </NavRow>
  );
}

/** A: New chat with Add project at its end, a quiet folder-plus: always there while the space has no project
 *  (`shown`), else on hover; `hover` holds the row pointed at, its tooltip up. */
export function OneRow({ shown, hover = false }: { shown: boolean; hover?: boolean }) {
  return (
    <div className="group/row relative shrink-0">
      <NavRow className={cx("pe-8 text-faint-foreground hover:text-foreground group-hover/row:text-foreground", hover && "bg-fill text-foreground")}>
        <Plus />
        New chat
      </NavRow>
      <span className={cx("absolute end-1 top-1/2 flex -translate-y-1/2", !shown && !hover && "pointer-events-none opacity-0 group-has-focus-visible/row:pointer-events-auto group-has-focus-visible/row:opacity-100 group-hover/row:pointer-events-auto group-hover/row:opacity-100")}>
        <Tooltip open={hover || undefined}>
          <TooltipTrigger render={<RowAction thread aria-label="Add project" />}>
            <FolderPlus />
          </TooltipTrigger>
          <TooltipContent side="right">Add project</TooltipContent>
        </Tooltip>
      </span>
    </div>
  );
}

/** B: Add project as the slot a project's group will fill: a group header's shape, its badge dashed as the favorites'
 *  Pin tile, its name faint. */
export function GhostGroup() {
  return (
    <NavRow className="group/ghost shrink-0">
      <span aria-hidden className="flex size-4 shrink-0 items-center justify-center rounded-badge border border-dashed border-faint-foreground text-faint-foreground group-hover/ghost:border-foreground group-hover/ghost:text-foreground">
        <Plus className="size-3!" />
      </span>
      <span className="min-w-0 truncate text-xs font-semibold text-faint-foreground group-hover/ghost:text-foreground">Add project</span>
    </NavRow>
  );
}

/** C: a space with nothing in it yet: its own badge, one line, New chat and Add project side by side. */
export function Welcome({ look }: { look: Look }) {
  return (
    <div className="flex flex-col items-center gap-3 px-2 pt-10 pb-6 text-center">
      <Mark look={look} size="size-9 text-sm" glyph="size-1/2" />
      <p className="text-xs text-quiet-foreground">Start a chat or bring in a project.</p>
      <div className="flex gap-1.5">
        <Button size="sm">
          <ChatCompose />
          New chat
        </Button>
        <Button size="sm" variant="outline">
          <FolderPlus />
          Add project
        </Button>
      </div>
    </div>
  );
}

/** D: Home's three ways to set a space up, under the composer as Scheduled's starters are drawn. Put after the real
 *  composer once Home is drawn. */
export function HomeCards() {
  return (
    <AfterComposer>
      <div className="absolute inset-x-0 top-2 mx-auto grid w-full max-w-card-one-row grid-cols-3 gap-3">
        <StarterCard icon={FolderOpen} name="Add a project" line="A folder on this Mac" />
        <StarterCard icon={Branch} name="Clone a repository" line="From GitHub or a link" />
        <StarterCard icon={Chat} name="Just chat" line="No project needed" />
      </div>
    </AfterComposer>
  );
}

/** What's given, hung right under Home's composer, once Home has drawn it. */
function AfterComposer({ children }: { children: ReactNode }) {
  const [spot, setSpot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const composer = document.querySelector(".home-composer");
      if (!composer) return void (frame = requestAnimationFrame(look));
      const div = document.createElement("div");
      // No height of its own, its gap taken back: the composer stays where Home puts it.
      div.className = "relative -mt-6 w-full";
      composer.after(div);
      setSpot(div);
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  return spot && createPortal(children, spot);
}

/** Opens Home's Where picker once it's drawn, to show its projects. */
export function OpenWhere() {
  useEffect(() => {
    let frame = 0;
    const look = () => {
      const pill = document.querySelector<HTMLElement>('[aria-label^="Where:"]');
      if (!pill || pill.closest(".invisible")) return void (frame = requestAnimationFrame(look));
      pill.click();
    };
    look();
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}
