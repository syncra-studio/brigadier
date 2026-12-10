import { useEffect, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { RowText, SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Globe, Plugin, Shuffle } from "../icons";
import { Sparkle } from "../icons/thread";
import { ModMark } from "../settings/plugins-integrations";
import type { ModItem, ModsPageData } from "../../../shared/mods";
import { errorText, run, setProfile } from "./api";
import { StepFooter, StepHeader } from "./parts";

const BUILT_IN = [
  {
    icon: Shuffle,
    tone: "bg-group-teal",
    title: "Parallel workers & cross-model review",
    line: "Split work across any connected provider and have a second model review the diff.",
  },
  {
    icon: Sparkle,
    tone: "bg-group-purple",
    title: "Quick UI mockups",
    line: "Type /mockup to compare fast HTML or image options right in chat, then build the one you like.",
  },
  {
    icon: Globe,
    tone: "bg-group-cyan",
    title: "Built-in browser, skills & MCPs",
    line: "Agents browse live pages and share one library of skills and MCP servers across every CLI.",
  },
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
          <div className="flex flex-col gap-2">
            <span className="flex items-center gap-1.5 px-1 text-xs font-medium text-quiet-foreground">
              <Plugin aria-hidden className="size-icon-xs" />
              Optional integrations
            </span>
            <SettingsCard>
              {catalog.map((mod) => {
                const pct = mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0;
                const active = busy === mod.id;
                return (
                  <div key={mod.id} className="flex items-center gap-3 px-4 py-3">
                    <ModMark mod={mod} />
                    <RowText title={mod.name} line={mod.line} />
                    {mod.status === "downloading" ? (
                      <Badge variant="secondary">Downloading {pct}%</Badge>
                    ) : mod.installed ? (
                      <Switch aria-label={mod.name} checked={mod.on} disabled={offline || active} onCheckedChange={(on) => toggle(mod, on)} />
                    ) : (
                      <Button variant="soft" size="sm" disabled={offline || active} onClick={() => install(mod)}>
                        Install
                      </Button>
                    )}
                  </div>
                );
              })}
            </SettingsCard>
          </div>
          <div className="flex flex-col gap-2">
            <span className="px-1 text-xs font-medium text-quiet-foreground">Ready out of the box</span>
            <SettingsCard>
              {BUILT_IN.map(({ icon: Icon, tone, title, line }) => (
                <div key={title} className="flex items-center gap-3 px-4 py-3">
                  <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-control text-chat-title", tone)}>
                    <Icon aria-hidden className="size-4.5" />
                  </span>
                  <RowText title={title} line={line} />
                  <Badge variant="secondary">Built in</Badge>
                </div>
              ))}
            </SettingsCard>
          </div>
          <ErrorLine error={error} />
        </div>
      </div>
      <StepFooter onBack={onBack} count={hint} primary={{ label: "Get started", onClick: finish, disabled: offline, busy: finishing }} />
    </div>
  );
}
