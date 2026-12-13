import { type ComponentProps, createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { matches } from "../shortcuts";
import { spring, type Spring, SPRINGS } from "../sidebar/motion";
import { cx } from "./cx";
import { px, ResizeHandle } from "./resize-handle";
import { TooltipProvider } from "./tooltip";

/*
 * The sidebar panel at the window's start, shown or hidden (--sidebar-fold), the content card growing into its room.
 * Over its place the Library can come in from the left (--sidebar-page, 0 the sidebar, 1 the Library), the sidebar
 * staying and fading, the content card moving beside it; a swipe scrubs that. Springs move both [D226, demo A].
 * ⌘B (Ctrl elsewhere) toggles the sidebar; its
 * edge drags to resize it, holding at the default near it, a double-click puts it back, and dragged under its fold
 * width it hides [D21, Arc numbers]. In a narrow window it hides by itself, and comes back once there is room [D68].
 *
 * It holds nothing: open and the width come in, and changes go out (the app remembers them).
 */

/** `how`: its spring. */
type Motion = { how?: Spring };

type SidebarContextProps = {
  open: boolean;
  /** The sidebar shown or hidden, on the fold's spring by default. */
  setOpen: (open: boolean, motion?: Motion) => void;
  /** The Library over the sidebar's place, on its own spring by default. */
  library: boolean;
  /** The Library in view at all: open, or a swipe holding it part way in. */
  libraryShown: boolean;
  setLibrary: (library: boolean, motion?: Motion) => void;
  /** A swipe between the sidebar and the Library holds the page there, 0 to 1, till `setLibrary` lets it go. */
  scrub: (page: number) => void;
  /** Where --sidebar-page is right now (0 the sidebar, 1 the Library), including mid-spring. */
  pageAt: () => number;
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
  width = null,
  onWidthChange = () => {},
  "data-library": libraryWidth,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "onChange"> & {
  /** Which width the Library's page takes (theme.css); a change springs the card's edge there. */
  "data-library"?: string;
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
  const [library, showLibrary] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  // The fold's and the page's springs, or a swipe's hold on the page, drawn on the wrapper; while any runs, widths
  // don't ease (data-paging).
  const ground = useRef<HTMLDivElement>(null);
  const moving = useRef(new Map<string, Animation>());
  const hold = (name: string, keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
    const el = ground.current!;
    const all = moving.current;
    all.get(name)?.cancel();
    el.setAttribute("data-paging", "");
    const run = el.animate(keyframes, { ...options, fill: "forwards" });
    all.set(name, run);
    run.finished.then(() => {
      if (all.get(name) !== run) return;
      run.cancel();
      all.delete(name);
      if (all.size === 0) el.removeAttribute("data-paging");
    }, () => {});
    return run;
  };
  const glide = (name: string, to: number, how: Spring) => {
    const el = ground.current;
    if (!el) return;
    // Even with nothing left to move, hold the value: the state it rests on may not have landed yet.
    const from = Number(getComputedStyle(el).getPropertyValue(name));
    const motion = spring(how);
    // What eases beside it meanwhile (the side, right-panel.tsx) takes its curve and time.
    const along = { "--glide-easing": motion.easing, "--glide-duration": `${motion.duration}ms` };
    hold(name, [{ [name]: from, ...along }, { [name]: to, ...along }], motion);
  };
  // A page of another width: the card's edge springs to it from where it is, read before the new width lands.
  const widthWas = useRef(libraryWidth);
  const widthFrom = useRef<string | null>(null);
  if (widthWas.current !== libraryWidth) {
    widthWas.current = libraryWidth;
    widthFrom.current = ground.current && getComputedStyle(ground.current).getPropertyValue("--spacing-rail");
  }
  useLayoutEffect(() => {
    const from = widthFrom.current;
    widthFrom.current = null;
    if (from && library) hold("--spacing-rail", [{ "--spacing-rail": from }, {}], spring(SPRINGS.library));
  }, [libraryWidth]);
  const pageAt = useCallback(() => {
    const el = ground.current;
    return el ? Number(getComputedStyle(el).getPropertyValue("--sidebar-page")) || 0 : 0;
  }, []);
  const scrub = useCallback((at: number) => {
    const page = moving.current.get("--sidebar-page");
    const held = page?.playState === "paused" ? page : hold("--sidebar-page", [{}, {}], { duration: 1 });
    held.pause();
    setScrubbing(true);
    (held.effect as KeyframeEffect).setKeyframes([{ "--sidebar-page": at }, { "--sidebar-page": at }]);
  }, []);
  const setOpen = useCallback(
    // No tap here: a click gets none, a drag taps itself as it folds, fingers still down.
    (next: boolean, { how = SPRINGS.fold }: Motion = {}) => {
      glide("--sidebar-fold", next ? 0 : 1, how);
      if (next === open) return;
      if (narrow) setNarrowOpen(next);
      else onOpenChange(next);
    },
    [narrow, open, onOpenChange],
  );
  const setLibrary = useCallback(
    // No tap here: a click gets none, a swipe taps itself as it crosses halfway, fingers still down.
    (next: boolean, { how = SPRINGS.library }: Motion = {}) => {
      glide("--sidebar-page", next ? 1 : 0, how);
      setScrubbing(false);
      if (next === library) return;
      showLibrary(next);
    },
    [library],
  );
  // Every path (the titlebar toggle, ⌘B, View › Toggle Sidebar) shows or hides it [D67].
  const toggleSidebar = useCallback(() => {
    if (!open && library) {
      moving.current.get("--sidebar-page")?.cancel();
      moving.current.delete("--sidebar-page");
      showLibrary(false);
      setScrubbing(false);
    }
    setOpen(!open);
  }, [open, library, setOpen]);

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
    () => ({ open, setOpen, library, libraryShown: library || scrubbing, setLibrary, scrub, pageAt, toggleSidebar, onWidthChange }),
    [open, setOpen, library, scrubbing, setLibrary, scrub, pageAt, toggleSidebar, onWidthChange],
  );

  return (
    <SidebarContext.Provider value={context}>
      <TooltipProvider delay={0}>
        <div
          ref={ground}
          data-slot="sidebar-wrapper"
          data-state={open ? "expanded" : "collapsed"}
          data-library-open={library || undefined}
          data-library={libraryWidth}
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

/** The sidebar's contents, or over them the Library (`rail`), in one column at the window's start under the titlebar row [D69 D226]. */
export function SidebarPanel({ rail, className, children, ...props }: ComponentProps<"div"> & { rail?: ReactNode }) {
  const { open, setOpen, library, onWidthChange } = useSidebar();
  const [resizing, setResizing] = useState(false);
  return (
    <div data-slot="sidebar-panel" data-state={open ? "expanded" : "collapsed"} className="relative flex h-full shrink-0">
      {/* Its room: the sidebar's width, or a narrower Library's; none hidden. Still while dragged. */}
      <div data-resizing={(resizing && open) || undefined} className="sidebar-motion sidebar-room relative h-full">
        <div inert={!open || library} className="sidebar-page absolute inset-y-0 start-0 flex">
          <div data-sidebar="sidebar" className={cx("sidebar-panel-width relative flex h-full flex-col pt-tab-bar text-foreground", className)} {...props}>
            {children}
          </div>
        </div>
        <div inert={!open || !library} className="library-page absolute inset-y-0 start-0 flex">
          {rail}
        </div>
      </div>
      {((open && !library) || resizing) && (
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
          onClose={() => setOpen(false)}
          onOpen={() => setOpen(true)}
        />
      )}
    </div>
  );
}
