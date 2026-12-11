import { useEffect, useState } from "react";

import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { Switch } from "../components/switch";
import { Cursor, Globe, Link, Phone, Plugin, Shuffle } from "../icons";
import { Mic } from "../icons/browser";
import { Sparkle } from "../icons/thread";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { errorText, run, setProfile } from "./api";
import { PILL, StepFooter, StepHeader } from "./parts";

const GLASS_BUTTON = cx(PILL, "gap-1.5 border border-border bg-fill-subtle px-3 text-foreground enabled:hover:bg-fill");

const MOD_ICON: Record<string, typeof Plugin> = {
  voice: Mic,
  "computer-use": Cursor,
  simulators: Phone,
  connections: Link,
};

const BUILT_IN = [
  { icon: Shuffle, title: "Parallel workers & cross-model review" },
  { icon: Sparkle, title: "Quick UI mockups" },
  { icon: Globe, title: "Built-in browser, skills & MCPs" },
] as const;

/** Onboarding's final step: highlight Brigadier's standout features and let users toggle optional integrations. */
export function CapabilitiesStep({ offline, onBack }: { offline: boolean; onBack: () => void }) {
  const [mods, setMods] = useState<ModsPageData | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (offline) return;
    void run(["mods"]).then((page) => setMods(page as ModsPageData), () => {});
  }, [offline]);

  const downloading = mods?.catalog.some((each) => each.status === "downloading");
  useEffect(() => {
    if (offline || !downloading) return;
    const timer = window.setInterval(() => {
      void run(["mods"]).then((page) => setMods(page as ModsPageData), () => {});
    }, 500);
    return () => window.clearInterval(timer);
  }, [offline, downloading]);

  const install = (mod: ModItem) => {
    setBusy(mod.id);
    setError(null);
    void run(["mods", "install", mod.id])
      .then((page) => {
        setMods(page as ModsPageData);
        window.dispatchEvent(new Event("brigadier:voice-changed"));
      })
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setBusy(null));
  };

  const toggle = (mod: ModItem, on: boolean) => {
    setBusy(mod.id);
    setError(null);
    void run(["mods", "set", mod.id, JSON.stringify({ on })])
      .then((page) => {
        setMods(page as ModsPageData);
        window.dispatchEvent(new Event("brigadier:voice-changed"));
      })
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setBusy(null));
  };

  const finish = () => {
    setFinishing(true);
    setError(null);
    window.location.hash = "";
    void setProfile(["--done"], {}).catch((cause: unknown) => {
      setError(errorText(cause));
      setFinishing(false);
    });
  };

  const catalog = mods?.catalog ?? [];
  const enabledCount = catalog.filter((each) => each.installed && each.on).length;
  const hint = enabledCount > 0 ? `${enabledCount} extension${enabledCount === 1 ? "" : "s"} enabled` : "You can change these any time in Settings › Capabilities";

  return (
    <div className="onboarding-step flex min-h-0 flex-1 flex-col">
      <StepHeader
        title="Supercharge your agents"
        description="Turn on the Brigadier extensions you want now, or explore everything later in Settings › Capabilities."
      />
      <div className="mt-10 flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-6">
        <div className="mx-auto flex w-full max-w-onboarding flex-col gap-6">
          <ul className="onboarding-agent-grid">
            {catalog.map((mod) => {
              const pct = mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0;
              const active = busy === mod.id;
              const Icon = MOD_ICON[mod.id] ?? Plugin;
              const on = mod.installed && mod.on;
              return (
                <li
                  key={mod.id}
                  className={cx(
                    "flex min-h-36 min-w-0 flex-col justify-between gap-4 rounded-menu border p-5 transition-colors",
                    on ? "border-input bg-fill" : "border-border bg-fill-subtle",
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <Icon aria-hidden className="size-7 shrink-0 text-foreground" />
                    {mod.status === "downloading" ? (
                      <span className="inline-flex h-5.5 items-center rounded-full bg-fill px-2.25 text-2xs font-medium text-tool-box-text">
                        Downloading {pct}%
                      </span>
                    ) : mod.installed ? (
                      <Switch
                        aria-label={mod.name}
                        checked={mod.on}
                        disabled={offline || active}
                        onCheckedChange={(next) => toggle(mod, next)}
                      />
                    ) : null}
                  </div>
                  <div className="flex min-w-0 items-end gap-3">
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                      <p className="truncate text-nav-title font-medium text-foreground">{mod.name}</p>
                      <p className="text-xs leading-snug text-foreground opacity-70">{mod.line}</p>
                    </div>
                    {!mod.installed && mod.status !== "downloading" && (
                      <Button variant={null} size={null} className={GLASS_BUTTON} disabled={offline || active} onClick={() => install(mod)}>
                        Install
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-col items-center gap-2.5">
            <span className="text-xs font-medium text-faint-foreground">Ready out of the box</span>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {BUILT_IN.map(({ icon: Icon, title }) => (
                <span
                  key={title}
                  className="inline-flex h-7.5 items-center gap-1.75 rounded-full border border-border bg-fill-subtle px-3 text-xs font-medium text-tool-box-text"
                >
                  <Icon aria-hidden className="size-3.5 shrink-0 text-shell-foreground" />
                  {title}
                </span>
              ))}
            </div>
          </div>
          <ErrorLine error={error} />
        </div>
      </div>
      <StepFooter onBack={onBack} count={hint} primary={{ label: "Get started", onClick: finish, disabled: offline, busy: finishing }} />
    </div>
  );
}
