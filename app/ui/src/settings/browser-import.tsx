import { type ReactNode, useCallback, useEffect, useState } from "react";

import {
  type ListedSource,
  type RowTone,
  importedBadge,
  importSources,
  lastImportSources,
  rowView,
} from "../browser/imports";
import { useProfiles } from "../browser/profiles";
import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { SettingsCard } from "../components/settings-card";
import { showToast } from "../components/toast";
import { Check, Reload } from "../icons";
import { errorText } from "../onboarding/api";
import { BrowserAppIcon, BrowserCardGrid } from "./browser-import-cards";
import { BrowserImportFlowDialog } from "./browser-import-flow";
import { SettingsPage, SettingsSection } from "./parts";

/** The Import Browser Data page's rows, for the page and for Settings search. */
export const BROWSER_IMPORT_ROWS = {
  import: {
    label: "Import from your browser",
    // Off the Mac only the Chromium & Firefox catalogs are searched (browser-data's discover_layout).
    description:
      window.brigadier?.platform === "darwin"
        ? "Bring sign-ins, passwords, history and bookmarks from Safari, Chrome, Arc, Dia, Brave, Edge, Firefox and other browsers"
        : "Bring sign-ins, passwords, history and bookmarks from Chrome, Brave, Edge, Firefox and other browsers",
  },
} as const;

const SECTION_DESCRIPTION =
  "Bring your profiles from another browser on this computer. Each one becomes its own profile here, so previews and agent tabs open already signed in — no need to quit your browser on macOS.";

const DOT: Record<RowTone, string> = { ready: "bg-success", attention: "bg-warning", idle: "border border-quiet-foreground" };

function BrowserStatus({ tone, status }: { tone: RowTone; status: string }) {
  return (
    <span data-slot="import-status" className={cx("inline-flex shrink-0 items-center gap-1.5", tone === "attention" && "text-warning")}>
      <span aria-hidden className={cx("size-1.5 shrink-0 rounded-capsule", DOT[tone])} />
      {status}
    </span>
  );
}

/** The picked card's details and its one action, under the cards. */
function SelectedBrowser({
  source,
  nowMs,
  checking,
  alreadyIn,
  skipped,
  onAction,
}: {
  source: ListedSource;
  nowMs: number;
  checking: boolean;
  alreadyIn?: string;
  skipped?: string;
  onAction: () => void;
}) {
  const view = rowView(source);
  return (
    <div data-slot="import-row" data-browser={source.key} className="flex items-center gap-3.5 px-4 py-3.5">
      <BrowserAppIcon source={source} className="size-9" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-label font-medium">{source.name}</span>
          {source.isDefault && (
            <Badge variant="secondary" className="font-normal">
              Default
            </Badge>
          )}
          {source.record && (
            <Badge data-slot="import-badge" variant="success" className="font-normal">
              <Check aria-hidden />
              {importedBadge(source.record, nowMs)}
            </Badge>
          )}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-quiet-foreground">
          <BrowserStatus tone={view.tone} status={view.status} />
          {view.details.map((detail) => (
            <span key={detail} data-slot="import-detail" className="min-w-0">
              {detail}
            </span>
          ))}
          {alreadyIn && <span data-slot="import-detail" className="min-w-0">{alreadyIn}</span>}
          {skipped && <span data-slot="import-skipped" className="min-w-0">{skipped}</span>}
        </div>
      </div>
      <Button className="shrink-0" disabled={checking || view.action === "none"} onClick={onAction}>
        {checking && <Reload aria-hidden className="animate-spin motion-reduce:animate-none" />}
        {view.action === "import" || view.action === "none" ? `Import from ${source.name}` : view.label}
      </Button>
    </div>
  );
}

function ImportStatusLine({ error = false, children }: { error?: boolean; children: ReactNode }) {
  return <p className={cx(error ? "text-destructive" : "text-quiet-foreground", "px-1 text-sm")}>{children}</p>;
}

