import type { ReactNode } from "react";

import { Button } from "../components/button";
import { ContextMenu, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "../components/menu";
import { useDaemonProjects } from "../daemon";
import { Check, DotsHorizontal, Filter, Folder, Trash, Unarchive } from "../icons";
import { ArchivedDelete, type ArchivedRow, ArchivedRowMenu, titleOf, useArchived } from "../sessions/use-archived";
import { KindMenu, MoreMenu, SearchField } from "../settings/archived-toolbar";
import { CardButton } from "./card-button";
import { ProjectBadge } from "./row";

const DAY_MS = 86_400_000;
const weekday = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const monthDay = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

/** When it was, shortly: "12m", "3h" today, "Mon" this week, else "Mar 3". */
export function when(at: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000));
  if (new Date(at).toDateString() === new Date(now).toDateString()) return minutes < 60 ? `${Math.max(minutes, 1)}m` : `${Math.floor(minutes / 60)}h`;
  return now - at < 6 * DAY_MS ? weekday.format(at) : monthDay.format(at);
}

/** A button beside the search, blue while what it opens narrows the list. */
const tool = (tip: string, icon: ReactNode, on = false) => (
  <CardButton tip={tip} className={cx("size-7 svg:size-icon-md", on && "text-link hover:text-link")}>
    {icon}
  </CardButton>
);

/**
 * Archive: a search and its filters on top, then the archived sessions by date, newest first, Restore and Delete on each.
 * It does all that Settings → Archived does, on the same `useArchived`.
 */
