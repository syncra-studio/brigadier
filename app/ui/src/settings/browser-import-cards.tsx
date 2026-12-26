// Card-based browser picker shared by Onboarding and Settings › Browser:
// large icon cards sorted by default browser and last use, pre-selecting the default browser,
// with an "Others +N" card when more than four browsers are installed.
import { useEffect, useState } from "react";

import { iconOf, importedBadge, type ListedSource } from "../browser/imports";
import { cx } from "../components/cx";
import { DialogDescription, DialogHeader, DialogTitle } from "../components/dialog";
import { Check, Globe } from "../icons";

/** A browser's app icon, or a globe in a tile when it has none; `className` gives its size. */
export function BrowserAppIcon({ source, className = "size-12" }: { source: ListedSource; className?: string }) {
  const [icon, setIcon] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    setIcon(null);
    void iconOf(source).then(
      (found) => live && setIcon(found),
      () => live && setIcon(null),
    );
    return () => {
      live = false;
    };
  }, [source]);
  return icon ? (
    <img src={icon} alt="" aria-hidden className={cx("shrink-0 object-contain", className)} />
  ) : (
    <span aria-hidden className={cx("flex shrink-0 items-center justify-center rounded-surface bg-fill-subtle text-quiet-foreground", className)}>
      <Globe className="size-6" />
    </span>
  );
}

/** Every import step's heading: the browser's icon, large and centred, over its title and line. */
export function FlowHeader({ source, title, description }: { source: ListedSource; title: string; description: string }) {
  return (
    <DialogHeader className="items-center pt-2 text-center">
      <BrowserAppIcon source={source} className="mb-3 size-16" />
      <DialogTitle className="text-xl">{title}</DialogTitle>
      <DialogDescription className="max-w-card-narrow text-balance">{description}</DialogDescription>
    </DialogHeader>
  );
}

const MAX_COLLAPSED = 4;

export function BrowserCardGrid({
  sources,
  selectedKey,
  nowMs,
  onSelect,
  onConfirm,
  glass = false,
}: {
  sources: readonly ListedSource[];
  selectedKey: string | null;
  nowMs: number;
  onSelect: (key: string) => void;
  onConfirm?: (source: ListedSource) => void;
  glass?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  // The picked one is always in sight.
  if (!expanded && sources.length > MAX_COLLAPSED && sources.findIndex((source) => source.key === selectedKey) >= MAX_COLLAPSED - 1) setExpanded(true);
  const overflow = !expanded && sources.length > MAX_COLLAPSED;
  const visible = overflow ? sources.slice(0, MAX_COLLAPSED - 1) : sources;
  const hiddenCount = sources.length - visible.length;

  return (
    <div
      role="radiogroup"
      aria-label="Installed browsers"
      data-slot="browser-card-grid"
      className={cx(
        "grid gap-3",
        visible.length + (overflow ? 1 : 0) <= 3 ? "grid-cols-3" : "grid-cols-4",
      )}
    >
      {visible.map((source) => {
        const selected = source.key === selectedKey;
        const subtitle = source.isDefault ? "Your default browser" : source.profiles.length > 1 ? `${source.profiles.length} profiles` : null;
        // What stops an import comes first; else when it last came over.
        const attention =
          source.state === "running" ? "Quit to import" : source.state === "needsFullDiskAccess" && !source.supportsZip ? "Needs Full Disk Access" : null;
        return (
          <button
            key={source.key}
            type="button"
            role="radio"
            aria-checked={selected}
            data-browser-card={source.key}
            data-selected={selected || undefined}
            onClick={() => onSelect(source.key)}
            onDoubleClick={() => onConfirm?.(source)}
            className={cx(
              "relative flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 border px-4 py-6 text-center text-foreground transition-colors focus-visible:focus-ring",
              glass ? "rounded-menu" : "rounded-settings",
              selected
                ? glass
                  ? "border-drop-edge bg-fill-hover"
                  : "border-ring bg-picked ring-1 ring-ring"
                : glass
                  ? "border-border bg-fill-subtle hover:border-input hover:bg-fill"
                  : "border-border bg-card hover:border-input hover:bg-setup-card-hover",
            )}
          >
            {selected && (
              <span
                aria-hidden
                className={cx(
                  "absolute top-2.5 end-2.5 flex size-5 items-center justify-center rounded-capsule",
                  glass ? "bg-primary text-primary-fg" : "bg-toggle-on text-primary",
                )}
              >
                <Check className="size-3" />
              </span>
            )}
            <BrowserAppIcon source={source} />
            <div className="flex min-w-0 max-w-full flex-col items-center gap-1">
              <span className="max-w-full truncate text-label font-medium">{source.name}</span>
              {subtitle && <span className="max-w-full truncate text-xs text-quiet-foreground">{subtitle}</span>}
              {attention ? (
                <span className="max-w-full truncate text-xs text-warning">{attention}</span>
              ) : (
                source.record && (
                  <span className="flex max-w-full items-center gap-1 text-xs text-success">
                    <Check aria-hidden className="size-3 shrink-0" />
                    <span className="truncate">{importedBadge(source.record, nowMs)}</span>
                  </span>
                )
              )}
            </div>
          </button>
        );
      })}
      {overflow && (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className={cx(
            "flex min-h-40 cursor-pointer flex-col items-center justify-center gap-3 border border-border px-4 py-6 text-center text-muted-foreground transition-colors hover:border-input hover:text-foreground focus-visible:focus-ring",
            glass ? "rounded-menu bg-fill-subtle hover:bg-fill" : "rounded-settings bg-card hover:bg-setup-card-hover",
          )}
        >
          <span className="flex size-12 items-center justify-center rounded-surface bg-fill-subtle text-sm font-medium">
            +{hiddenCount}
          </span>
          <span className="text-label font-medium">Others</span>
        </button>
      )}
    </div>
  );
}
