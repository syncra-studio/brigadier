import { type ComponentProps, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { matches } from "../shortcuts";
import { spring, type Spring, SPRINGS } from "../sidebar/motion";
import { cx } from "./cx";
import { px, ResizeHandle } from "./resize-handle";
import { TooltipProvider } from "./tooltip";

/*
 * The sidebar panel at the window's start, shown or hidden (--sidebar-fold), the content card growing into its room.
 * ⌘B (Ctrl elsewhere) toggles the sidebar; its edge drags to resize it, holding at the default near it, a double-click
 * puts it back, and dragged under its fold width it hides [D21, Arc numbers]. In a narrow window it hides by itself, and comes back once there is room [D68].
 *
 * It holds nothing: open and the width come in, and changes go out (the app remembers them).
 */

/** `how`: its spring. */
type Motion = { how?: Spring };

type SidebarContextProps = {
  open: boolean;
  /** The sidebar shown or hidden, on the fold's spring by default. */
  setOpen: (open: boolean, motion?: Motion) => void;
  toggleSidebar: () => void;
  /** null: back to the default. */
  onWidthChange: (width: number | null) => void;
};

const SidebarContext = createContext<SidebarContextProps | null>(null);

export function useSidebar() {
  const context = useContext(SidebarContext);
  if (!context) throw new Error("useSidebar must be used within a SidebarProvider.");
  return context;
}

function subscribeResize(onChange: () => void) {
  addEventListener("resize", onChange);
  return () => removeEventListener("resize", onChange);
}
const isNarrow = () => innerWidth < px("--spacing-narrow-window");
/** Narrower than --spacing-narrow-window, where the sidebar hides to make room. */
const useNarrowWindow = () => useSyncExternalStore(subscribeResize, isNarrow);

export function SidebarProvider({
  open: wideOpen,
  onOpenChange,
  held = false,
  width = null,
  onWidthChange = () => {},
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "onChange"> & {
  /** Shown while the window has room: the app's remembered choice. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Shown whatever was chosen, until it's toggled: a page's list is in it. */
  held?: boolean;
  /** Where it was dragged to, or null for the default. */
  width?: number | null;
  onWidthChange?: (width: number | null) => void;
}) {
  // In a narrow window it hides, and the toggle shows it only until the window changes again.
  const narrow = useNarrowWindow();
  const [narrowOpen, setNarrowOpen] = useState(false);
  const [seenNarrow, setSeenNarrow] = useState(narrow);
  if (seenNarrow !== narrow) {
    setSeenNarrow(narrow);
    setNarrowOpen(false);
  }
  const [holding, setHolding] = useState(held);
  const [seenHeld, setSeenHeld] = useState(held);
  if (seenHeld !== held) {
    setSeenHeld(held);
    setHolding(held);
  }
  const open = holding || (narrow ? narrowOpen : wideOpen);
  // The fold's spring, drawn on the wrapper; while it runs, widths don't ease (data-paging).
  const ground = useRef<HTMLDivElement>(null);
  const folding = useRef<Animation | null>(null);
  const glide = (to: number, how: Spring) => {
    const el = ground.current;
    if (!el) return;
    // Even with nothing left to move, hold the value: the state it rests on may not have landed yet.
    const from = Number(getComputedStyle(el).getPropertyValue("--sidebar-fold"));
    const motion = spring(how);
    folding.current?.cancel();
    el.setAttribute("data-paging", "");
    const run = el.animate([{ "--sidebar-fold": from }, { "--sidebar-fold": to }], { ...motion, fill: "forwards" });
    folding.current = run;
    run.finished.then(() => {
      if (folding.current !== run) return;
      run.cancel();
      folding.current = null;
      el.removeAttribute("data-paging");
    }, () => {});
  };
  // A page coming or going shows or hides it at once: no fold, no easing.
  useLayoutEffect(() => {
    const el = ground.current!;
    folding.current?.cancel();
    folding.current = null;
    el.setAttribute("data-paging", "");
    void el.offsetWidth;
    el.removeAttribute("data-paging");
  }, [held]);
  const setOpen = useCallback(
    // No tap here: a click gets none, a drag taps itself as it folds, fingers still down.
    (next: boolean, { how = SPRINGS.fold }: Motion = {}) => {
      glide(next ? 0 : 1, how);
      if (next === open) return;
      setHolding(false);
      if (narrow) setNarrowOpen(next);
      else onOpenChange(next);
    },
    [narrow, open, onOpenChange],
  );
  // Every path (the titlebar toggle, ⌘B, View › Toggle Sidebar) shows or hides it [D67].
  const toggleSidebar = useCallback(() => setOpen(!open), [open, setOpen]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!matches(event, "sidebar")) return;
      event.preventDefault();
      if (!event.repeat) toggleSidebar();
    };
    addEventListener("keydown", onKeyDown);
    return () => removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  const context = useMemo<SidebarContextProps>(
    () => ({ open, setOpen, toggleSidebar, onWidthChange }),
    [open, setOpen, toggleSidebar, onWidthChange],
  );

  return (
    <SidebarContext.Provider value={context}>
      <TooltipProvider delay={0}>
        <div
          ref={ground}
          data-slot="sidebar-wrapper"
          data-state={open ? "expanded" : "collapsed"}
          data-width={width ?? undefined}
          className={cx("group/sidebar-wrapper sidebar-width-source flex h-full w-full overflow-clip", className)}
          {...props}
        >
          <div aria-hidden className="ground-next" />
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  );
}

/** The sidebar's contents, in one column at the window's start under the titlebar row [D69]. */
export function SidebarPanel({ className, children, ...props }: ComponentProps<"div">) {
  const { open, setOpen, onWidthChange } = useSidebar();
  const [resizing, setResizing] = useState(false);
  return (
    <div data-slot="sidebar-panel" data-state={open ? "expanded" : "collapsed"} className="relative flex h-full shrink-0">
      {/* Its room: the sidebar's width; none hidden. Still while dragged. */}
      <div data-resizing={(resizing && open) || undefined} className="sidebar-motion sidebar-room relative h-full">
        <div inert={!open} className="sidebar-page absolute inset-y-0 start-0 flex">
          <div data-sidebar="sidebar" className={cx("sidebar-panel-width relative flex h-full flex-col pt-tab-bar text-foreground", className)} {...props}>
            {children}
          </div>
        </div>
      </div>
      {(open || resizing) && (
        <ResizeHandle
          label="Resize sidebar"
          min="--spacing-left-sidebar"
          max="--spacing-left-sidebar-max"
          hideBelow="--spacing-left-sidebar-fold"
          rest="--spacing-left-sidebar"
          onReset={() => onWidthChange(null)}
          holder={(handle) => handle.closest('[data-slot="sidebar-wrapper"]')}
          resizing={resizing}
          setResizing={setResizing}
          onWidth={onWidthChange}
          onClose={() => setOpen(false)}
          onOpen={() => setOpen(true)}
        />
      )}
    </div>
  );
}
