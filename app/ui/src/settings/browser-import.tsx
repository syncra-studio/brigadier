import { useCallback, useEffect, useRef, useState } from "react";

import { type ListedSource, type RowTone, importSources, lastImportSources, rowView } from "../browser/imports";
import { setPrImportReturn } from "../browser/pr-access";
import { useProfiles } from "../browser/profiles";
import { cx } from "../components/cx";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../components/dialog";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { Skeleton } from "../components/skeleton";
import { StateDot } from "../components/state-dot";
import { showToast } from "../components/toast";
import { Globe, Reload } from "../icons";
import { errorText } from "../onboarding/api";
import { BrowserCardGrid } from "./browser-import-cards";
import { BrowserImportFlowDialog } from "./browser-import-flow";
import { enterPressesPrimary, Primary } from "./vault-modals";

/** Import from another browser's row, for Settings search: it opens the dialog over Settings › Browser. */
export const BROWSER_IMPORT_ROWS = {
  import: {
    label: "Import from another browser",
    // Off the Mac only the Chromium & Firefox catalogs are searched (browser-data's discover_layout).
    description:
      window.brigadier?.platform === "darwin"
        ? "Bring sign-ins, passwords, history and bookmarks from Safari, Chrome, Arc, Brave, Edge, Firefox and other browsers"
        : "Bring sign-ins, passwords, history and bookmarks from Chrome, Brave, Edge, Firefox and other browsers",
    section: "Profiles",
    detail: "import",
  },
} as const;

const DESCRIPTION = "Each browser profile becomes its own profile here, with its sign-ins, passwords, history and bookmarks, so previews and agent tabs open already signed in.";

function BrowserStatus({ tone, status }: { tone: RowTone; status: string }) {
  return (
    <span data-slot="import-status" className={cx("inline-flex shrink-0 items-center gap-1.5", tone === "attention" && "text-warning")}>
      <StateDot tone={tone === "ready" ? "ready" : tone === "attention" ? "needs" : "off"} />
      {status}
    </span>
  );
}

