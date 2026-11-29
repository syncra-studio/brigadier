// How the mockup shows in the chat: a row with Open, which brings its tab group to the front [D2055, D2066, D560], the
// busy spinner only while a variant draws or the pick is wired in.
import { ROW } from "../components/thread/activity-row";
import { ImageSquare, Spinner } from "../icons";

export type { MockupMoment } from "../../../shared/mockup";
import { type MockupMoment, mockupName as named, mockupWords as words } from "../../../shared/mockup";

/** "Plan card mockup · drawing 3 variants · Open": Open brings its tab group to the front. */
export function MockupRow({ title, moment, live, onOpen }: { title?: string; moment: MockupMoment; live: boolean; onOpen?: () => void }) {
  const [lead, rest] = words(moment, named(title));
  return (
    <p className={ROW}>
      {live ? <Spinner className="size-icon-sm shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" /> : <ImageSquare className="size-icon-sm shrink-0" />}
      <span className="font-medium text-foreground">{lead}</span>
      <span className="min-w-0 truncate">· {rest}{onOpen && " ·"}</span>
      {onOpen && <button type="button" className="shrink-0 cursor-pointer rounded-control text-link hover:underline focus-visible:focus-ring" onClick={onOpen}>
        Open
      </button>}
    </p>
  );
}
