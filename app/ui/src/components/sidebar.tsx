import { type ComponentProps, createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { matches } from "../shortcuts";
import { spring, type Spring, SPRINGS } from "../sidebar/motion";
import { cx } from "./cx";
import { px, ResizeHandle } from "./resize-handle";
import { TooltipProvider } from "./tooltip";

/*
 * The sidebar panel at the window's start: shown, or hidden to the Library [D226, demo A]. One spring (--sidebar-page,
 * 0 the sidebar, 1 the Library) slides the Library in from the left over the sidebar, which stays and fades, and moves
 * the content card beside it; a swipe scrubs it. ⌘B (Ctrl elsewhere) toggles it; its
 * edge drags to resize it, holding at the default near it, a double-click puts it back, and dragged under its fold
 * width it hides [D21, Arc numbers]. In a narrow window it hides by itself, and comes back once there is room [D68].
 *
 * It holds nothing: open and the width come in, and changes go out (the app remembers them).
 */

type SidebarContextProps = {
  open: boolean;
  /** `how`: its spring, the fold's by default; `quiet`: the caller tapped the trackpad itself. */
  setOpen: (open: boolean, motion?: { how?: Spring; quiet?: boolean }) => void;
  /** A swipe between the sidebar and the Library holds the page there, 0 to 1, till `setOpen` lets it go. */
  scrub: (page: number) => void;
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
export const useNarrowWindow = () => useSyncExternalStore(subscribeResize, isNarrow);

export function SidebarProvider({
  open: wideOpen,
  onOpenChange,
  width = null,
  onWidthChange = () => {},
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "onChange"> & {
  /** Shown while the window has room: the app's remembered choice. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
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
  const open = narrow ? narrowOpen : wideOpen;
  // The page's spring or a swipe's hold on it, drawn on the wrapper; while one runs its width doesn't ease (data-paging).
  const ground = useRef<HTMLDivElement>(null);
  const page = useRef<Animation | null>(null);
  const hold = (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const el = ground.current!;
    page.current?.cancel();
    el.setAttribute("data-paging", "");
    const moving = el.animate(keyframes, { ...options, fill: "forwards" });
    page.current = moving;
    moving.finished.then(() => {
      moving.cancel();
      page.current = null;
      el.removeAttribute("data-paging");
    }, () => {});
    return moving;
  };
  const now = () => Number(getComputedStyle(ground.current!).getPropertyValue("--sidebar-page"));
  const scrub = useCallback((at: number) => {
    const held = page.current?.playState === "paused" ? page.current : hold([{}, {}], { duration: 1 });
    held.pause();
    (held.effect as KeyframeEffect).setKeyframes([{ "--sidebar-page": at }, { "--sidebar-page": at }]);
  }, []);
  const setOpen = useCallback(
    (next: boolean, { how = SPRINGS.fold, quiet = false }: { how?: Spring; quiet?: boolean } = {}) => {
      if (ground.current) hold([{ "--sidebar-page": now() }, { "--sidebar-page": next ? 0 : 1 }], spring(how));
      if (next === open) return;
      if (!quiet) window.brigadier?.haptic("generic");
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
    () => ({ open, setOpen, scrub, toggleSidebar, onWidthChange }),
    [open, setOpen, scrub, toggleSidebar, onWidthChange],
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
          {children}
        </div>
      </TooltipProvider>
    </SidebarContext.Provider>
  );
}

/** The sidebar's contents, or hidden the Library (`rail`), in one column at the window's start under the titlebar row [D69 D226]. */
export function SidebarPanel({ rail, className, children, ...props }: ComponentProps<"div"> & { rail?: ReactNode }) {
  const { open, setOpen, onWidthChange } = useSidebar();
  const [resizing, setResizing] = useState(false);
  return (
    <div data-slot="sidebar-panel" data-state={open ? "expanded" : "collapsed"} className="relative flex h-full shrink-0">
      {/* Its room: the sidebar's width, or a narrower Library's, by the page. Still while dragged. */}
      <div data-resizing={(resizing && open) || undefined} className="sidebar-motion sidebar-room relative h-full">
        <div inert={!open} className="sidebar-page absolute inset-y-0 start-0 flex">
          <div data-sidebar="sidebar" className={cx("sidebar-panel-width relative flex h-full flex-col pt-tab-bar text-foreground", className)} {...props}>
            {children}
          </div>
        </div>
        <div inert={open} className="library-page absolute inset-y-0 start-0 flex">
          {rail}
        </div>
      </div>
      {(open || resizing) && (
        <ResizeHandle
          end
          label="Resize sidebar"
          min="--spacing-left-sidebar-min"
          max="--spacing-left-sidebar-max"
          hideBelow="--spacing-left-sidebar-fold"
          rest="--spacing-left-sidebar"
          onReset={() => onWidthChange(null)}
          holder={(handle) => handle.closest('[data-slot="sidebar-wrapper"]')}
          resizing={resizing}
          setResizing={setResizing}
          onWidth={onWidthChange}
          onClose={() => setOpen(false, { quiet: true })}
          onOpen={() => setOpen(true, { quiet: true })}
        />
      )}
    </div>
  );
}