function ListingCards() {
  return (
    <div role="status" aria-label="Looking for browsers" data-slot="import-listing" className="grid grid-cols-3 gap-3">
      {[0, 1, 2].map((card) => (
        <div key={card} aria-hidden className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-settings border border-border bg-card px-4 py-6">
          <span className="size-12 rounded-surface bg-fill-subtle" />
          <span className="w-fit rounded-sm bg-fill-subtle text-label text-transparent select-none">Browser name</span>
        </div>
      ))}
    </div>
  );
}

type List = { status: "loading" } | { status: "ready"; sources: ListedSource[]; atMs: number } | { status: "error"; message: string };
type ActiveFlow = { source: ListedSource; initialStep: "confirm" | "fullDiskAccess" | "blocked" } | null;

/**
 * Settings › Import Browser Data: browser cards sorted by default browser and last use,
 * with a stacked confirm → Grant permission / Safari ZIP → live cancelable progress flow.
 */
export function BrowserImportPage() {
  const [list, setList] = useState<List>(() => {
    const last = lastImportSources();
    return last ? { status: "ready", ...last } : { status: "loading" };
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => lastImportSources()?.sources[0]?.key ?? null);
  const [active, setActive] = useState<ActiveFlow>(null);
  const [checking, setChecking] = useState<string | null>(null);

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
  useEffect(() => void fetchList(), [fetchList]);
  const load = () => {
    setList((current) => (current.status === "ready" ? current : { status: "loading" }));
    return fetchList();
  };

  const openFor = (source: ListedSource) => {
    const view = rowView(source);
    if (view.action === "recheck") {
      setChecking(source.key);
      void load().then((sources) => {
        setChecking(null);
        const fresh = sources?.find((each) => each.key === source.key);
        if (fresh && fresh.state === source.state) showToast(`${fresh.name}: ${rowView(fresh).status}`);
        else if (fresh) setActive({ source: fresh, initialStep: "confirm" });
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
  };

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

  const selectedSource = list.status === "ready" ? list.sources.find((s) => s.key === selectedKey) ?? list.sources[0] ?? null : null;

  return (
    <SettingsPage title="Import Browser Data">
      <SettingsSection
        title="Choose a browser"
        description={SECTION_DESCRIPTION}
        actions={
          <Button variant="soft" size="sm" disabled={list.status === "loading" || checking !== null} onClick={lookAgain}>
            <Reload aria-hidden className={checking === "all" ? "animate-spin motion-reduce:animate-none" : undefined} />
            Refresh
          </Button>
        }
      >
        <div data-setting={BROWSER_IMPORT_ROWS.import.label} className="flex flex-col gap-4">
          {list.status === "loading" ? (
            <ListingCards />
          ) : list.status === "error" ? (
            <ImportStatusLine error>{list.message}</ImportStatusLine>
          ) : list.sources.length === 0 ? (
            <ImportStatusLine>No supported browsers were found on this machine.</ImportStatusLine>
          ) : (
            <>
              <BrowserCardGrid
                sources={list.sources}
                selectedKey={selectedSource?.key ?? null}
                nowMs={list.atMs}
                onSelect={setSelectedKey}
                onConfirm={openFor}
              />
              {selectedSource && (
                <SettingsCard>
                  <SelectedBrowser
                    source={selectedSource}
                    nowMs={list.atMs}
                    checking={checking === selectedSource.key || checking === "all"}
                    alreadyIn={already(selectedSource)}
                    skipped={emptyLine(selectedSource)}
                    onAction={() => openFor(selectedSource)}
                  />
                </SettingsCard>
              )}
            </>
          )}
        </div>
      </SettingsSection>

      <BrowserImportFlowDialog
        source={active?.source ?? null}
        initialStep={active?.initialStep ?? "confirm"}
        onClose={() => setActive(null)}
        onRefresh={load}
      />
    </SettingsPage>
  );
}

function emptyLine(source: ListedSource): string | undefined {
  const names = source.emptyProfiles;
  if (names.length === 0) return undefined;
  return `Skipped ${new Intl.ListFormat("en", { type: "conjunction" }).format(names)}: nothing to bring`;
}
