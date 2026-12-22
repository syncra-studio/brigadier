import type { ComponentType } from "react";

import { showToast } from "../components/toast";
import { Bug, Chats, ListBullets } from "../icons";
import { StickyNote } from "../icons/tab";
import { runNote } from "../note/run";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { HOME } from "../shell/tab-store";
import { NOTE_STARTERS, NOTE_WORDS } from "../../../shared/notes";
import { ALL, openNote } from "./route";

/* The Notes page's main area while there are no notes yet (mockup C): a blank note or one laid out already. Its card is Scheduled's starters' too. */

/** NOTE_STARTERS' icons, in its order. */
const STARTER_ICONS = [StickyNote, ListBullets, Chats, Bug];

export function StarterCard({ icon: Icon, name, line, ...props }: { icon: ComponentType<{ className?: string }>; name: string; line: string; onClick: () => void }) {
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

/** Opens a new note of `project`; a laid-out one is written first, so it opens with its words. */
function start(project: string, head: string, body: string) {
  const note = newId();
  if (!head) return openNote({ project, note });
  if (writing) return;
  writing = true;
  void runNote(HOME, project || null, ["write", note, head, body], Starters).then((reply) => {
    writing = false;
    if (!reply.ok) showToast(failure(reply), { tone: "error" });
    else openNote({ project, note });
  });
}

export function Starters({ project }: { project: string }) {
  return (
    <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold text-foreground">{NOTE_WORDS.first}</h1>
        <p className="text-sm text-quiet-foreground">{NOTE_WORDS.firstLine}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {NOTE_STARTERS.map((each, at) => (
          <StarterCard key={each.name} icon={STARTER_ICONS[at]!} name={each.name} line={each.line} onClick={() => start(project === ALL ? "" : project, each.head, each.body)} />
        ))}
      </div>
    </div>
  );
}
