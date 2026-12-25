// Every card, dialog and small message of the app on one page, each the real one on fake data: `#cards` in the thread demo.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { refreshProviders } from "../accounts/api";
import { SessionOfThread } from "../accounts/limit";
import { Button } from "../components/button";
import { ImageViewerHost } from "../components/image-viewer";
import { NavList, NavRow, NavSection } from "../components/nav";
import { Segmented } from "../components/segmented";
import { DrawBoundary } from "../components/thread/error-state";
import { Toaster } from "../components/toast";
import { useDaemonStatus, useHasRows } from "../daemon-hooks";
import "./demo-answers";
import { FeedbackBar } from "../feedback/bar";
import { checkAll } from "../onboarding/api";
import { PrDialogHost } from "../panel/create-pr";
import { RemoveProjectHost } from "../projects/remove";
import { above } from "./demo-above";
import { answer } from "./demo-answer";
import { asks, questions } from "./demo-asks";
import { confirms } from "./demo-dialogs";
import { limits, notices, screens } from "./demo-chat";
import { forms } from "./demo-forms";
import { link, useRowOf } from "./demo-daemon";
import { setups, suggestions } from "./demo-offers";
import { panels } from "./demo-panels";
import { states } from "./demo-states";
import { toasts } from "./demo-toasts";
import { summary } from "./demo-panel";
import type { Entry, Group } from "./demo-parts";

const GROUPS: Group[] = [asks, questions, setups, suggestions, limits, notices, screens, above, summary, confirms, forms, toasts, states, panels, answer];

// A real piece that opens a chat sets the address: the page keeps its own.
let kept = location.hash;
const onHash = (listener: () => void) => {
  const heard = () => {
    if (location.hash.startsWith("#cards")) kept = location.hash;
    else history.replaceState(null, "", kept);
    listener();
  };
  addEventListener("hashchange", heard);
  return () => removeEventListener("hashchange", heard);
};
const go = (group: string) => void (location.hash = `cards/${group}`);

export function Cards() {
  useEffect(link, []);
  const { daemon } = useDaemonStatus();
  // The first list drops the tabs of any chat it doesn't name, so the entries wait for it.
  const listed = useHasRows();
  // Once linked they stay, also while the link is cut, as an entry can.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!daemon || !listed) return;
    setReady(true);
    void checkAll();
    void refreshProviders();
  }, [daemon, listed]);
  const hash = useSyncExternalStore(onHash, () => kept);
  const group = GROUPS.find((each) => hash === `#cards/${each.id}`) ?? GROUPS[0]!;
  const page = useRef<HTMLDivElement>(null);
  // A card takes the keyboard as it shows, which could leave the page part way down.
  useEffect(() => void page.current?.scrollTo(0, 0), [group, ready]);
  return (
    <>
      <main className="fixed inset-0 flex">
        <nav aria-label="Cards" className="flex w-52 shrink-0 flex-col gap-3 overflow-y-auto border-e border-divider p-2">
          {GROUPS.map((each) => (
            <NavSection key={each.id} title={`${each.name} · ${each.entries.length}`} open={each === group} onOpenChange={() => go(each.id)} steadyChevron>
              <NavList>
                {each.entries.map((entry, at) => (
                  <li key={entry.name}>
                    <NavRow onClick={() => document.getElementById(`entry-${at}`)?.scrollIntoView({ block: "start" })}>
                      <span className="truncate">{entry.name}</span>
                    </NavRow>
                  </li>
                ))}
              </NavList>
            </NavSection>
          ))}
        </nav>
        <div ref={page} className="min-w-0 flex-1 overflow-y-auto px-6 pb-16">
          {ready && group.entries.map((entry, at) => <Framed key={`${group.id} ${entry.name}`} at={at} slug={`${group.id}-${at}`} entry={entry} />)}
        </div>
      </main>
      <Toaster className="top-titlebar pt-2" />
      <ImageViewerHost />
      <PrDialogHost />
      <RemoveProjectHost />
      <FeedbackBar />
    </>
  );
}

function Framed({ entry, slug, at }: { entry: Entry; slug: string; at: number }) {
  const first = entry.states?.[0]?.[0] ?? "";
  const [{ state, run }, set] = useState({ state: first, run: 0 });
  const id = `card-${slug}-${run}`;
  return (
    <section id={`entry-${at}`} aria-labelledby={`${slug}-name`} className={`mx-auto flex w-full flex-col gap-4 border-b border-divider py-8 ${entry.wide ? "" : "max-w-reading"}`}>
      <header className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 id={`${slug}-name`} className="text-base font-medium">
            {entry.name}
          </h2>
          <p className="text-sm text-muted-foreground">{entry.when}</p>
        </div>
        <Button variant="outline" size="xs" onClick={() => set({ state: first, run: run + 1 })}>
          Reset
        </Button>
      </header>
      {entry.states && (
        <Segmented
          label={`${entry.name}: state`}
          className="flex-wrap"
          value={state}
          options={entry.states.map(([value, label]) => ({ value, label }))}
          onChange={(value) => set({ state: value, run: run + 1 })}
        />
      )}
      <DrawBoundary key={id} summary="This one couldn’t be drawn">
        <Live id={id} entry={entry} state={state} go={(next) => set((was) => (was.run === run ? { ...was, state: next } : was))} />
      </DrawBoundary>
    </section>
  );
}

function Live({ entry, id, state, go }: { entry: Entry; id: string; state: string; go: (state: string) => void }) {
  useRowOf(id, typeof entry.row === "function" ? entry.row(state) : entry.row);
  const at = useMemo(() => ({ id, offline: false }), [id]);
  return (
    <SessionOfThread value={at}>
      <div>
        <entry.Show id={id} state={state} go={go} />
      </div>
    </SessionOfThread>
  );
}
