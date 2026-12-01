// Mockup A, "Clear invite": the main area asks for the first note outright, a heading, what a note is for and a New
// note button with its shortcut; the sidebar's empty list is a dashed New note row instead of faint words.
import { Button } from "../../src/components/button";
import { Kbd } from "../../src/components/kbd";
import { NavRow } from "../../src/components/nav";
import { Plus } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";
import { NewNote, showEmpty } from "./empty";

showEmpty((empty) => ({
  list: (
    <NewNote {...empty} render={<NavRow className="border border-dashed border-divider text-quiet-foreground hover:text-foreground" />}>
      <Plus aria-hidden />
      Write your first note
    </NewNote>
  ),
  main: (
    <div className="m-auto flex max-w-sm flex-col items-center gap-4 px-6 text-center">
      <div className="flex size-14 items-center justify-center rounded-settings bg-fill text-quiet-foreground">
        <StickyNote aria-hidden className="size-7" />
      </div>
      <div className="flex flex-col gap-1.5">
        <h1 className="text-lg font-semibold text-foreground">Write your first note</h1>
        <p className="text-sm text-quiet-foreground">Plans, links, a checklist for the release. Notes live with your project, and your agents can read them.</p>
      </div>
      <NewNote {...empty} render={<Button />}>
        <Plus aria-hidden />
        New note
        <Kbd>⇧⌘N</Kbd>
      </NewNote>
    </div>
  ),
}));
