// Mockup only: the Extensions pages' content (ext.tsx) reached three ways, each on the space's tint, not a neutral card.
// X1 the sidebar drills in and is the list; X2 one page of tiles that drills in; X3 a glass sheet over the session.
import { Fragment } from "react";

import { cx } from "../../src/components/cx";
import { Dialog, DialogContent, DialogTitle } from "../../src/components/dialog";
import { NavList, NavRow, NavSection } from "../../src/components/nav";
import { ChevronLeft, ChevronRight } from "../../src/icons";
import { SearchField } from "../../src/settings/archived-toolbar";
import { SettingsPage, SettingsSection } from "../../src/settings/parts";
import { Detail, type ExtView, SECTIONS } from "./ext";

const no = () => {};
// The real marks (ModMark, Tile) at a sidebar row's icon size.
const SMALL = "flex [&>*]:size-5! [&>*]:rounded-sm! [&_svg]:size-3.5!";

/** Search, then Built in / Yours / Add more as plain one-line rows, a quiet word or a warning dot at their end. */
function Rows({ picked }: { picked: string }) {
  return (
    <>
      <div className="flex shrink-0">
        <SearchField label="Search extensions" value="" onChange={no} />
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {SECTIONS.map((section) => (
          <NavSection key={section.title} title={section.title}>
            <NavList>
              {section.rows.map((row) => (
                <li key={row.id}>
                  <NavRow aria-current={row.id === picked ? "page" : undefined}>
                    <span className={SMALL}>{row.mark}</span>
                    <span className="min-w-0 flex-1 truncate">{row.name}</span>
                    {row.warn ? <span aria-label={row.line} className="me-1 size-1.5 shrink-0 rounded-full bg-warning" /> : <span className="shrink-0 text-xs text-faint-foreground">{row.word}</span>}
                  </NavRow>
                </li>
              ))}
            </NavList>
          </NavSection>
        ))}
      </div>
    </>
  );
}

/** X1: the sidebar's own column, drilled in from the Library: back, title, then the list. */
export function ExtNav({ picked }: { picked: string }) {
  return (
    <div className="sidebar-column flex min-h-0 flex-1 flex-col gap-2">
      <NavRow className="text-muted-foreground">
        <ChevronLeft />
        Library
      </NavRow>
      <h1 className="px-2 pb-1 text-nav-title font-semibold">Extensions</h1>
      <Rows picked={picked} />
    </div>
  );
}

/** Where the card is, over its page: each step back a link. */
function Crumb({ parts }: { parts: string[] }) {
  return (
    <nav aria-label="Where you are" className="mx-auto flex w-full max-w-settings items-center gap-1 px-5 pt-4 text-xs text-faint-foreground">
      {parts.map((part, at) => (
        <Fragment key={part}>
          {at > 0 && <ChevronRight aria-hidden className="size-3" />}
          <span className={cx(at === parts.length - 1 ? "text-muted-foreground" : "cursor-pointer hover:text-foreground")}>{part}</span>
        </Fragment>
      ))}
    </nav>
  );
}

/** The one main card's page: the picked item, its way back over it. */
export function ExtCard({ view, crumb }: { view: ExtView; crumb?: string[] }) {
  return (
    <div className="@container flex min-h-0 flex-1 flex-col [&_[data-slot=settings-page]>.app-drag]:hidden">
      {crumb ? <Crumb parts={crumb} /> : <div className="h-4 shrink-0" />}
      <Detail view={view} />
    </div>
  );
}

/** X2's front page: one search, then each section as a grid of tiles on the tint. */
export function ExtFront() {
  return (
    <SettingsPage
      title="Extensions"
      description="What your agents can use beyond the code."
      actions={
        <div className="flex w-56">
          <SearchField label="Search extensions" value="" onChange={no} />
        </div>
      }
    >
      {SECTIONS.map((section) => (
        <SettingsSection key={section.title} title={section.title}>
          <ul className="grid grid-cols-4 gap-2.5">
            {section.rows.map((row) => (
              <li key={row.id}>
                <button type="button" className="flex h-full w-full cursor-pointer flex-col items-start gap-3 rounded-settings bg-fill-subtle p-3.5 text-start hover:bg-fill focus-visible:focus-ring">
                  {row.mark}
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate text-sm font-medium">{row.name}</span>
                    <span className={cx("truncate text-xs", row.warn ? "text-warning" : "text-faint-foreground")}>{row.line}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </SettingsSection>
      ))}
    </SettingsPage>
  );
}

/** X3: the command menu's glass, large, over the session: the list as its rail, the picked item beside it. */
export function ExtSheet({ view }: { view: ExtView }) {
  return (
    <Dialog open>
      <DialogContent frame="project-dialog h-180 max-w-264 gap-0 p-0" top="top-1/2 -translate-y-1/2">
        <DialogTitle className="sr-only">Extensions</DialogTitle>
        <div className="flex min-h-0 flex-1">
          <nav aria-label="Extensions" className="flex w-62 shrink-0 flex-col gap-2 border-e border-divider px-2.5 pt-4 pb-2.5">
            <h2 className="px-2 pb-1 text-nav-title font-semibold">Extensions</h2>
            <Rows picked={view === "linear" ? "mcp" : view} />
          </nav>
          <div className="@container flex min-h-0 min-w-0 flex-1 flex-col [&_[data-slot=settings-page]>.app-drag]:hidden">
            <div className="h-3 shrink-0" />
            <Detail view={view} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
