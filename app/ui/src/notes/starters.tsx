import type { ComponentType } from "react";

import { Bug, Chats, ListBullets } from "../icons";
import { cx } from "../components/cx";
import { NOTE_STARTERS, NOTE_WORDS, splitHead } from "../../../shared/notes";
import { PAGES } from "../shell/tab-kinds";
import { newNote } from "./route";

/* The Notes page while there are no notes yet: a blank note or one laid out already. */

/** NOTE_STARTERS' icons, in its order. */
const STARTER_ICONS = [PAGES.notes.icon, ListBullets, Chats, Bug];

function StarterCard({ icon: Icon, name, line, onClick }: { icon: ComponentType<{ className?: string }>; name: string; line: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="flex cursor-pointer flex-col items-start gap-2 rounded-settings border border-divider bg-fill-subtle p-4 text-start hover:bg-fill focus-visible:focus-ring"
      onClick={onClick}
    >
      <Icon aria-hidden className={cx("size-icon-lg", Icon === PAGES.notes.icon ? PAGES.notes.ink : "text-quiet-foreground")} />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{name}</span>
        <span className="text-xs text-quiet-foreground">{line}</span>
      </span>
    </button>
  );
}

export function Starters() {
  return (
    <div className="mt-12 flex w-full max-w-lg flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h2 className="text-lg font-semibold text-foreground">{NOTE_WORDS.first}</h2>
        <p className="text-sm text-quiet-foreground">{NOTE_WORDS.firstLine}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        {NOTE_STARTERS.map((each, at) => {
          const { emoji, title } = splitHead(each.head);
          return <StarterCard key={each.name} icon={STARTER_ICONS[at]!} name={each.name} line={each.line} onClick={() => newNote(title, each.body, emoji)} />;
        })}
      </div>
    </div>
  );
}