export function ArchivePane({ onClose }: { onClose: () => void }) {
  const projects = useDaemonProjects();
  const list = useArchived("archived");
  const { online, reply, error, pick, filter } = list;
  const { order } = filter;
  const now = Date.now();
  const midnight = new Date(new Date(now).toDateString()).getTime();
  const dateOf = (row: ArchivedRow) => (order === "updated" ? row.updated : order === "created" ? (row.created ?? row.archived) : row.archived);
  const all = list.shown.toSorted(order === "alphabetical" ? (a, b) => titleOf(a).localeCompare(titleOf(b)) : (a, b) => dateOf(b) - dateOf(a));
  const sections: [string, ArchivedRow[]][] =
    order === "alphabetical"
      ? [["A to Z", all]]
      : [
          ["Today", all.filter((row) => dateOf(row) >= midnight)],
          ["Last 7 days", all.filter((row) => dateOf(row) < midnight && dateOf(row) >= midnight - 6 * DAY_MS)],
          ["Earlier", all.filter((row) => dateOf(row) < midnight - 6 * DAY_MS)],
        ];
  const projectOf = new Map((projects ?? []).map((each) => [each.id, each]));
  return (
    <div className="app-no-drag flex min-h-0 flex-1 flex-col gap-2 px-3 pt-2.5 pb-2.5">
      <div className="flex shrink-0 items-center gap-1">
        <SearchField label="Search the archive" value={list.typed} onChange={list.setTyped} />
        <div className="flex shrink-0">
          <KindMenu filter={filter} onChange={list.narrow} button={tool("Filter and sort", <Filter />, filter.kind !== "all" || order !== "archived")} />
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger render={tool("Project", <Folder />, filter.project !== "all")} />
            <DropdownMenuContent align="end" className="max-w-select">
              <DropdownMenuRadioGroup value={filter.project} onValueChange={(project) => list.narrow({ project })}>
                {(reply?.projects ?? []).map((choice) => (
                  <DropdownMenuRadioItem key={choice.value} value={choice.value} indicator={<Check className="size-icon-md" />}>
                    <span className="truncate">{choice.label}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <MoreMenu count={all.length} narrowed={reply?.narrowed ?? false} onDeleteAll={list.deleteAll} button={tool("More", <DotsHorizontal />)} />
        </div>
      </div>
      {pick.length > 0 && (
        <div role="toolbar" aria-label="Picked chats" className="flex shrink-0 items-center gap-3 px-2 text-xs">
          <span className="min-w-0 flex-1 truncate text-faint-foreground">{pick.length} picked</span>
          <Button variant="link-blue" size="inline" onClick={list.clearPick}>
            Clear
          </Button>
          <Button variant="link-blue" size="inline" disabled={!online} onClick={() => list.unarchive(pick)}>
            Unarchive ({pick.length})
          </Button>
          <Button variant={null} size="inline" className="text-destructive hover:underline" disabled={!online} onClick={() => list.askDelete(pick)}>
            Delete ({pick.length})…
          </Button>
        </div>
      )}
      <div className={cx("scroll-edge-fade hide-scrollbar flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pt-1", reply && !online && "opacity-disabled")}>
        {error && (
          <ErrorLine
            className="px-2 py-2"
            wrap
            error={error}
            actions={
              <Button variant="link-blue" size="inline" onClick={list.retry}>
                Try again
              </Button>
            }
          />
        )}
        {reply === undefined ? (
          !error && <p className="px-2 py-2 text-xs text-faint-foreground">{online ? "Loading the archive…" : "Brigadier isn't running"}</p>
        ) : all.length === 0 ? (
          <p className="px-2 py-2 text-xs text-faint-foreground">
            {reply.total === 0 ? "Nothing archived yet" : filter.query ? `Nothing archived matches “${filter.query}”` : "Nothing archived matches"}
          </p>
        ) : (
          sections.map(([title, rows]) => rows.length > 0 && (
            <section key={title} className="flex flex-col">
              <p className="px-2 pt-1 pb-1.5 text-2xs font-semibold text-faint-foreground">{title}</p>
              <ul className="flex flex-col">
                {rows.map((row) => {
                  const project = row.project ? projectOf.get(row.project) : undefined;
                  const picked = list.isPicked(row.id);
                  const pending = list.pending(row.id);
                  const waits = pending ? "Restoring…" : list.archiving(row.id) ? "Archiving…" : null;
                  // Its actions take the time's place, but not while it's on its way back.
                  const acts = !pending && online;
                  return (
                    <ContextMenu key={row.id} onOpenChange={(open) => open && !picked && list.clearPick()}>
                      <ContextMenuTrigger
                        render={
                          <li
                            data-slot="archived-row"
                            data-picked={picked || undefined}
                            className={cx("group/row relative flex h-row items-center rounded-control hover:bg-fill data-popup-open:bg-fill data-picked:bg-picked-row data-picked:hover:bg-picked data-picked:data-popup-open:bg-picked", pending && "opacity-disabled")}
                          />
                        }
                      >
                        <button
                          type="button"
                          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 ps-2 pe-1 text-start text-label focus-visible:focus-ring"
                          onClick={(event) => list.onTitle(row.id, event, all, onClose)}
                        >
                          <ProjectBadge id={project?.id} name={project?.name ?? null} icon={project?.icon} colour={project?.colour} />
                          <span className="min-w-0 flex-1 truncate">{titleOf(row)}</span>
                          <span className={cx("shrink-0 text-2xs text-faint-foreground", acts && "group-hover/row:hidden group-has-focus-visible/row:hidden")}>{waits ?? when(dateOf(row), now)}</span>
                        </button>
                        {acts && (
                          <span className="hidden shrink-0 pe-1 group-hover/row:flex group-has-focus-visible/row:flex">
                            <CardButton tip="Restore" onClick={() => list.unarchive([row])}>
                              <Unarchive />
                            </CardButton>
                            <CardButton tip="Delete" aria-label={`Delete “${titleOf(row)}”…`} onClick={() => list.askDelete([row])}>
                              <Trash />
                            </CardButton>
                          </span>
                        )}
                      </ContextMenuTrigger>
                      <ArchivedRowMenu list={list} row={row} />
                    </ContextMenu>
                  );
                })}
              </ul>
            </section>
          ))
        )}
      </div>
      <ArchivedDelete list={list} />
    </div>
  );
}
