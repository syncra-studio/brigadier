import { lazy, Suspense, useEffect, useState } from "react";

import { TERMINAL_WORDS } from "../../../shared/terminal";
import { cx } from "../components/cx";
import { TooltipIconButton } from "../components/icon-button";
import { ResizeHandle } from "../components/resize-handle";
import { Plus, X } from "../icons";
import { setPanelHeight, usePanelMemory } from "../panel/memory";
import { keysOf } from "../shortcuts";
import { openTab, useTabs } from "../shell/tab-store";
import { closeTerminal, dockOf, panelKeys, setDock, showTerminal, useDock } from "./dock";

const LazyTerminalTab = lazy(() => import("./terminal").then((m) => ({ default: m.TerminalTab })));

/**
 * The terminal panel, under the main area as VS Code's, Cursor's and Zed's, so the chat stays in view above it: the chat's
 * terminals, which Rust keeps as `terminal` tabs. Each stays mounted, its shell running and its screen as it was, while
 * the panel is hidden or another tab is in front, as a tab behind does. ⌘J shows or hides it (tab-keys.ts). Its top edge
 * drags to resize it, one height for the whole app; dragged below half its least, it hides.
 */
export function TerminalPanel({ owner, archived }: { owner: string; archived: boolean }) {
  const terms = useTabs(owner).tabs.filter((tab) => tab.kind === "terminal");
  const dock = useDock(owner);
  const { height } = usePanelMemory(owner);
  const [resizing, setResizing] = useState(false);
  // Left for another chat, it gives up the keyboard: coming back shows it without taking the composer's.
  useEffect(
    () => () => {
      const now = dockOf(owner);
      if (now.keys) setDock(owner, { ...now, keys: false });
    },
    [owner],
  );
  if (terms.length === 0) return null;
  const front = (terms.find((tab) => tab.id === dock.front) ?? terms.at(-1)!).id;
  return (
    <section
      aria-label={TERMINAL_WORDS.name}
      data-terminal-panel
      data-height={height ?? undefined}
      inert={!dock.open}
      onFocus={(event) => event.currentTarget.contains(event.relatedTarget) || panelKeys(owner, true, event.relatedTarget)}
      onBlur={(event) => event.currentTarget.contains(event.relatedTarget) || panelKeys(owner, false)}
      className={cx("bottom-panel-height flex shrink-0 flex-col", dock.open ? "relative" : "undrawn absolute inset-x-0 bottom-0")}
    >
      <div className="flex h-full min-h-0 flex-col overflow-clip rounded-content-card space-tint">
        <div className="flex h-panel-header shrink-0 items-center gap-1 border-b border-divider px-2">
          <div role="tablist" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {terms.map((tab, at) => (
              <div key={tab.id} className={cx("flex h-control-sm min-w-0 shrink-0 items-center gap-0.5 rounded-capsule ps-2.5 pe-1 text-sm", tab.id === front ? "bg-fill text-foreground" : "text-muted-foreground hover:bg-fill")}>
                <button type="button" role="tab" aria-selected={tab.id === front} onClick={() => showTerminal(owner, tab.id)} className="cursor-pointer truncate rounded-control focus-visible:focus-ring">
                  {terms.length > 1 ? `${TERMINAL_WORDS.name} ${at + 1}` : TERMINAL_WORDS.name}
                </button>
                <TooltipIconButton tooltip={TERMINAL_WORDS.close} shortcut={keysOf("close")[0]} size="icon-xs" variant="ghost" onClick={() => closeTerminal(owner, tab.id)}>
                  <X />
                </TooltipIconButton>
              </div>
            ))}
          </div>
          {!archived && (
            <TooltipIconButton tooltip={TERMINAL_WORDS.new} shortcut={keysOf("new-terminal")[0]} size="icon-sm" variant="ghost" onClick={() => openTab(owner, "terminal")}>
              <Plus />
            </TooltipIconButton>
          )}
        </div>
        <div className="relative min-h-0 flex-1">
          {terms.map((tab) => (
            <div key={tab.id} role="tabpanel" inert={tab.id !== front} className={cx("absolute inset-0 flex flex-col", tab.id !== front && "undrawn")}>
              <Suspense fallback={null}>
                <LazyTerminalTab owner={owner} tab={tab.id} active={dock.open && tab.id === front && Boolean(dock.keys)} />
              </Suspense>
            </div>
          ))}
        </div>
      </div>
      {dock.open && (
        <ResizeHandle vertical label="Resize the terminal" min="--spacing-shell-output" resizing={resizing} setResizing={setResizing} onWidth={setPanelHeight} onClose={() => setDock(owner, { open: false, front })} />
      )}
    </section>
  );
}
