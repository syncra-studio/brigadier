import { useEffect } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ProgressLine } from "../components/progress-line";
import { SettingsCard } from "../components/settings-card";
import { useDaemon } from "../daemon";
import { Archive } from "../icons";
import { archiveRows } from "../sessions/archive";
import type { SessionRow } from "../sidebar/words";
import { openBrowserSettings } from "./browser-parts";
import { SettingsPage, SettingsSection } from "./parts";
import { type Chat, type Kind, KINDS, SOME, type Storage, gb, useStorage } from "./storage-data";
import { STORAGE_ROWS } from "../../../shared/storage";
import { Recount, Size, Stays, TotalBar, titleOf } from "./storage-parts";

export { STORAGE_ROWS } from "../../../shared/storage";

/** How much disk Brigadier takes, as Rust measures it, kind by kind, and Free up space; mockup round 1's C. */
export function StoragePage() {
  const { daemon, rows } = useDaemon();
  const storage = useStorage();
  // A chat counted live that Rust has since archived, here or anywhere, left less on disk: counted again.
  const counted = new Set([...storage.chats, ...storage.smaller].filter((chat) => !chat.archived).map((chat) => chat.id));
  const archived = (rows ?? []).filter((row) => row.archived && !row.lifecycle && counted.has(row.id)).map((row) => row.id).join(" ");
  useEffect(() => {
    if (archived) storage.recount();
  }, [archived]);
  return <StorageView storage={storage} online={Boolean(daemon)} rows={rows as SessionRow[] | undefined} />;
}

/** The kinds' rows say what goes, so Free up space asks no confirm. */
function StorageView({ storage, online = true, rows }: { storage: Storage; online?: boolean; rows?: SessionRow[] }) {
  if (storage.error)
    return (
      <SettingsPage title="Storage">
        <SettingsCard>
          <div className="px-4 py-3">
            <ErrorLine
              error={`Couldn't count what Brigadier uses: ${storage.error}`}
              actions={
                <Button variant="link-blue" size="inline" onClick={storage.recount}>
                  Try again
                </Button>
              }
            />
          </div>
        </SettingsCard>
      </SettingsPage>
    );
  const can = storage.freeable();
  const line = [`Brigadier uses ${gb(storage.total)}.`, typeof storage.disk === "number" && `${Math.round(storage.disk / 1e9)} GB is free on this computer.`].filter(Boolean).join(" ");
  const archivable = storage.counting ? [] : archivableOf(storage, rows);
  return (
    <SettingsPage title="Storage" description={storage.counting ? <span className="shimmer">Counting…</span> : line} actions={<Recount storage={storage} online={online} />}>
      <SettingsSection title={STORAGE_ROWS.kinds.label} setting={STORAGE_ROWS.kinds.label}>
        <SettingsCard>
          <div className="px-4 py-3.5">
            <TotalBar storage={storage} />
          </div>
          {KINDS.map(({ kind, label, what, fill }) => (
            <div key={kind} className="flex items-center gap-3 px-4 py-3">
              <span aria-hidden className={cx("size-3 shrink-0 rounded-sm", fill)} />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-label font-medium">{label}</span>
                <span className="truncate text-xs text-quiet-foreground">{what}</span>
              </span>
              <span className="w-28 shrink-0 text-end">{storage.ready(kind) && <Action kind={kind} storage={storage} />}</span>
              <Size value={storage.kindSize(kind)} ready={storage.ready(kind)} className="w-16 text-end" />
            </div>
          ))}
          {storage.freeing ? (
            <div className="px-4 py-3">
              <ProgressLine title="Freeing up space" done={storage.freeing.done} total={storage.freeing.total} meta={`${gb(storage.freeing.done)} of ${gb(storage.freeing.total)}`} />
            </div>
          ) : (
            <div data-setting={STORAGE_ROWS.free.label} className="flex items-center gap-6 px-4 py-3">
              <span className="min-w-0 flex-1">
                <Stays />
              </span>
              <Button size="sm" disabled={storage.counting || can < SOME || !online} onClick={() => storage.free(["build", "left"])}>
                {storage.counting || can < SOME ? "Free up space" : `Free up ${gb(can)}`}
              </Button>
            </div>
          )}
        </SettingsCard>
      </SettingsSection>
      <SettingsSection
        title={STORAGE_ROWS.archive.label}
        setting={STORAGE_ROWS.archive.label}
        description="Chats nothing is working in. Archiving lets their worktree and build files go; unarchive brings them back."
      >
        <SettingsCard>
          {archivable.length === 0 && <p className="px-4 py-3 text-label text-quiet-foreground">{storage.counting ? "Counting…" : "No chat at rest would free space."}</p>}
          {archivable.map(({ chat, row, size }) => (
            <div key={chat.id} className="flex items-center gap-3 px-4 py-3">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-label font-medium">{titleOf(chat)}</span>
                <span className="text-xs text-quiet-foreground">{chat.project ?? "Chats"}</span>
              </span>
              <span className="text-xs text-quiet-foreground">{gb(size)} would go</span>
              <Button variant="soft" size="sm" disabled={!online} onClick={() => archiveRows([row])}>
                <Archive aria-hidden />
                Archive
              </Button>
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>
    </SettingsPage>
  );
}

/** A kind's row end: how much of it Free up space takes, or where it's cleared, or that it stays. */
function Action({ kind, storage }: { kind: Kind; storage: Storage }) {
  if (kind === "browser")
    return (
      <Button variant="link-blue" size="inline" onClick={() => openBrowserSettings("clear")}>
        Clear in Browser
      </Button>
    );
  const can = storage.kindFreeable(kind);
  return <span className={cx("text-xs", can > 0 ? "text-foreground" : "text-quiet-foreground")}>{can > 0 ? `${gb(can)} can go` : "Kept"}</span>;
}

/** The three live chats archiving would free most, none with work going or unmerged, nor archived since the count. */
function archivableOf(storage: Storage, rows: SessionRow[] | undefined): { chat: Chat; row: SessionRow; size: number }[] {
  return [...storage.chats, ...storage.smaller]
    .filter((chat) => !chat.archived && ![chat, ...chat.workers].some((each) => each.working || each.unmerged))
    .flatMap((chat) => {
      const row = rows?.find((each) => each.id === chat.id);
      const size = storage.archiveFrees(chat);
      return row && !row.archived && !row.lifecycle && size >= SOME ? [{ chat, row, size }] : [];
    })
    .sort((a, b) => b.size - a.size)
    .slice(0, 3);
}
