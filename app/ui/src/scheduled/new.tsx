import { useLayoutEffect, useState } from "react";

import type { Draft } from "../components/composer/draft";
import { EmptyState } from "../components/empty-state";
import { view } from "../daemon";
import { HomeDraft } from "../home/home";
import { homeProject, type HomeDraft as DraftState, spaceProject } from "../home/start";
import { store } from "../onboarding/api";
import { PAGE_LOOKS, pageIcon } from "../sidebar/pins-look";
import { dropTiles } from "../session/files";
import { CHAT, closeTab, HOME, selectTab, tabAnywhere } from "../shell/tab-store";
import { HOME_DRAFT } from "../../../shared/session/draft";
import { SCHEDULE_WORDS as W } from "../../../shared/scheduled";
import { carriesFiles } from "./form";
import { seeds } from "./route";

type Flow = {
  draft: DraftState;
  /** What's written, changed in place: the composer draws its own. */
  words: { current?: Draft };
};

// By its tab: kept while another tab is looked at, gone as the tab closes.
const flows = store<Record<string, Flow>>({});
const keyOf = (id: string) => `${HOME_DRAFT}:schedule:${id}`;
function drop(id: string): void {
  const { [id]: _, ...rest } = flows.get();
  flows.set(rest);
  dropTiles(keyOf(id));
}

function fresh(id: string, owner: string): Flow {
  const seed = seeds.get(id);
  const project = owner === HOME ? (homeProject() ?? spaceProject()) : (view.rows?.find((row) => row.id === owner)?.project ?? spaceProject());
  return { draft: { project, focus: 0 }, words: { current: seed ? { parts: [seed], attachmentIds: [] } : undefined } };
}

/**
 * New schedule: New chat's composer on a draft of its own. Send starts a real chat, tagged so its agent asks what's
 * missing, runs the task once and offers to save it (crates/core/src/standing.rs); this tab gives way to that chat.
 */
export function NewSchedule({ owner, id, active }: { owner: string; id: string; active: boolean }) {
  const [first] = useState(() => fresh(id, owner));
  const flow = flows.use()[id] ?? first;
  useLayoutEffect(() => {
    if (!flows.get()[id]) flows.set({ ...flows.get(), [id]: first });
    seeds.delete(id);
    return () => void (tabAnywhere(id) || drop(id));
  }, []);
  const { draft, words } = flow;
  const [files, setFiles] = useState(() => Boolean(words.current && carriesFiles(words.current)));

  return (
    <section data-slot="new-schedule" aria-label={W.new} className="flex min-h-0 flex-1 flex-col px-6.5 pb-3">
      {/* One at a time: a composer behind another tab would take what's dropped and pasted in New chat's. */}
      {active && (
        <HomeDraft
          own={{
            draft,
            set: (change) => {
              const now = flows.get()[id] ?? flow;
              flows.set({ ...flows.get(), [id]: { ...now, draft: { ...now.draft, ...change } } });
            },
            key: keyOf(id),
            words: words.current,
            onWords: (next) => ((words.current = next), setFiles(carriesFiles(next))),
            // This tab gives way to its chat, Home back on New chat.
            onStart: (_, chat) => {
              const at = tabAnywhere(id);
              if (at) closeTab(at.owner, id), selectTab(at.owner, CHAT);
              chat(["--opt", "scheduling=1"]);
            },
            held: files ? W.files : undefined,
            full: true,
            below: () => (
              <div className="scroll-gutter-both order-first -mx-6.5 flex min-h-0 flex-1 flex-col overflow-y-auto px-6.5">
                <div className="m-auto max-w-card-narrow">
                  <EmptyState variant="centered" icon={ScheduledTile} title={W.what} detail={W.whatLine} />
                </div>
              </div>
            ),
          }}
        />
      )}
    </section>
  );
}

/** The Scheduled favorite's own tile, drawn still: one look for the page wherever it shows. */
const ScheduledTile = () => <span aria-hidden className="sidebar-tile pointer-events-none aspect-square">{pageIcon("scheduled", PAGE_LOOKS.scheduled.ink)}</span>;
