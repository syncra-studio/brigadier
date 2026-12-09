import { type ReactNode, useState } from "react";

import { Badge } from "../components/badge";
import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { copyWithToast, CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/menu";
import { ProgressLine } from "../components/progress-line";
import { Radio, RadioGroup } from "../components/radio";
import { RowText, SettingsCard } from "../components/settings-card";
import { Switch } from "../components/switch";
import { Copy, Cursor, DotsHorizontal, Folder, Phone, Plug, Plugin, Plus, Trash } from "../icons";
import { Mic } from "../icons/browser";
import { errorText } from "../onboarding/api";
import { type ModItem, type ModsPageData, modSizeText } from "../../../shared/mods";
import type { Scope } from "../../../shared/plugins";
import { ComputerUsePage } from "./computer-use";
import { ConnectionsPage } from "./connections";
import { SettingsPage, SettingsSection } from "./parts";
import { Category, Pick, PickGrid } from "./plugins-browse";
import { Information } from "./plugins-details";
import { SimulatorsPage } from "./simulators";

export { AddIntegrationDialog } from "./plugins-add-mod";

export type ModActions = {
  install: (id: string, scope?: Scope) => Promise<ModsPageData>;
  add: (draft: { folder?: string; source?: string; scope: Scope }) => Promise<ModsPageData>;
  set: (id: string, change: { on?: boolean; scope?: Scope }) => Promise<ModsPageData>;
  remove: (id: string) => Promise<ModsPageData>;
  reveal: (id: string) => Promise<unknown>;
  pickFolder: () => Promise<string | null>;
};

const MOD_STYLE: Record<string, { icon: typeof Plugin; tone: string }> = {
  voice: { icon: Mic, tone: "bg-group-pink" },
  "computer-use": { icon: Cursor, tone: "bg-group-blue" },
  simulators: { icon: Phone, tone: "bg-group-indigo" },
  connections: { icon: Plug, tone: "bg-group-teal" },
};

export function ModMark({ mod, large = false }: { mod: Pick<ModItem, "id" | "tier">; large?: boolean }) {
  const size = large ? "size-11 rounded-nav" : "size-9 rounded-control";
  const glyph = large ? "size-5.5" : "size-4.5";
  const style = MOD_STYLE[mod.id] ?? { icon: Plugin, tone: "bg-group-orange" };
  const Icon = style.icon;
  return (
    <span data-slot="plugin-mark" className={cx("flex shrink-0 items-center justify-center text-chat-title", style.tone, size)}>
      <Icon aria-hidden className={glyph} />
    </span>
  );
}

function statusBadge(mod: ModItem): ReactNode {
  if (!mod.installed) return null;
  if (mod.status === "downloading") {
    const pct = mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0;
    return (
      <Badge variant="secondary" className="-my-px">
        Downloading {pct}%
      </Badge>
    );
  }
  if (mod.status === "failed") {
    return (
      <Badge variant="destructive" className="-my-px">
        Failed
      </Badge>
    );
  }
  return null;
}

function scopeChip(projects: { id: string; name: string }[], mod: ModItem): string | null {
  if (mod.global) return null;
  if ("all" in mod.scope) return "All projects";
  const names = mod.scope.projects.map((id) => projects.find((project) => project.id === id)?.name ?? id);
  if (names.length === 0) return null;
  return names.length === 1 ? names[0]! : `${names.length} projects`;
}

/** Uninstalled curated integrations at the top of Capabilities › Browse. */
export function IntegrationsBrowseSection({
  mods,
  onOpen,
  onInstall,
}: {
  mods: ModsPageData | null;
  onOpen: (id: string) => void;
  onInstall: (mod: ModItem) => void;
}) {
  const available = (mods?.catalog ?? []).filter((each) => !each.installed);
  if (available.length === 0) return null;
  return (
    <Category title="Integrations">
      <PickGrid>
        {available.map((mod) => (
          <Pick
            key={mod.id}
            mark={<ModMark mod={mod} />}
            name={mod.name}
            line={mod.line}
            onOpen={() => onOpen(mod.id)}
            end={
              <Button variant="ghost" size="icon-md" aria-label={`Install ${mod.name}`} onClick={() => onInstall(mod)}>
                <Plus aria-hidden />
              </Button>
            }
          />
        ))}
      </PickGrid>
    </Category>
  );
}

/** Capabilities › Integrations: installed first-party and external mods. */
export function IntegrationsTab({
  mods,
  onOpen,
  onSwitch,
  onBrowse,
  onAdd,
}: {
  mods: ModsPageData | null;
  onOpen: (id: string) => void;
  onSwitch: (id: string, on: boolean) => void;
  onBrowse: () => void;
  onAdd: () => void;
}) {
  const items = mods?.installed ?? [];
  const projects = mods?.projects ?? [];
  if (items.length === 0) {
    return (
      <SettingsCard data-slot="plugins-empty" split={false} className="items-center gap-2 px-6 py-12 text-center">
        <span className="flex size-11 items-center justify-center rounded-nav bg-fill-subtle">
          <Plugin aria-hidden className="size-5 text-quiet-foreground" />
        </span>
        <span className="pt-2 text-sm font-medium">No integrations installed</span>
        <span className="text-label text-quiet-foreground">Install optional Brigadier capabilities like Voice, Computer Use or Simulators, or add an integration from a folder or GitHub repo.</span>
        <span className="flex items-center gap-3 pt-3">
          <Button size="sm" onClick={onBrowse}>
            Browse
          </Button>
          <Button variant="ghost" size="sm" onClick={onAdd}>
            Add integration
          </Button>
        </span>
      </SettingsCard>
    );
  }
  const firstParty = items.filter((each) => each.tier === "first_party");
  const external = items.filter((each) => each.tier !== "first_party");
  const renderRow = (mod: ModItem) => {
    const chip = scopeChip(projects, mod);
    const size = modSizeText(mod.disk_bytes);
    const line = [chip, mod.line, size].filter(Boolean).join(" · ");
    const badge = statusBadge(mod);
    return (
      <Pick
        key={mod.id}
        dim={!mod.on}
        mark={<ModMark mod={mod} />}
        name={
          badge ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className="truncate">{mod.name}</span>
              {badge}
            </span>
          ) : (
            mod.name
          )
        }
        line={line}
        onOpen={() => onOpen(mod.id)}
        end={<Switch aria-label={mod.name} checked={mod.on} onCheckedChange={(on) => onSwitch(mod.id, on)} />}
      />
    );
  };
  return (
    <div className="flex flex-col gap-9.5">
      {firstParty.length > 0 && (
        <Category title="Brigadier">
          <PickGrid>{firstParty.map(renderRow)}</PickGrid>
        </Category>
      )}
      {external.length > 0 && (
        <Category title="Installed from source">
          <PickGrid>{external.map(renderRow)}</PickGrid>
        </Category>
      )}
    </div>
  );
}

