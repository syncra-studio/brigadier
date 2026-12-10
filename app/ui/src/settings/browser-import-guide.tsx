// Pictures of what macOS and Safari will show, drawn with Brigadier's theme tokens:
// (1) the Keychain sheet asking to let Brigadier read the browser's key, Allow highlighted;
// (2) Safari's File menu with "Export Browsing Data to File…" highlighted, for the ZIP import.
import type { ReactNode } from "react";

import type { ListedSource } from "../browser/imports";
import { ArrowUp, ChevronRight, Download } from "../icons";
import { Lock } from "../icons/browser";
import { BrowserAppIcon } from "./browser-import-cards";

export function KeychainPermissionGuide({ source }: { source: ListedSource }) {
  const service = source.keychainService ?? `${source.name} Safe Storage`;
  return (
    <div aria-hidden className="mx-auto flex w-full max-w-card-narrow gap-4 rounded-settings border border-popover-edge bg-popover p-5 shadow-material">
      <span className="relative h-fit shrink-0 text-muted-foreground">
        <Lock className="size-12" />
        <BrowserAppIcon source={source} className="absolute -end-1 -bottom-1 size-6" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-col gap-1">
          <p className="text-xs font-semibold text-foreground">
            Brigadier wants to use your confidential information stored in &ldquo;{service}&rdquo; in your keychain.
          </p>
          <p className="text-2xs text-quiet-foreground">To allow this, enter the &ldquo;login&rdquo; keychain password.</p>
        </div>
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <span>Password:</span>
          <span className="h-6 flex-1 rounded-control border border-input bg-card" />
        </div>
        <div className="flex items-center gap-2 text-2xs">
          <span className="flex size-5 items-center justify-center rounded-capsule border border-input text-quiet-foreground">?</span>
          <span className="rounded-control bg-fill px-2.5 py-1 text-muted-foreground">Always Allow</span>
          <span className="ms-auto rounded-control bg-fill px-2.5 py-1 text-muted-foreground">Deny</span>
          <span className="rounded-control bg-toggle-on px-4 py-1 font-medium text-primary ring-2 ring-ring">Allow</span>
        </div>
      </div>
    </div>
  );
}

function MenuItem({ icon, children, picked = false, more = false }: { icon: ReactNode; children: ReactNode; picked?: boolean; more?: boolean }) {
  return (
    <div className={picked ? "flex items-center gap-2.5 rounded-control bg-toggle-on px-2.5 py-1.5 font-medium text-primary" : "flex items-center gap-2.5 px-2.5 py-1.5"}>
      <span className="shrink-0 svg:size-3.5">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{children}</span>
      {more && <ChevronRight className="size-3.5 shrink-0" />}
    </div>
  );
}

export function SafariExportGuide() {
  return (
    <div aria-hidden className="mx-auto w-full max-w-card-narrow overflow-hidden rounded-settings border border-border bg-fill-subtle">
      <div className="flex items-center gap-1 border-b border-divider bg-card px-3 py-1.5 text-xs font-medium text-muted-foreground">
        <span className="px-2 py-0.5 font-semibold text-foreground">Safari</span>
        <span className="rounded-control bg-fill px-2 py-0.5 text-foreground">File</span>
        <span className="px-2 py-0.5">Edit</span>
        <span className="px-2 py-0.5">View</span>
        <span className="px-2 py-0.5">History</span>
        <span className="px-2 py-0.5">Bookmarks</span>
      </div>
      <div className="ms-16 me-6 mt-1 mb-5 flex flex-col gap-0.5 rounded-surface border border-popover-edge bg-popover p-1.5 text-xs text-muted-foreground shadow-material">
        <MenuItem icon={<ArrowUp />}>Share</MenuItem>
        <MenuItem icon={<Download />}>Add to Dock…</MenuItem>
        <span className="mx-2.5 my-1 border-t border-divider" />
        <MenuItem icon={<Download />}>Import Browsing Data from File or Folder…</MenuItem>
        <MenuItem icon={<ArrowUp />} picked>
          Export Browsing Data to File…
        </MenuItem>
        <span className="mx-2.5 my-1 border-t border-divider" />
        <MenuItem icon={<Download />} more>
          Import From Browser
        </MenuItem>
      </div>
    </div>
  );
}