/** The picked card's details, under the cards. */
function SelectedLine({ source, alreadyIn, skipped }: { source: ListedSource; alreadyIn?: string; skipped?: string }) {
  const view = rowView(source);
  return (
    <div data-slot="import-row" data-browser={source.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-1 text-xs text-quiet-foreground">
      <BrowserStatus tone={view.tone} status={view.status} />
      {!alreadyIn && view.details.map((detail) => (
        <span key={detail} data-slot="import-detail" className="min-w-0">
          {detail}
        </span>
      ))}
      {alreadyIn && <span data-slot="import-detail" className="min-w-0">{alreadyIn}</span>}
      {skipped && <span data-slot="import-skipped" className="min-w-0">{skipped}</span>}
    </div>
  );
}

/** Three cards' outlines while the browsers are looked for. */
function ListingCards() {
  return (
    <div role="status" aria-label="Looking for browsers" data-slot="import-listing" className="grid grid-cols-3 gap-3">
      {[0, 1, 2].map((card) => (
        <Skeleton key={card} className="min-h-40 rounded-menu" />
      ))}
    </div>
  );
}

type List = { status: "loading" } | { status: "ready"; sources: ListedSource[]; atMs: number } | { status: "error"; message: string };
type ActiveFlow = { source: ListedSource; initialStep: "confirm" | "fullDiskAccess" | "blocked" } | null;

/**
 * Import from another browser, over Settings › Browser: browser cards sorted by default browser and last use; picking
 * one goes on to the stacked confirm → Grant permission / Safari ZIP → live cancelable progress flow.
 */
export function BrowserImportPickerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [list, setList] = useState<List>(() => {
    const last = lastImportSources();
    return last ? { status: "ready", ...last } : { status: "loading" };
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => lastImportSources()?.sources[0]?.key ?? null);
  const [active, setActive] = useState<ActiveFlow>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const [imported, setImported] = useState(false);
  const singleAuto = useRef(false);

  const fetchList = useCallback(
    () =>
      importSources().then(
        (sources) => {
          setList({ status: "ready", sources, atMs: Date.now() });
          setSelectedKey((cur) => (cur && sources.some((s) => s.key === cur) ? cur : (sources[0]?.key ?? null)));
          return sources;
        },
        (cause: unknown) => {
          setList({ status: "error", message: errorText(cause) || "Could not check the installed browsers." });
          return null;
        },
      ),
    [],
  );
  useEffect(() => void (open && fetchList()), [open, fetchList]);
  const load = () => {
    setList((current) => (current.status === "ready" ? current : { status: "loading" }));
    return fetchList();
  };

  const openFor = useCallback((source: ListedSource) => {
    const view = rowView(source);
    if (view.action === "recheck") {
      setChecking(source.key);
      void load().then((sources) => {
        setChecking(null);
        const fresh = sources?.find((each) => each.key === source.key);
        if (fresh && fresh.state === source.state) showToast(`${fresh.name}: ${rowView(fresh).status}`);
        else if (fresh) openFor(fresh);
      });
      return;
    }
    if (view.action === "grant") {
      setActive({ source, initialStep: "fullDiskAccess" });
      return;
    }
    if (source.profiles.length === 0 && !source.supportsZip) {
      setActive({ source, initialStep: "blocked" });
      return;
    }
    setActive({ source, initialStep: "confirm" });
  }, []);

  // Only one browser is installed: go straight into its import flow instead of showing a one-choice picker.
  useEffect(() => {
    if (!open) {
      singleAuto.current = false;
      return;
    }
    if (active || singleAuto.current || list.status !== "ready" || list.sources.length !== 1) return;
    const only = list.sources[0]!;
    const v = rowView(only);
    if (v.action === "recheck" || v.action === "none") return;
    singleAuto.current = true;
    openFor(only);
  }, [open, active, list, openFor]);

  const lookAgain = () => {
    setChecking("all");
    void load().then(() => setChecking(null));
  };

  const profiles = useProfiles();
  const already = (source: ListedSource) => {
    const ids = Object.entries(source.imports)
      .filter(([from]) => from.startsWith(`${source.key}/`))
      .map(([, place]) => place?.into);
    const names = profiles.filter((profile) => ids.includes(profile.id)).map((profile) => profile.name);
    if (names.length === 0) return undefined;
    return `${new Intl.ListFormat("en", { type: "conjunction" }).format(names)} already in Brigadier`;
  };

  const selected = list.status === "ready" ? (list.sources.find((s) => s.key === selectedKey) ?? list.sources[0] ?? null) : null;
  const view = selected ? rowView(selected) : null;
  const busy = checking === "all" || checking === selected?.key;

  const closePicker = () => {
    setPrImportReturn(null);
    onOpenChange(false);
  };

  return (
    <>
      <Dialog open={open && active === null} onOpenChange={(next) => !next && closePicker()}>
        <DialogContent frame="max-w-onboarding gap-6 p-6" showCloseButton={false} {...enterPressesPrimary("import-picker")}>
          <DialogHeader className="flex-row items-start gap-4">
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <DialogTitle className="text-xl">Import from another browser</DialogTitle>
              <DialogDescription className="text-balance">{DESCRIPTION}</DialogDescription>
            </div>
            <TooltipIconButton tooltip="Look again" disabled={list.status === "loading" || checking !== null} onClick={lookAgain}>
              <Reload aria-hidden className={checking === "all" ? "animate-spin motion-reduce:animate-none" : undefined} />
            </TooltipIconButton>
          </DialogHeader>
          {list.status === "loading" ? (
            <ListingCards />
          ) : list.status === "error" ? (
            <ErrorLine error={list.message} size="sm" className="px-1" />
          ) : list.sources.length === 0 ? (
            <EmptyState variant="centered" icon={Globe} title="Nothing to import yet" detail="No browser here has anything to bring over. Use one and look again, or import a password manager's file in Settings › Brigadier Vault." />
          ) : (
            <div className="flex flex-col gap-3">
              <BrowserCardGrid glass sources={list.sources} selectedKey={selected?.key ?? null} nowMs={list.atMs} onSelect={setSelectedKey} onConfirm={openFor} />
              {selected && <SelectedLine source={selected} alreadyIn={already(selected)} skipped={emptyLine(selected)} />}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={closePicker}>
              Cancel
            </Button>
            {(list.status === "error" || (list.status === "ready" && !selected)) && (
              <Primary disabled={checking !== null} onClick={lookAgain}>
                {list.status === "error" ? "Try again" : "Look again"}
              </Primary>
            )}
            {selected && view && (
              <Primary disabled={busy || view.action === "none"} onClick={() => openFor(selected)}>
                {busy && <Reload aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {view.action === "import" || view.action === "none" ? `Import from ${selected.name}` : view.label}
              </Primary>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BrowserImportFlowDialog
        source={active?.source ?? null}
        initialStep={active?.initialStep ?? "confirm"}
        onClose={() => {
          setActive(null);
          // Done once something came over, or when we skipped a one-browser picker; otherwise back to the browsers.
          if (imported || singleAuto.current) closePicker();
          setImported(false);
        }}
        onComplete={() => setImported(true)}
        onRefresh={load}
      />
    </>
  );
}

function emptyLine(source: ListedSource): string | undefined {
  const names = source.emptyProfiles;
  if (names.length === 0) return undefined;
  return `Skipped ${new Intl.ListFormat("en", { type: "conjunction" }).format(names)}: nothing to bring`;
}