function removeCopy(mod: ModItem): string {
  if (mod.id === "voice") return "Removes the Voice integration and its 549 MB speech model from this computer. You can install it again any time.";
  if (mod.id === "computer-use") return "Turns Computer Use off and removes Brigadier's Computer Use helper from this computer. You can install it again any time.";
  if (mod.id === "simulators") return "Stops booted devices and removes Brigadier's simulator helper, Android CLI and JDK. Your Xcode runtimes and Android SDK stay.";
  if (mod.id === "connections") return "Turns Phone Connections off and removes paired phones and relay settings from this computer. You can install and pair again any time.";
  return `Removes ${mod.name} and all files inside its integration folder. Sessions already running keep it until they end.`;
}

/** Detail page for one integration (`mod:<id>`): status, download progress, native setup sections, scope, remove. */
export function IntegrationDetailsPage({
  mod,
  projects,
  actions,
  onBack,
  onChange,
}: {
  mod: ModItem;
  projects: { id: string; name: string }[];
  actions: ModActions;
  onBack: () => void;
  onChange: (next: ModsPageData) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const some = !mod.global && "projects" in mod.scope ? mod.scope.projects : null;
  const runOp = (work: () => Promise<ModsPageData>, closeAfter = false) => {
    setBusy(true);
    setError(null);
    work()
      .then((next) => {
        onChange(next);
        if (closeAfter) onBack();
      })
      .catch((cause: unknown) => setError(errorText(cause)))
      .finally(() => setBusy(false));
  };
  const info: [string, ReactNode][] = [
    ["Developer", mod.maker || (mod.tier === "first_party" ? "Brigadier" : "External")],
    ["Version", mod.version],
  ];
  const disk = modSizeText(mod.disk_bytes || (mod.id === "voice" ? mod.size : 0));
  if (disk) info.push([mod.installed ? "Disk usage" : "Download size", disk]);
  if (mod.verb) info.push(["Command", <span className="font-mono text-xs">brigadier {mod.verb}</span>]);
  if (mod.skills && mod.skills.length > 0) info.push(["Skills", mod.skills.join(", ")]);
  if (mod.mcp) info.push(["MCP server", `${mod.mcp.name} (${mod.mcp.detail})`]);
  if (mod.path) {
    info.push([
      "Folder",
      <span className="flex min-w-0 items-center gap-2 font-mono text-xs">
        <span className="break-all">{mod.path}</span>
        <CopyButton text={mod.path} size="icon-xs" className="text-muted-foreground" />
      </span>,
    ]);
  }
  const pct = mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0;
  return (
    <>
      <SettingsPage
        title={mod.name}
        description={`By ${mod.maker || "Brigadier"} · ${mod.line}`}
        mark={<ModMark mod={mod} large />}
        actions={
          !mod.installed ? (
            <Button size="sm" disabled={busy} onClick={() => runOp(() => actions.install(mod.id))}>
              Install
            </Button>
          ) : (
            <span className="flex items-center gap-3">
              {statusBadge(mod)}
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-md" aria-label="More" />}>
                  <DotsHorizontal aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {mod.path && (
                    <DropdownMenuItem onClick={() => void actions.reveal(mod.id)}>
                      <Folder aria-hidden />
                      Reveal folder
                    </DropdownMenuItem>
                  )}
                  {mod.path && (
                    <DropdownMenuItem onClick={() => copyWithToast(mod.path!, "folder path")}>
                      <Copy aria-hidden />
                      Copy folder path
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem variant="destructive" disabled={mod.status === "downloading"} onClick={() => setRemoving(true)}>
                    <Trash aria-hidden />
                    Remove
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Switch aria-label={mod.name} checked={mod.on} disabled={busy} onCheckedChange={(on) => runOp(() => actions.set(mod.id, { on }))} />
            </span>
          )
        }
      >
        {mod.about && <p className="text-label">{mod.about}</p>}
        {mod.id !== "computer-use" && mod.status === "downloading" && mod.size && (
          <SettingsCard>
            <div className="px-4 py-3">
              <ProgressLine title={`Downloading ${mod.name}`} done={mod.done ?? 0} total={mod.size} meta={`${pct}% · ${modSizeText(mod.done)} of ${modSizeText(mod.size)}`} />
            </div>
          </SettingsCard>
        )}
        {(mod.status === "failed" || error) && (
          <div className="flex items-center gap-3">
            <ErrorLine error={error ?? mod.error ?? "Install failed."} className="min-w-0 flex-1" />
            {mod.status === "failed" && (
              <Button variant="soft" size="sm" disabled={busy} onClick={() => runOp(() => actions.install(mod.id))}>
                Retry
              </Button>
            )}
          </div>
        )}
        {mod.installed && mod.id === "computer-use" && <ComputerUsePage embedded on={mod.on} />}
        {mod.installed && mod.id === "simulators" && <SimulatorsPage embedded />}
        {mod.installed && mod.id === "connections" && <ConnectionsPage embedded enabled={mod.on} />}
        {mod.installed && !mod.global && (
          <SettingsSection title="Projects" description="Where it's on. New sessions pick up changes." setting="Projects">
            <RadioGroup
              aria-label="Where it's on"
              value={some ? "some" : "all"}
              onValueChange={(next) =>
                runOp(() =>
                  actions.set(mod.id, {
                    scope: next === "all" ? { all: true } : { projects: projects.map((project) => project.id) },
                  }),
                )
              }
            >
              <SettingsCard>
                <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                  <Radio value="all" className="mt-0.5" />
                  <RowText title="All projects" line="On in every project, and in new ones you add." />
                </label>
                <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                  <Radio value="some" disabled={projects.length === 0} className="mt-0.5" />
                  <RowText title="Only some projects" line="On only in the projects you pick." />
                </label>
              </SettingsCard>
            </RadioGroup>
            {some && projects.length > 0 && (
              <SettingsCard>
                {projects.map((project) => {
                  const on = some.includes(project.id);
                  return (
                    <div key={project.id} className="flex items-center gap-3 px-4 py-3">
                      <Folder aria-hidden className="size-icon-md shrink-0 text-quiet-foreground" />
                      <RowText title={project.name} />
                      <Switch
                        aria-label={project.name}
                        checked={on}
                        disabled={busy || (on && some.length === 1)}
                        onCheckedChange={(next) =>
                          runOp(() =>
                            actions.set(mod.id, {
                              scope: { projects: next ? [...some, project.id] : some.filter((id) => id !== project.id) },
                            }),
                          )
                        }
                      />
                    </div>
                  );
                })}
              </SettingsCard>
            )}
          </SettingsSection>
        )}
        <Information rows={info} />
      </SettingsPage>
      <ConfirmDialog
        open={removing}
        onOpenChange={setRemoving}
        title={`Remove ${mod.name}?`}
        description={removeCopy(mod)}
        confirm="Remove"
        destructive
        busy={busy}
        onConfirm={() => {
          setRemoving(false);
          runOp(() => actions.remove(mod.id), true);
        }}
      />
    </>
  );
}
