// The thread on fake data: `pnpm thread`. Pick a size, stream replies, jump around.
import { lazy, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { SessionOfThread } from "../accounts/limit";
import { ApprovalCard, type PendingApproval } from "../components/composer/approval";
import { type PendingQuestion, QuestionCard } from "../components/composer/question";
import { WorkingLine } from "../components/thread/work";
import { Plan } from "../panel/plan";
import { SummaryPane, SURFACE, useCardToggle } from "../shell/summary-pane";
import type { Board } from "../../../shared/mockup";
import { setBoard } from "../mockup/board";
import { FakeThread, fakeSession } from "./fake";
import type { Item, Session, Turn } from "./item";
import { Thread, type Source, type ThreadHandle } from "./thread";

const Cards = lazy(() => import("./demo-cards").then((m) => ({ default: m.Cards })));

const SIZES = [1_000, 10_000, 100_000];
/** The bench's fast scroll: 1,500 px a frame (about 90,000 px/s), far past a trackpad flick. */
const FLING_PX = 1_500;
const FLING_MS = 2_000;
/** Before the first session arrives: the thread's loading state. */
const LOADING: Source = { subscribe: () => () => {}, get: () => null };

// The shared samples, one file per item kind and card [D58]: each file's rows under a done turn of its own, its `n`
// counted on from the file before, so a group's span reaches its own steps.
const files = import.meta.glob<{ items: Item[]; /** What its turn holds besides. */ turn?: Partial<Turn> }>("../../../shared/samples/*.json", { eager: true, import: "default" });
const cards = (name: string) => files[`../../../shared/samples/${name}.json`] as unknown as unknown[];
const SAMPLES: Source = (() => {
  const [turns, items]: [Turn[], Item[]] = [[], []];
  for (const [path, file] of Object.entries(files)) {
    if (path.endsWith("-cards.json")) continue;
    const turnId = `sample:${path.slice(path.lastIndexOf("/") + 1, -5)}`;
    const base = items.length;
    turns.push({ id: turnId, status: "done", startedAt: 0, endedAt: 0, ...file.turn });
    for (const [at, item] of file.items.entries()) {
      const moved = { ...item, turnId, n: base + at + 1 } as Item;
      if (moved.kind === "group") Object.assign(moved, { span: moved.span.map((n) => n + base), steps: moved.steps.map((step) => ({ ...step, n: step.n + base })) });
      items.push(moved);
    }
  }
  const session: Session = { id: "samples", title: "Samples", turns, items };
  return { subscribe: () => () => {}, get: () => session };
})();

const SAMPLE_SESSION = { id: "samples", offline: true };

/** A plan under way, for its card. */
const PLAN = [
  { text: "Read the tide tables", status: "completed" },
  { text: "Check every high and low tide against the station's own predictions", status: "in_progress" },
  { text: "Draw the chart", status: "pending" },
  { text: "Write the report", status: "pending" },
  { text: "Make the page", status: "pending" },
];
// Its designs, one of them being changed for a while. The samples are in no session.
const { board } = files["../../../shared/samples/board.json"] as unknown as { board: Board };
setBoard("", { ...board, stage: { ...board.stage!, at: Date.now() - 72_000 } });

/** The cards, as the composer shows them, their answers going nowhere. */
function SampleCards() {
  return (
    <div className="flex flex-col gap-4 pt-8">
      {(cards("approval-cards") as PendingApproval[]).map((approval) => (
        <ApprovalCard key={approval.id} approval={approval} onAnswer={() => {}} busy={false} error={null} session="samples" />
      ))}
      {(cards("question-cards") as PendingQuestion[]).map((question) => (
        <QuestionCard key={question.id} question={question} onAnswer={async () => {}} onDismiss={() => {}} session="samples" run={async () => ({ ok: true })} />
      ))}
    </div>
  );
}

/** Scrolls up, then back down, at the bench's speed, to show the rows that aren't drawn in time. */
function fling(handle: ThreadHandle) {
  const start = performance.now();
  const step = (now: number) => {
    const elapsed = now - start;
    if (elapsed > 2 * FLING_MS) return;
    handle.scrollBy(elapsed < FLING_MS ? -FLING_PX : FLING_PX);
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** The thread, or at `#cards` every card of the app. */
export function Demo() {
  return location.hash.startsWith("#cards") ? <Cards /> : <ThreadDemo />;
}

function ThreadDemo() {
  const [size, setSize] = useState(10_000);
  const [huge, setHuge] = useState(false);
  const [streaming, setStreaming] = useState(true);
  const [samples, setSamples] = useState(false);
  // Each send starts a new turn with a new user message now (one still running is stopped); `id` when sent from here.
  const [sent, setSent] = useState<{ id?: string }>({});
  const thread = useRef<ThreadHandle>(null);
  // Built in slices; the last session stays on screen until the next one is ready.
  const [shown, setShown] = useState<{ store: FakeThread; key: string } | null>(null);
  useEffect(() => {
    let gone = false;
    // shortcut: a superseded build runs to the end and is dropped, fine for a demo.
    void fakeSession(size, 1, huge).then((session) => gone || setShown({ store: new FakeThread(session), key: `${size}:${huge}` }));
    return () => {
      gone = true;
    };
  }, [size, huge]);
  const store = shown?.store;
  useEffect(() => (streaming ? store?.stream(undefined, undefined, sent.id) : undefined), [store, streaming, sent]);
  const source = samples ? SAMPLES : (store ?? LOADING);
  const summary = useCardToggle("samples");
  const running = useSyncExternalStore(source.subscribe, () => source.get()?.turns.at(-1)?.status === "running");
  return (
    <main className="fixed inset-0 flex flex-col">
      {/* Buttons in a drag region don't take clicks, so only the empty parts drag. */}
      <header className="flex h-titlebar shrink-0 items-center gap-1 text-sm">
        <div className="app-drag h-full w-traffic-lights shrink-0" />
        {SIZES.map((each) => (
          <Toggle key={each} on={!samples && size === each} onClick={() => (setSize(each), setSamples(false))}>
            {each.toLocaleString()} items
          </Toggle>
        ))}
        <Toggle on={samples} onClick={() => setSamples(!samples)}>
          Samples
        </Toggle>
        <Toggle onClick={() => ((location.hash = "cards"), location.reload())}>Cards</Toggle>
        {samples && <Toggle on={summary.shown} onClick={summary.toggle}>Summary</Toggle>}
        <Toggle on={huge} onClick={() => setHuge(!huge)}>
          Huge outputs
        </Toggle>
        <Toggle on={streaming} onClick={() => setStreaming(!streaming)}>
          Streaming
        </Toggle>
        <Toggle
          onClick={() => {
            const id = crypto.randomUUID();
            thread.current?.sent(id);
            setStreaming(true);
            setSent({ id });
          }}
        >
          Send
        </Toggle>
        <Toggle
          onClick={() => {
            setStreaming(true);
            setSent({});
          }}
        >
          Send from elsewhere
        </Toggle>
        <Toggle onClick={() => store && thread.current?.toIndex(Math.floor(store.get().items.length * 0.05))}>Jump far up</Toggle>
        <Toggle onClick={() => thread.current?.toBottom()}>Jump to bottom</Toggle>
        <Toggle onClick={() => thread.current && fling(thread.current)}>Fling</Toggle>
        <div className="app-drag h-full flex-1" />
      </header>
      <SummaryPane owner="samples" card={samples ? <Plan owner="samples" plan={PLAN} working places={undefined} surface={SURFACE} onJump={() => {}} /> : null}>
        <div className="relative min-h-0 flex-1">
          <SessionOfThread value={samples ? SAMPLE_SESSION : null}>
            <Thread key={samples ? "samples" : shown?.key} source={source} ref={thread} footer={samples ? <SampleCards /> : running && store ? <Working store={store} /> : null} />
          </SessionOfThread>
        </div>
        {/* Stands in for the composer, keeping its height and gap to the window's bottom. */}
        <div className="mx-auto w-full max-w-reading shrink-0 px-6 pb-3">
          <textarea
            aria-label="Message"
            placeholder="Type here while it streams"
            className="h-24 w-full resize-none rounded-overlay bg-card px-4 py-3 text-base shadow-raised outline-none"
          />
        </div>
      </SummaryPane>
    </main>
  );
}

/** The running turn's working line, only while no row above is live (one live sign at a time, as the old app). */
function Working({ store }: { store: FakeThread }) {
  const quiet = useSyncExternalStore(store.subscribe, () => {
    const item = store.get().items.at(-1);
    if (item?.kind === "message" || item?.kind === "reasoning") return !item.streaming;
    if (item?.kind === "tool") return item.progress !== "running";
    return true;
  });
  return quiet ? <WorkingLine state="live">Thinking</WorkingLine> : null;
}

function Toggle({ on, onClick, children }: { on?: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`h-control-sm rounded-control px-2.5 ${on ? "bg-muted text-foreground" : "text-muted-foreground hover:text-foreground"}`}
    >
      {children}
    </button>
  );
}
