import { type ComponentType, lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import type { OpenNote } from "../notes/route";
import { prInPane } from "../pull-requests/route";
import { ExtensionsInside } from "../settings/plugins-sheet";
import { closesPlace, takeOpens } from "./in-place";
import { spring, SPRINGS } from "./motion";

/** A page whose code loads apart, rendered straight once it's in (fetched while the app is idle), so no tile's first
 *  showing waits on Suspense, which holds back what it reveals for 300 ms. */
function early<P extends object>(load: () => Promise<ComponentType<P>>) {
  let got: ComponentType<P> | undefined;
  const fetch = () => load().then((page) => (got = page));
  const Lazy = lazy(() => fetch().then((page) => ({ default: page })));
  requestIdleCallback(() => void fetch());
  return (props: P) => {
    // Kept once mounted: switching from Lazy to the loaded page would mount it afresh.
    const [Page] = useState(() => got ?? Lazy);
    return <Page {...props} />;
  };
}
export const PrCards = early(() => import("../pull-requests/list").then((m) => m.PrCards));
const NotesPage = early(() => import("../notes/page").then((m) => m.NotesPage));
const ScheduledPage = early(() => import("../scheduled/page").then((m) => m.ScheduledPage));

/** The Pull requests page with `pr` open ("" for none), its review chat drawn only while `shown`. */
export type DrawPulls = (pr: string, shown?: boolean) => ReactNode;
export type PagePane = "pulls" | "scheduled" | "notes" | "extensions";

/**
 * The Library's panes, mounted as it comes in (a swipe's too) and kept, hidden, while it's open, so a tile shows its pane
 * whole, read and scrolled where it was: the one showing at once, the rest once the Library has landed. All go once it
 * has slid shut, as a sheet's page does: a hidden one would hold the sheet's stores and dialogs.
 */
export function KeptPanes<P extends string>({ panes, pane, children }: { panes: readonly P[]; pane: P; children: (each: P) => ReactNode }) {
  const { library, libraryShown } = useSidebar();
  const [held, setHeld] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const landed = spring(SPRINGS.library).duration + 50;
    if (libraryShown) setHeld(true);
    const timer = setTimeout(() => (libraryShown ? setAll(true) : (setHeld(false), setAll(false))), landed);
    return () => clearTimeout(timer);
  }, [libraryShown]);
  // The pane showing takes the keys, so Esc reaches the Library; a page's search is left unringed until clicked or tabbed
  // to, as everywhere else. Projects' search keeps the focus it takes.
  const shown = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = shown.current;
    if (library && el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [library, pane]);
  // Another tile's pane comes in whole, at its width, with a quick fade; only the card's edge moves.
  const paneWas = useRef(pane);
  useLayoutEffect(() => {
    if (paneWas.current !== pane) shown.current?.animate({ opacity: [0, 1] }, spring(SPRINGS.quick));
    paneWas.current = pane;
  }, [pane]);
  if (!libraryShown && !held) return null;
  return panes.filter((each) => each === pane || all).map((each) => (
    <div key={each} ref={each === pane ? shown : undefined} tabIndex={-1} hidden={each !== pane} className="flex min-h-0 flex-1 flex-col outline-none">
      {children(each)}
    </div>
  ));
}

/**
 * Pull requests, Scheduled, Notes and Extensions in the Library's pane: the page their sheet shows, in place. What it
 * picks stays in the pane while it shows (in-place.ts), a pull request with its review chat too; anything that goes
 * elsewhere (a chat's own page) leaves the Library.
 */
export function PagePaneView({ pane, shown, pulls }: { pane: PagePane; shown: boolean; pulls: DrawPulls }) {
  const { open, library, setLibrary } = useSidebar();
  const picked = library && shown;
  // With the sidebar hidden the pane is off screen: it takes no opens, but still leaves with the page.
  const here = picked && open;
  useEffect(() => {
    if (!picked) return;
    const leave = () => setLibrary(false);
    addEventListener("hashchange", leave);
    const unclose = closesPlace(leave);
    return () => (removeEventListener("hashchange", leave), unclose());
  }, [picked, setLibrary]);
  return (
    <div className="app-no-drag library-sheet @container flex min-h-0 flex-1 gap-3 ps-3 py-2.5">
      <Suspense fallback={null}>
        {pane === "pulls" ? <Pulls here={here} draw={pulls} /> : pane === "scheduled" ? <Scheduled here={here} /> : pane === "notes" ? <Notes here={here} /> : <Extensions here={here} />}
      </Suspense>
    </div>
  );
}

/** What the page has open, which its opens set while the Library shows it, from `first`. */
function useTaken<T>(page: Parameters<typeof takeOpens>[0], here: boolean, first: T): [T, (to: T) => void] {
  const [to, setTo] = useState(first);
  const set = (next: T) => setTo(() => next);
  useEffect(() => (here ? takeOpens(page, set) : undefined), [here, page]);
  return [to, set];
}

function Pulls({ here, draw }: { here: boolean; draw: DrawPulls }) {
  const [pr] = useTaken("pulls", here, "");
  // Before the paint: the chat under the Library gives way to a review chat here, and comes back as it goes.
  useLayoutEffect(() => {
    if (!here) return;
    prInPane.set(pr);
    return () => prInPane.set(null);
  }, [here, pr]);
  return draw(pr, here);
}

function Scheduled({ here }: { here: boolean }) {
  return <ScheduledPage picked={useTaken("scheduled", here, "")[0]} here={here} />;
}

function Notes({ here }: { here: boolean }) {
  return <NotesPage open={useTaken<OpenNote | null>("notes", here, null)[0]} active={here} />;
}

function Extensions({ here }: { here: boolean }) {
  const [detail, setDetail] = useTaken<string | null>("extensions", here, null);
  return <ExtensionsInside detail={detail} onDetail={setDetail} />;
}
