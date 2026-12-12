// Mockup only: a running session (the real Thread and composer, main.tsx's layout) on the shared samples, for what
// opens over or beside it. Not the app.
import { WorkingLine } from "../../src/components/thread/work";
import { SessionComposer } from "../../src/session/composer";
import type { Item, Turn } from "../../src/thread/item";
import { type Source, Thread } from "../../src/thread/thread";
import type { SessionRow } from "../../src/sidebar/words";

const files = import.meta.glob<{ items: Item[] }>(["../../../shared/samples/markdown.json", "../../../shared/samples/group.json"], { eager: true, import: "default" });
// The samples as one done turn, then the user's next ask, still running.
const SOURCE: Source = (() => {
  const items: Item[] = [];
  for (const file of Object.values(files)) {
    const base = items.length;
    for (const [at, item] of file.items.entries()) {
      const moved = { ...item, turnId: "t1", n: base + at + 1 } as Item;
      if (moved.kind === "group") Object.assign(moved, { span: moved.span.map((n) => n + base), steps: moved.steps.map((step) => ({ ...step, n: step.n + base })) });
      items.push(moved);
    }
  }
  items.push({ id: "ask", turnId: "t2", n: items.length + 1, kind: "message", role: "user", text: "Now split the invoice export into one file per month.", streaming: false, origin: "user", sentAt: 1793000600000 } as Item);
  const turns: Turn[] = [
    { id: "t1", status: "done", startedAt: 0, endedAt: 1 },
    { id: "t2", status: "running", startedAt: 2, endedAt: null },
  ];
  const session = { id: "s1", title: "Split invoice export", turns, items };
  return { subscribe: () => () => {}, get: () => session };
})();

export function ThreadBody({ row }: { row: SessionRow }) {
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
          <Thread id="s1" source={SOURCE} footer={<WorkingLine state="live">Reading the export code</WorkingLine>} />
        </div>
        <SessionComposer id="s1" row={row as unknown as Parameters<typeof SessionComposer>[0]["row"]} offline={false} source={SOURCE} />
      </div>
    </div>
  );
}
