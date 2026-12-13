import type { ComponentType, ReactNode } from "react";

import { showToast } from "../components/toast";
import { Bug, Chats, ListBullets } from "../icons";
import { StickyNote } from "../icons/tab";
import { runNote } from "../note/run";
import type { Shown } from "../projects/projects";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { HOME } from "../shell/tab-store";
import { NewNote } from "./nav";
import { openNote } from "./route";

/* The Notes page's main area while there are no notes yet (mockup C): a blank note or one laid out already. Its card is Scheduled's starters' too. */

const STARTERS: { icon: ComponentType<{ className?: string }>; name: string; line: string; head: string; body: string }[] = [
  { icon: StickyNote, name: "Blank note", line: "An empty page", head: "", body: "" },
  { icon: ListBullets, name: "Checklist", line: "Steps to tick off", head: "✅ Checklist", body: "- [ ] First thing\n- [ ] Next thing\n" },
  { icon: Chats, name: "Meeting notes", line: "Who, what, what's next", head: "🗓️ Meeting notes", body: "## Who\n\n## What we said\n\n## Next steps\n- " },
  { icon: Bug, name: "Bug report", line: "What broke and how to see it", head: "🐛 Bug report", body: "## What happens\n\n## Steps\n1. \n\n## Expected\n" },
];

export function StarterCard({ icon: Icon, name, line, ...props }: { icon: ComponentType<{ className?: string }>; name: string; line: string; onClick?: () => void; children?: ReactNode }) {
  return (
    <button type="button" className="flex cursor-pointer flex-col items-start gap-2 rounded-settings border border-divider bg-fill-subtle p-4 text-start hover:bg-fill focus-visible:focus-ring" {...props}>
      <Icon aria-hidden className="size-icon-lg text-quiet-foreground" />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-quiet-foreground">{line}</span>
      </span>
    </button>
  );
}

// A laid-out note being written: a second click waits for it, not a second note.
let writing = false;

/** Opens a new note of `project`; a laid-out one is written first, so it opens with its words, if the page is still
 *  where it was clicked (Back to app while it's written leaves it in Recents). */
function start(project: string, head: string, body: string) {
  const note = newId();
  if (!head) return openNote({ project, note });
  if (writing) return;
  writing = true;
  const from = window.location.hash;
  void runNote(HOME, project || null, ["write", note, head, body], STARTERS).then((reply) => {
    writing = false;
    if (!reply.ok) showToast(failure(reply), { tone: "error" });
    else if (window.location.hash === from) openNote({ project, note });
  });
}

export function Starters({ project, projects }: { project: string; projects: Shown[] }) {
  return (
    <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold text-foreground">Start your first note</h1>
        <p className="text-sm text-quiet-foreground">Pick a blank page or one that's laid out already. You can change everything after.</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {STARTERS.map((each) => (
          <NewNote key={each.name} project={project} projects={projects} make={(into) => start(into, each.head, each.body)} render={<StarterCard icon={each.icon} name={each.name} line={each.line} />}>
            {null}
          </NewNote>
        ))}
      </div>
    </div>
  );
}
