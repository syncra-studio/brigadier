// Mockup C, "Starters": the main area offers a few ways in, a blank note or one already laid out (a checklist, a
// meeting, a bug); any card makes the note and opens it. The sidebar keeps a short line and a New note link.
import type { ComponentType, ReactNode } from "react";

import { Button } from "../../src/components/button";
import { Bug, Chats, ListBullets, Plus } from "../../src/icons";
import { StickyNote } from "../../src/icons/tab";
import { type Empty, NewNote, showEmpty } from "./empty";

const STARTERS: { icon: ComponentType<{ className?: string }>; name: string; line: string; head: string; body: string }[] = [
  { icon: StickyNote, name: "Blank note", line: "An empty page", head: "", body: "" },
  { icon: ListBullets, name: "Checklist", line: "Steps to tick off", head: "✅ Checklist", body: "- [ ] First thing\n- [ ] Next thing\n" },
  { icon: Chats, name: "Meeting notes", line: "Who, what, what's next", head: "🗓️ Meeting notes", body: "## Who\n\n## What we said\n\n## Next steps\n- " },
  { icon: Bug, name: "Bug report", line: "What broke and how to see it", head: "🐛 Bug report", body: "## What happens\n\n## Steps\n1. \n\n## Expected\n" },
];

function Card({ icon: Icon, name, line, ...props }: { icon: ComponentType<{ className?: string }>; name: string; line: string; onClick?: () => void; children?: ReactNode }) {
  return (
    <button type="button" className="flex cursor-pointer flex-col items-start gap-2 rounded-settings border border-divider bg-card p-4 text-start hover:bg-fill focus-visible:focus-ring" {...props}>
      <Icon aria-hidden className="size-icon-lg text-quiet-foreground" />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-quiet-foreground">{line}</span>
      </span>
    </button>
  );
}

function Starters({ project, add }: Empty) {
  return (
    <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold text-foreground">Start your first note</h1>
        <p className="text-sm text-quiet-foreground">Pick a blank page or one that's laid out already. You can change everything after.</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {STARTERS.map((each) => (
          <NewNote key={each.name} project={project} add={(into) => add(into, each.head, each.body)} render={<Card icon={each.icon} name={each.name} line={each.line} />}>
            {null}
          </NewNote>
        ))}
      </div>
    </div>
  );
}

showEmpty((empty) => ({
  list: (
    <div className="flex flex-col items-start gap-1 px-2 py-1">
      <p className="text-sm text-quiet-foreground">No notes yet.</p>
      <NewNote {...empty} render={<Button variant="link-blue" size="inline" />}>
        <Plus aria-hidden />
        New note
      </NewNote>
    </div>
  ),
  main: <Starters {...empty} />,
}));
