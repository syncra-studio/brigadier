import { lazy, type RefObject, Suspense, useEffect, useRef, useState } from "react";

import { useSidebar } from "../components/sidebar";
import type { OpenNote } from "../notes/route";
import { ExtensionsInside } from "../settings/plugins-sheet";
import { closesPlace, takeOpens } from "./in-place";

const PrCards = lazy(() => import("../pull-requests/list").then((m) => ({ default: m.PrCards })));
const NotesPage = lazy(() => import("../notes/page").then((m) => ({ default: m.NotesPage })));
const ScheduledPage = lazy(() => import("../scheduled/page").then((m) => ({ default: m.ScheduledPage })));

export type PagePane = "pulls" | "scheduled" | "notes" | "extensions";

/**
 * Pull requests, Scheduled, Notes and Extensions in the Library's pane: the page their sheet shows, in place. What it
 * picks stays in the pane (in-place.ts); anything that goes elsewhere (a chat, a pull request's review) leaves the Library.
 */
export function PagePaneView({ pane }: { pane: PagePane }) {
  const { library, setLibrary } = useSidebar();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!library) return;
    const leave = () => setLibrary(false);
    addEventListener("hashchange", leave);
    const unclose = closesPlace(leave);
    return () => (removeEventListener("hashchange", leave), unclose());
  }, [library, setLibrary]);
  // Mounted only while the Library shows, as a sheet is: a hidden page would hold the sheet's own stores and dialogs.
  return (
    <div ref={ref} tabIndex={-1} className="app-no-drag library-sheet @container flex min-h-0 flex-1 gap-3 px-3 py-2.5 outline-none">
      {library && (
        <Suspense key={pane} fallback={null}>
          {pane === "pulls" ? <PrCards current="" /> : pane === "scheduled" ? <Scheduled /> : pane === "notes" ? <Notes /> : <Extensions />}
          <FocusFirst within={ref} />
        </Suspense>
      )}
    </div>
  );
}

/** What the page has open, which its opens set while the Library shows it, from `first`. */
function useTaken<T>(page: Parameters<typeof takeOpens>[0], first: T): [T, (to: T) => void] {
  const { library } = useSidebar();
  const [to, setTo] = useState(first);
  const set = (next: T) => setTo(() => next);
  useEffect(() => (library ? takeOpens(page, set) : undefined), [library, page]);
  return [to, set];
}

function Scheduled() {
  return <ScheduledPage picked={useTaken("scheduled", "")[0]} />;
}

function Notes() {
  return <NotesPage open={useTaken<OpenNote | null>("notes", null)[0]} />;
}

function Extensions() {
  const [detail, setDetail] = useTaken<string | null>("extensions", null);
  return <ExtensionsInside detail={detail} onDetail={setDetail} />;
}

/** The page's first field takes the keys as it shows, as Projects' search does; with none, the pane, so Esc reaches it. */
function FocusFirst({ within }: { within: RefObject<HTMLDivElement | null> }) {
  const { library } = useSidebar();
  useEffect(() => {
    if (library) (within.current?.querySelector<HTMLElement>("input:not([type=hidden], [aria-hidden=true], [tabindex='-1'])") ?? within.current)?.focus({ preventScroll: true });
  }, [library]);
  return null;
}
