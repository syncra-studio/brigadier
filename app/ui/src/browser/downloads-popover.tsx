import { useEffect } from "react";

import { baseName, formatBytes } from "../../../shared/files";
import { runTime } from "../../../shared/scheduled";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "../components/popover";
import { ProgressLine } from "../components/progress-line";
import { Skeleton } from "../components/skeleton";
import { openIn, reveal, showIn } from "../files/open-with";
import { Download, ExternalLink, FolderOpen, X } from "../icons";
import { cancelDownload, type Downloaded, type LiveDownload, loadDownloads, removeDownload, useDownloads } from "./downloads";
import type { ShelfProps } from "./library-popover";

/**
 * The toolbar's Downloads button and its list, the tab's own profile's. It shows from the first download since the app
 * started, till its list is empty; the ⋯ menu opens the list any time.
 */
export function DownloadsButton({ profile, open, onOpenChange, onClosed }: ShelfProps) {
  const { live, rows, error, active } = useDownloads(profile);
  const count = live.filter((each) => each.state === "downloading").length;
  const shown = open || live.length > 0 || (active && Boolean(rows?.length));
  if (!shown) return null;
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        render={
          <TooltipIconButton
            tooltip={count === 0 ? "Downloads" : count === 1 ? "Downloading 1 file" : `Downloading ${count} files`}
            size="icon-md"
            dot={count > 0 ? "bg-progress" : undefined}
            data-slot="browser-downloads-button"
            className="shrink-0 rounded-capsule"
          />
        }
      >
        <Download />
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Downloads" padded={false} finalFocus={() => (onClosed(), false)} data-slot="browser-downloads" className="flex max-h-select-room w-select flex-col">
        <DownloadList profile={profile} live={live} rows={rows} error={error} />
      </PopoverContent>
    </Popover>
  );
}

function DownloadList({ profile, live, rows, error }: { profile: string; live: LiveDownload[]; rows?: Downloaded[]; error?: string }) {
  // An agent's tab in another window, or a clear in Settings, may have changed it.
  useEffect(() => void loadDownloads(profile), [profile]);
  return (
    <>
      <p className="px-3 pt-3 pb-1 text-label font-medium">Downloads</p>
      <ErrorLine
        error={error}
        className="px-3 py-1.5"
        actions={
          <Button variant="ghost" size="xs" onClick={() => void loadDownloads(profile)}>
            Retry
          </Button>
        }
      />
      {!rows && !error && live.length === 0 && (
        <div aria-busy aria-label="Loading downloads" className="flex flex-col gap-2 px-3 pt-1 pb-3">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      )}
      {rows?.length === 0 && live.length === 0 && <EmptyState variant="centered" icon={Download} title="No downloads yet" detail="Files you download show here." className="px-3" />}
      {(live.length > 0 || Boolean(rows?.length)) && (
        <ul aria-label="Downloads" className="min-h-0 overflow-y-auto px-1 pb-1">
          {live.map((each) => (each.state === "downloading" ? <GoingRow key={`live-${each.id}`} download={each} /> : <EndedRow key={`live-${each.id}`} download={each} />))}
          {rows?.map((each) => <EndedRow key={each.id} download={each} onRemove={() => void removeDownload(profile, each.id)} />)}
        </ul>
      )}
    </>
  );
}

function GoingRow({ download: { id, path, size, received } }: { download: LiveDownload }) {
  const name = baseName(path);
  return (
    <li className="flex items-center gap-2 px-2 py-1.5">
      <ProgressLine title={name} done={received} total={size} meta={size > 0 ? `${formatBytes(received)} of ${formatBytes(size)}` : formatBytes(received)} className="flex-1" />
      <Button variant="ghost" size="xs" aria-label={`Cancel ${name}`} onClick={() => cancelDownload(id)}>
        Cancel
      </Button>
    </li>
  );
}

/** One that ended; it can leave the list once it's in Rust's. */
function EndedRow({ download: { path, size, state, at }, onRemove }: { download: Pick<Downloaded, "path" | "size" | "state" | "at">; onRemove?: () => void }) {
  const done = state === "completed";
  return (
    <li className="flex items-center gap-1 rounded-control py-1 ps-2 pe-1 hover:bg-fill">
      <span className="flex min-w-0 flex-1 flex-col">
        <span title={path} className="truncate text-sm">
          {baseName(path)}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {done ? formatBytes(size) : state === "cancelled" ? "Cancelled" : "Stopped before it finished"} · {runTime(at)}
        </span>
      </span>
      {done && (
        <>
          <TooltipIconButton tooltip="Open" size="icon-sm" onClick={() => void openIn(path)}>
            <ExternalLink />
          </TooltipIconButton>
          <TooltipIconButton tooltip={showIn()} size="icon-sm" onClick={() => void reveal(path)}>
            <FolderOpen />
          </TooltipIconButton>
        </>
      )}
      {onRemove && (
        <TooltipIconButton tooltip="Remove from list" size="icon-sm" onClick={onRemove}>
          <X />
        </TooltipIconButton>
      )}
    </li>
  );
}
