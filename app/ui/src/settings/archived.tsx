import { Button } from "../components/button";
import { ContextMenu, ContextMenuTrigger } from "../components/context-menu";
import { cx } from "../components/cx";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { SettingsCard } from "../components/settings-card";
import { Skeleton } from "../components/skeleton";
import { Branch, Chats, Folder } from "../icons";
import { ARCHIVING, RESTORE_WAITS } from "../../../shared/session/actions";
import { ArchivedDelete, type ArchivedGroup, type ArchivedRow, ArchivedRowMenu, titleOf, useArchived } from "../sessions/use-archived";
import { KindMenu, MoreMenu, ProjectMenu, SearchField } from "./archived-toolbar";
import { SettingsPage } from "./parts";
import { closeSettings } from "./shell";

/** The Archived page's rows, for Settings search. */
export const ARCHIVED_ROWS = {
  archived: { label: "Archived chats", description: "Hidden from the sidebar; restore one to continue it" },
} as const;

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const countOf = (group: ArchivedGroup) => {
  return `${group.rows.length} chat${group.rows.length === 1 ? "" : "s"}`;
};

/**
 * Archived sessions and chats, the old app's page [D191, D2014]: a search and two menus (kind and order,
 * project) over the list, grouped by project, chats last; Rust does the filtering. Each row opens on its
 * title and has Unarchive and Delete. ⌘-click and Shift-click pick rows for Unarchive (N) and Delete (N)…;
 * Delete all is in the toolbar's "…" menu.
 * The Library's Archive (library-archive.tsx) does the same in its own look, on the same `useArchived`.
 */
export function ArchivedPage() {
  const list = useArchived("updated");
  const { online, reply, error, shown, pick, filter } = list;
  const retry = <RetryButton onClick={list.retry} />;

  return (
    <SettingsPage title="Archived" scrollable={false}>
      <div className={cx("flex min-h-0 flex-1 flex-col pt-5", !online && "opacity-disabled")}>
        {!reply ? (
          error ? (
            <SettingsCard>
              <div className="px-4 py-3">
                <ErrorLine error={error} actions={retry} />
              </div>
            </SettingsCard>
          ) : (
            <SettingsCard>
              {[0, 1, 2].map((n) => (
                <div key={n} className="flex items-center gap-3 px-4 py-3">
                  <Skeleton className="size-icon-md" />
                  <Skeleton className="h-4 flex-1" />
                </div>
              ))}
            </SettingsCard>
          )
        ) : (
          <>
            {/* The toolbar stays in view above what scrolls, never over it: a sheet's glass has no colour to cover rows with. */}
            {reply.total > 0 && (
              <div className="flex shrink-0 flex-col gap-3 pb-2">
                <div className="flex items-center gap-2">
                  <SearchField label="Search archived chats" value={list.typed} onChange={list.setTyped} />
                  <KindMenu filter={filter} onChange={list.narrow} />
                  <ProjectMenu value={filter.project} choices={reply.projects} onChange={(project) => list.narrow({ project })} />
                  <MoreMenu count={shown.length} narrowed={reply.narrowed} onDeleteAll={list.deleteAll} />
                </div>
                {pick.length > 0 && (
                  <div role="toolbar" aria-label="Picked chats" className="flex items-center gap-2">
                    <span className="flex-1 text-label text-quiet-foreground">{pick.length} picked</span>
                    <Button variant="soft" size="sm" onClick={list.clearPick}>
                      Clear
                    </Button>
                    <Button variant="soft" size="sm" disabled={!online} onClick={() => list.unarchive(pick)}>
                      Unarchive ({pick.length})
                    </Button>
                    <Button variant="soft-destructive" size="sm" disabled={!online} onClick={() => list.askDelete(pick)}>
                      Delete ({pick.length})…
                    </Button>
                  </div>
                )}
              </div>
            )}
            {error && <ErrorLine error={error} actions={retry} />}

            {shown.length === 0 && <EmptyState variant="centered" title={reply.total === 0 ? "No archived chats" : "No archived chats match"} />}

            <div className="scroll-edge-fade edge-fade-settings-nav scroll-gutter -mx-5 flex min-h-0 flex-1 flex-col gap-10 overflow-y-auto ps-5 pe-2.5 pt-5 pb-12">
              {list.groups.map((group) => (
                <section key={group.key} aria-label={group.label} className="flex flex-col gap-1.5">
                  <div className="flex items-center gap-4 pb-1.5">
                    <h2 className="flex min-w-0 flex-1 items-center gap-2 text-sm font-medium">
                      {group.key === "chats" ? <Chats aria-hidden className="size-icon-md shrink-0" /> : <Folder aria-hidden className="size-icon-md shrink-0" />}
                      <span className="truncate">{group.label}</span>
                    </h2>
                    <span className="shrink-0 text-label text-quiet-foreground">{countOf(group)}</span>
                  </div>
                  <SettingsCard>
                    {group.rows.map((row) => (
                      <ArchivedRowItem key={row.id} list={list} row={row} />
                    ))}
                  </SettingsCard>
                </section>
              ))}
            </div>
          </>
        )}
      </div>
      <ArchivedDelete list={list} />
    </SettingsPage>
  );
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="link-blue" size="inline" onClick={onClick}>
      Try again
    </Button>
  );
}

/** One archived session: what it is, its title (which opens it) and date, its two actions. */
function ArchivedRowItem({ list, row }: { list: ReturnType<typeof useArchived>; row: ArchivedRow }) {
  const picked = list.isPicked(row.id);
  const pending = list.pending(row.id);
  const archiving = list.archiving(row.id);
  const Icon = row.project !== null ? Branch : Chats;
  const off = pending || !list.online;
  return (
    <ContextMenu onOpenChange={(open) => open && !picked && list.clearPick()}>
      <ContextMenuTrigger
        render={<div data-slot="archived-row" data-picked={picked || undefined} className={cx("flex items-center gap-6 px-4 py-3 data-picked:bg-picked-row", pending && "opacity-disabled")} />}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Icon aria-label={row.project !== null ? "Project chat" : "Chat"} className="size-icon-md shrink-0 text-quiet-foreground" />
          <div className="flex min-w-0 flex-col gap-0.5">
            <button
              type="button"
              className="max-w-full cursor-pointer truncate rounded-control text-start text-label font-medium text-link hover:underline focus-visible:focus-ring"
              onClick={(event) => list.onTitle(row.id, event, list.shown, closeSettings)}
            >
              {titleOf(row)}
            </button>
            <span className="text-xs text-quiet-foreground">{pending ? (archiving ? RESTORE_WAITS : "Restoring it and its worktree…") : archiving ? ARCHIVING : dateTime.format(row.updated)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="soft" size="sm" disabled={off} onClick={() => list.unarchive([row])}>
            {pending ? "Restoring…" : "Unarchive"}
          </Button>
          <Button variant="soft-destructive" size="sm" disabled={off} aria-label={`Delete “${titleOf(row)}”…`} onClick={() => list.askDelete([row])}>
            Delete
          </Button>
        </div>
      </ContextMenuTrigger>
      <ArchivedRowMenu list={list} row={row} />
    </ContextMenu>
  );
}
