// Mockup only: more than one window. Two whole frames of this page side by side, the macOS Window menu listing them, a
// chat's row marked as open in another window, and that other window's chat (the real Thread and composer on a short
// made-up talk). Not the app.
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "../../src/components/menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../src/components/tooltip";
import { PictureInPicture } from "../../src/icons/note";
import { SessionComposer } from "../../src/session/composer";
import type { Item, Turn } from "../../src/thread/item";
import { type Source, Thread } from "../../src/thread/thread";
import type { SessionRow } from "../../src/sidebar/words";
import { Row } from "./folders";

/** Two app windows on one canvas, each this page whole in its own frame: Work on one chat, Main on another. */
export function TwoWindows() {
  const frames = [
    { title: "Work · Split invoice export", src: "real.html?frame=1" },
    { title: "Main · Plan the Lisbon trip", src: "real.html?frame=1&space=main&chat=c4" },
  ];
  return (
    <div className="fixed inset-0 flex items-center justify-center gap-5 bg-ground">
      {frames.map((each) => (
        <div key={each.src} className="window-slot overflow-hidden rounded-surface border border-border shadow-overlay">
          <iframe title={each.title} src={each.src} className="window-frame" />
        </div>
      ))}
    </div>
  );
}

/** A chat's row while it's open in another window: the window mark at its end, its tooltip showing. */
export function ElsewhereRow({ row }: { row: SessionRow }) {
  return (
    <div className="relative">
      <Row row={row} />
      <Tooltip open>
        <TooltipTrigger render={<button type="button" aria-label="Open in another window" className="absolute inset-y-0 end-1.5 my-auto flex size-5 cursor-pointer items-center justify-center rounded-control text-muted-foreground hover:bg-fill" />}>
          <PictureInPicture className="size-icon-sm" />
        </TooltipTrigger>
        <TooltipContent side="right">Open in another window. Click to go there</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** The macOS menu bar over the window's top, its Window menu open: each window as "Space · chat", the front one ticked. */
export function WindowMenu({ windows }: { windows: string[] }) {
  const title = "flex h-6 items-center rounded-control px-2";
  return (
    <div className="fixed inset-x-0 top-0 z-popup flex h-6 items-center gap-0.5 bg-popover px-3 text-xs text-foreground shadow-overlay backdrop-blur-popover">
      <span className={`${title} font-semibold`}>Brigadier</span>
      {["File", "Edit", "View"].map((each) => (
        <span key={each} className={title}>
          {each}
        </span>
      ))}
      <DropdownMenu modal={false} open>
        <DropdownMenuTrigger render={<button type="button" className={`${title} bg-fill-active`} />}>Window</DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-64">
          <DropdownMenuItem>
            Minimize
            <DropdownMenuShortcut>⌘M</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem>Zoom</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem>
            New Window
            <DropdownMenuShortcut>⇧⌘N</DropdownMenuShortcut>
          </DropdownMenuItem>
          <DropdownMenuItem>Bring All to Front</DropdownMenuItem>
          <DropdownMenuSeparator />
          {windows.map((each, at) => (
            <DropdownMenuCheckboxItem key={each} checked={at === 0}>
              {each}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <span className={title}>Help</span>
    </div>
  );
}

const ASK = "Plan three days in Lisbon in May. We'd like to stay near Alfama and eat well.";
const PLAN = [
  "Here's a loose plan, walking most of it:",
  "",
  "**Day 1 · Alfama and the castle.** Morning at São Jorge, lunch in the lanes below it, the Miradouro de Santa Luzia at dusk.",
  "",
  "**Day 2 · Belém.** The tower and the monastery early, before the crowds; pastéis on the way back.",
  "",
  "**Day 3 · Sintra.** A day trip by train from Rossio. Pena first, then the Moorish castle.",
  "",
  "Do you want me to book restaurants, or keep it open?",
].join("\n");
const TALK: Source = (() => {
  const items = [
    { id: "a1", turnId: "t1", n: 1, kind: "message", role: "user", text: ASK, draft: { parts: [ASK], attachmentIds: [] }, streaming: false, origin: "user", sentAt: 1793000000000 },
    { id: "a2", turnId: "t1", n: 2, kind: "message", role: "assistant", text: PLAN, streaming: false, final: true },
  ] as unknown as Item[];
  const turns: Turn[] = [{ id: "t1", status: "done", startedAt: 0, endedAt: 1 }];
  const session = { id: "c4", title: "Plan the Lisbon trip", turns, items };
  return { subscribe: () => () => {}, get: () => session };
})();

/** The other window's chat, a loose one in Main, as ThreadBody draws s1's. */
export function OtherThread({ row }: { row: SessionRow }) {
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="mx-auto min-h-0 w-full max-w-reading flex-1 px-6 pt-8">
          <Thread id={row.id} source={TALK} />
        </div>
        <SessionComposer id={row.id} row={row as unknown as Parameters<typeof SessionComposer>[0]["row"]} offline={false} source={TALK} />
      </div>
    </div>
  );
}
