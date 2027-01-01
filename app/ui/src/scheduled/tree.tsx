import { type ReactNode, useState } from "react";

import { cx } from "../components/cx";
import { ChevronRightAlt, Pin } from "../icons";
import { SidebarMark } from "../sidebar/row";
import { briefOf, runDay, runKey, runTime, timeWords, works } from "../../../shared/scheduled";
import { MenuArea, MenuButton, RunItems } from "./menus";
import { openBeside } from "./route";
import { type Brief, Mark, type Ran } from "./state";

/** The chats a tree draws at first. */
const LATEST = 5;

/** A schedule's chats, unfolded under its row or card by an arrow at its start; null with fewer than two. */
export function useChats(brief: Brief, now: number): { arrow: (className: string) => ReactNode; tree: ReactNode } | null {
  const [open, setOpen] = useState(false);
  const seen = new Set<string>();
  // A chat its runs share is one line, by its last run; a due time that started none has its own.
  const lines = brief.ran.filter(({ run: { session } }) => !session || (!seen.has(session) && seen.add(session)));
  if (lines.filter((one) => one.row).length < 2) return null;
  return {
    arrow: (className) => (
      <button
        type="button"
        aria-expanded={open}
        aria-label={`${brief.name} chats`}
        onClick={(event) => (event.stopPropagation(), setOpen(!open))}
        className={cx("flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-faint-foreground hover:bg-fill hover:text-foreground focus-visible:focus-ring", className)}
      >
        <ChevronRightAlt className={cx("size-icon-xs", open && "rotate-90")} />
      </button>
    ),
    tree: open && <Tree brief={brief} lines={lines} now={now} />,
  };
}

function Tree({ brief, lines, now }: { brief: Brief; lines: Ran[]; now: number }) {
  const [more, setMore] = useState(false);
  const live = lines.filter((one) => !one.row?.archived);
  const from = live.some((one) => one.row) ? live : lines;
  // Counted in chats: the due times between them that started none come along.
  const latest = from.slice(0, from.indexOf(from.filter((one) => one.row).slice(0, LATEST).at(-1)!) + 1);
  // By the chat's own row too: one written to again after its run works or waits while the run stays over.
  const first = lines.filter((one) => latest.includes(one) || one.end === "working" || (one.row && (one.row.pinned || one.row.mark === "needs" || works(one.row))));
  // A day with several says each one's time.
  const days = Map.groupBy(lines, (one) => runDay(one.at, now));
  return (
    <div className="ms-5 mt-0.5 mb-1.5 border-s border-divider ps-1">
      <ul aria-label={`${brief.name} chats`} className="flex flex-col">
        {(more ? lines : first).map((one) => {
          const day = runDay(one.at, now);
          return <ChatRow key={one.run.session ?? runKey(one)} brief={brief} ran={one} day={days.get(day)!.length > 1 ? `${day} ${timeWords(one.at)}` : day} now={now} />;
        })}
      </ul>
      {lines.length > first.length && (
        <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="ms-3 flex h-8 cursor-pointer items-center gap-1 rounded-control text-label text-faint-foreground hover:text-foreground focus-visible:focus-ring">
          {more ? "Show less" : `${lines.length - first.length} older`}
          <ChevronRightAlt className={cx("size-icon-xs", more ? "-rotate-90" : "rotate-90")} />
        </button>
      )}
    </div>
  );
}

/** One chat: its last run's day and what came of it. A due time that started none has only its words and its menu. */
function ChatRow({ brief, ran, day, now }: { brief: Brief; ran: Ran; day: string; now: number }) {
  const { at, end, said, row } = ran;
  const items = <RunItems brief={brief} ran={ran} open={false} />;
  const inside = (
    <>
      <Mark end={end} />
      <span className="w-32 shrink-0 truncate tabular-nums">{day}</span>
      <span className="min-w-0 flex-1 truncate text-muted-foreground">{row || end === "working" ? briefOf(ran) : said}</span>
      {row?.pinned && <Pin role="img" aria-label="Pinned" className="size-icon-xs shrink-0 text-faint-foreground" />}
      {row?.mark === "unread" && <SidebarMark mark="unread" label="Unread" />}
    </>
  );
  const look = cx("flex w-full items-center gap-3 rounded-surface py-1.5 ps-3 pe-10 text-start text-label", (!row || Boolean(row.archived)) && "text-muted-foreground");
  const tip = `${runTime(at, now)}\n${said}`;
  return (
    <MenuArea items={items} render={<li className="relative" />}>
      {row ? (
        <button type="button" title={tip} onClick={() => openBeside(brief, row.id)} className={cx(look, "cursor-pointer hover:bg-fill-faint focus-visible:focus-ring")}>
          {inside}
        </button>
      ) : (
        <div title={tip} className={look}>
          {inside}
        </div>
      )}
      <span className="absolute inset-y-0 end-3 flex items-center">
        <MenuButton name={runTime(at, now)}>{items}</MenuButton>
      </span>
    </MenuArea>
  );
}
