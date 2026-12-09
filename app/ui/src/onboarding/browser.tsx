// Onboarding browser-import step: detects installed browsers sorted by default + last use,
// pre-selects the default browser, auto-skips if no browsers are found, and reuses the shared
// stacked import flow (confirm → Grant permission / Safari ZIP → live cancelable progress).
import { useCallback, useEffect, useState } from "react";

import { importSources, lastImportSources, type ListedSource } from "../browser/imports";
import { Button } from "../components/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "../components/tooltip";
import { CheckCircle } from "../icons";
import { BrowserCardGrid } from "../settings/browser-import-cards";
import { BrowserImportFlowDialog } from "../settings/browser-import-flow";
import { PILL, StepFooter, StepHeader } from "./parts";

type State =
  | { status: "loading" }
  | { status: "ready"; sources: ListedSource[]; atMs: number };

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
  const [active, setActive] = useState<ListedSource | null>(null);
  const [importedAny, setImportedAny] = useState(false);

  const load = useCallback(
    () =>
      importSources().then(
        (sources) => {
          setState({ status: "ready", sources, atMs: Date.now() });
          setSelectedKey((cur) => (cur && sources.some((s) => s.key === cur) ? cur : (sources[0]?.key ?? null)));
          return sources;
        },
        () => {
          setState({ status: "ready", sources: [], atMs: Date.now() });
          return null;
        },
      ),
    [],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Auto-skip cleanly if no supported browsers are installed on this machine.
  useEffect(() => {
    if (state.status === "ready" && state.sources.length === 0) {
      onContinue();
    }
  }, [state, onContinue]);

  const selected =
    state.status === "ready"
      ? state.sources.find((s) => s.key === selectedKey) ?? state.sources[0] ?? null
      : null;

  const primaryAction = () => {
    if (importedAny || !selected) {
      onContinue();
      return;
    }
    setActive(selected);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <StepHeader
        title="Import from your browser"
        description="Bring your sign-ins, passwords, history and bookmarks so previews and agents start already signed in."
      />
      <div className="mx-auto flex w-full max-w-onboarding flex-1 flex-col justify-center gap-4 overflow-y-auto px-6 py-8">
        {state.status === "loading" ? (
          <div className="grid grid-cols-3 gap-3">
            {[0, 1, 2].map((i) => (
              <div key={i} aria-hidden className="flex min-h-40 flex-col items-center justify-center gap-3 rounded-settings border border-border bg-card px-4 py-6">
                <span className="size-12 rounded-surface bg-fill-subtle" />
                <span className="w-fit rounded-sm bg-fill-subtle text-label text-transparent select-none">Browser</span>
              </div>
            ))}
          </div>
        ) : (
          <>
            <BrowserCardGrid
              sources={state.sources}
              selectedKey={selected?.key ?? null}
              nowMs={state.atMs}
              onSelect={setSelectedKey}
              onConfirm={(source) => setActive(source)}
            />
            {importedAny && (
              <p className="flex items-center justify-center gap-1.5 text-xs text-success">
                <CheckCircle aria-hidden className="size-icon-sm" />
                <span>Browser data imported — you can import another or continue.</span>
              </p>
            )}
          </>
        )}
      </div>

      <StepFooter
        onBack={onBack}
        count={
          <Tooltip>
            <TooltipTrigger
              render={
                <Button variant={null} size={null} onClick={onContinue} className={PILL}>
                  <span className="px-3 text-muted-foreground hover:text-foreground">Skip</span>
                </Button>
              }
            />
            <TooltipContent side="top">You can import browser data anytime in Settings › Import Browser Data</TooltipContent>
          </Tooltip>
        }
        primary={{
          label: importedAny ? "Continue" : selected ? "Next" : "Continue",
          onClick: primaryAction,
          disabled: active !== null || state.status !== "ready",
        }}
      />

      <BrowserImportFlowDialog
        source={active}
        onClose={() => setActive(null)}
        onRefresh={load}
        onComplete={() => setImportedAny(true)}
      />
    </div>
  );
}
