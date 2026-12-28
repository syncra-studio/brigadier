// Onboarding browser-import step: detects installed browsers sorted by default + last use,
// pre-selects the default browser, says so if no browser has anything to import, and reuses the shared
// stacked import flow (confirm → Grant permission / Safari ZIP → live cancelable progress), with a password
// manager's export as the way in for those whose logins live there.
import { useCallback, useEffect, useState } from "react";

import { importSources, lastImportSources, type ListedSource, rowView } from "../browser/imports";
import { Button } from "../components/button";
import { EmptyState } from "../components/empty-state";
import { ErrorLine } from "../components/error-line";
import { Skeleton } from "../components/skeleton";
import { StateDot } from "../components/state-dot";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { CheckCircle, Globe } from "../icons";
import { errorText } from "../onboarding/api";
import { BrowserCardGrid } from "../settings/browser-import-cards";
import { BrowserImportFlowDialog } from "../settings/browser-import-flow";
import { ImportCredentialsDialog } from "../settings/vault-guide";
import { PILL, StepFooter, StepHeader } from "./parts";

type State =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; sources: ListedSource[]; atMs: number };

type ActiveFlow = { source: ListedSource; initialStep: "confirm" | "fullDiskAccess" | "blocked" } | null;

function stepFor(source: ListedSource): "confirm" | "fullDiskAccess" | "blocked" {
  const view = rowView(source);
  if (view.action === "grant") return "fullDiskAccess";
  if (view.action === "recheck" || view.action === "none") return "blocked";
  if (source.profiles.length === 0 && !source.supportsZip) return "blocked";
  return "confirm";
}

export function BrowserStep({
  onBack,
  onContinue,
}: {
  onBack: () => void;
  onContinue: () => void;
}) {
  const [state, setState] = useState<State>(() => {
    const cached = lastImportSources();
    return cached ? { status: "ready", ...cached } : { status: "loading" };
  });
  const [selectedKey, setSelectedKey] = useState<string | null>(() => lastImportSources()?.sources[0]?.key ?? null);
  const [active, setActive] = useState<ActiveFlow>(null);
  const [importedKeys, setImportedKeys] = useState<Set<string>>(() => new Set());
  const [fromManager, setFromManager] = useState(false);

  const load = useCallback(
    () =>
      importSources().then(
        (sources) => {
          setState({ status: "ready", sources, atMs: Date.now() });
          setSelectedKey((cur) => (cur && sources.some((s) => s.key === cur) ? cur : (sources[0]?.key ?? null)));
          return sources;
        },
        (cause: unknown) => {
          setState({ status: "error", message: errorText(cause) || "Could not check installed browsers." });
          return null;
        },
      ),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const selected =
    state.status === "ready"
      ? state.sources.find((s) => s.key === selectedKey) ?? state.sources[0] ?? null
      : null;
  const selectedView = selected ? rowView(selected) : null;
  const importedAny = importedKeys.size > 0;
  const selectedAlreadyImported = Boolean(selected && (importedKeys.has(selected.key) || selected.record));

  const openFor = (source: ListedSource) => setActive({ source, initialStep: stepFor(source) });

  const primaryAction = () => {
    if (!selected || (importedAny && selectedAlreadyImported)) {
      onContinue();
      return;
    }
    openFor(selected);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <StepHeader
        title="Import from your browser"
        description="Bring your sign-ins, passwords, history and bookmarks so previews and agents start already signed in."
      />
      <div className="mx-auto flex w-full max-w-onboarding flex-1 flex-col justify-center gap-4 overflow-y-auto px-6 py-8">
        {state.status === "loading" ? (
          <div role="status" aria-label="Looking for browsers" className="grid grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="min-h-40 rounded-menu" />
            ))}
          </div>
        ) : state.status === "error" ? (
          <div className="flex flex-col items-center gap-3 py-6">
            <ErrorLine error={state.message} size="sm" />
            <Button
              size="sm"
              variant="soft"
              onClick={() => {
                setState({ status: "loading" });
                void load();
              }}
            >
              Try again
            </Button>
          </div>
        ) : state.sources.length === 0 ? (
          <EmptyState variant="centered" as="div" icon={Globe} title="Nothing to import yet" detail="No browser here has anything to bring over. You can import later in Settings › Browser." />
        ) : (
          <>
            <BrowserCardGrid
              glass
              sources={state.sources}
              selectedKey={selected?.key ?? null}
              nowMs={state.atMs}
              onSelect={setSelectedKey}
              onConfirm={openFor}
            />
            {selected && selectedView && (
              <p className="flex items-center justify-center gap-2 text-xs text-quiet-foreground">
                <StateDot tone={selectedView.tone === "ready" ? "ready" : selectedView.tone === "attention" ? "needs" : "off"} />
                <span>
                  {selectedView.status}
                  {selectedView.details.length > 0 && ` · ${selectedView.details.join(" · ")}`}
                </span>
              </p>
            )}
            {importedAny && (
              <p className="flex items-center justify-center gap-1.5 text-xs text-success">
                <CheckCircle aria-hidden className="size-icon-sm" />
                <span>Imported — you can import another browser or continue.</span>
              </p>
            )}
          </>
        )}
        <Button variant="ghost" size="sm" className="self-center text-muted-foreground" onClick={() => setFromManager(true)}>
          Or import from a password manager…
        </Button>
      </div>

      <StepFooter
        onBack={onBack}
        count={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant={null} size={null} onClick={onContinue} className={PILL}>
                  <span className="px-3 text-muted-foreground hover:text-foreground">{importedAny ? "Done" : "Skip"}</span>
                </Button>
              }
            />
            <TooltipContent side="top">You can import browser data anytime in Settings › Browser</TooltipContent>
          </Tooltip>
        }
        primary={{
          label: !selected || (importedAny && selectedAlreadyImported) ? "Continue" : selectedView?.action === "grant" ? "Grant access…" : `Import from ${selected.name}`,
          onClick: primaryAction,
          disabled: active !== null || fromManager || state.status !== "ready" || (selectedView?.action === "none" && !importedAny),
        }}
      />

      <BrowserImportFlowDialog
        source={active?.source ?? null}
        initialStep={active?.initialStep ?? "confirm"}
        onClose={() => setActive(null)}
        onRefresh={load}
        onComplete={() => {
          if (active) setImportedKeys((cur) => new Set(cur).add(active.source.key));
        }}
      />
      <ImportCredentialsDialog open={fromManager} onClose={() => setFromManager(false)} onImported={() => setImportedKeys((cur) => new Set(cur).add("manager"))} />
    </div>
  );
}
