import { type ComponentType, useState } from "react";

import { showToast } from "../components/toast";
import { Bug, Chats, ListBullets, Spinner } from "../icons";
import { StickyNote } from "../icons/tab";
import { runNote } from "../note/run";
import { failure } from "../session/composer";
import { newId } from "../session/store";
import { HOME } from "../shell/tab-store";
import { NOTE_STARTERS, NOTE_WORDS } from "../../../shared/notes";
import { newNoteProject, pickNote } from "./route";

/* The Notes page's main area while there are no notes yet: a blank note or one laid out already. */

/** NOTE_STARTERS' icons, in its order. */
const STARTER_ICONS = [StickyNote, ListBullets, Chats, Bug];

function StarterCard({ icon: Icon, name, line, busy, disabled, onClick }: { icon: ComponentType<{ className?: string }>; name: string; line: string; busy?: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-busy={busy}
      className="flex cursor-pointer flex-col items-start gap-2 rounded-settings border border-divider bg-fill-subtle p-4 text-start hover:bg-fill focus-visible:focus-ring disabled:pointer-events-none disabled:opacity-disabled"
      onClick={onClick}
    >
      {busy ? <Spinner aria-hidden className="size-icon-lg animate-spin text-quiet-foreground motion-reduce:animate-none" /> : <Icon aria-hidden className="size-icon-lg text-quiet-foreground" />}
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-quiet-foreground">{line}</span>
      </span>
    </button>
  );
}

export function Starters() {
  const [busy, setBusy] = useState<string | null>(null);
  /** Opens a new note; a laid-out one is written first, so it opens with its words. */
  const start = (name: string, head: string, body: string) => {
    const project = newNoteProject();
    const note = newId();
    if (!head) return pickNote(project, note);
    if (busy) return;
    setBusy(name);
    void runNote(HOME, project || null, ["write", note, head, body], Starters)
      .then((reply) => {
        if (!reply.ok) showToast(failure(reply), { tone: "error" });
        else pickNote(project, note);
      })
      .catch((cause) => showToast(String(cause), { tone: "error" }))
      .finally(() => setBusy(null));
  };
  return (
    <div className="m-auto flex w-full max-w-lg flex-col gap-5 px-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold text-foreground">{NOTE_WORDS.first}</h1>
        <p className="text-sm text-quiet-foreground">{NOTE_WORDS.firstLine}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {NOTE_STARTERS.map((each, at) => (
          <StarterCard key={each.name} icon={STARTER_ICONS[at]!} name={each.name} line={each.line} busy={busy === each.name} disabled={busy !== null} onClick={() => start(each.name, each.head, each.body)} />
        ))}
      </div>
    </div>
  );
}
