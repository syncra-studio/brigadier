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
import { Copy, DotsHorizontal, Download, Folder, Pin, PinFilled, Spinner, Trash } from "../icons";
import { TooltipIconButton } from "../components/icon-button";
import { togglePin, usePins } from "../sidebar/pin-store";
import { findPin, PIN_WORDS, type Place } from "../../../shared/pins";
import { errorText } from "../onboarding/api";
import { type ModItem, type ModsPageData, modSizeText } from "../../../shared/mods";
import type { Scope } from "../../../shared/plugins";
import { ComputerUsePage } from "./computer-use";
import { ConnectionsPage } from "./connections";
import { SettingsPage, SettingsSection } from "./parts";
import { Information } from "./plugins-details";
import { modStyle } from "./plugins-nav";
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

export function ModMark({ mod, large = false }: { mod: Pick<ModItem, "id" | "tier">; large?: boolean }) {
  const size = large ? "size-14 rounded-settings" : "size-9 rounded-control";
  const glyph = large ? "size-7" : "size-4.5";
  const style = modStyle(mod.id);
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

function removeCopy(mod: ModItem): string {
  if (mod.id === "mockups") return "Turns Mockups off: boards stop showing and agents stop drawing them. You can turn it on again any time.";
  if (mod.id === "voice") return "Removes the Voice extension and its 549 MB speech model from this computer. You can install it again any time.";
  if (mod.id === "computer-use") return "Turns Computer Use off and removes Brigadier's Computer Use helper from this computer. You can install it again any time.";
  if (mod.id === "simulators")
    return window.brigadier?.platform === "darwin"
      ? "Stops running devices and removes Brigadier's simulator helper, Android CLI and JDK. Xcode, its iOS versions and your Android SDK stay."
      : "Stops running devices and removes Brigadier's Android CLI and JDK. Your Android SDK stays.";
  if (mod.id === "connections") return "Turns Phone Connections off and removes paired phones and relay settings from this computer. You can install and pair again any time.";
  return `Removes ${mod.name} and all files inside its extension folder. Chats already running keep it until they end.`;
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
  const pinPlace = { kind: "settings", route: `plugins/${encodeURIComponent(`mod:${mod.id}`)}`, label: mod.name } as const;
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
        hero
        description={
          <span className="flex flex-col gap-1.5">
            {`By ${mod.maker || "Brigadier"} · ${mod.line}`}
            <span className="flex items-center gap-2 font-medium text-foreground">
              <span className={cx("size-1.5 rounded-full", mod.installed && mod.on ? "bg-success" : "bg-quiet-foreground")} />
              {!mod.installed ? "Not installed" : mod.on ? "On" : "Off"}
            </span>
          </span>
        }
        mark={<ModMark mod={mod} large />}
        actions={
          !mod.installed ? (
            <span className="flex items-center gap-3">
              <PinButton place={pinPlace} />
              <Button size="sm" disabled={busy} onClick={() => runOp(() => actions.install(mod.id))}>
                {busy ? <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" /> : <Download aria-hidden />}
                {busy ? "Installing…" : mod.size ? `Install · ${modSizeText(mod.size)}` : "Install"}
              </Button>
            </span>
          ) : (
            <span className="flex items-center gap-3">
              {statusBadge(mod)}
              <PinButton place={pinPlace} />
              <DropdownMenu>
                <DropdownMenuTrigger render={<Button variant="ghost" size="icon-md" aria-label="More" />}>
                  <DotsHorizontal aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {mod.path && (
                    <DropdownMenuItem onClick={() => void actions.reveal(mod.id).catch((cause: unknown) => setError(errorText(cause)))}>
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
                {busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
                {busy ? "Retrying…" : "Retry"}
              </Button>
            )}
          </div>
        )}
        {mod.installed && mod.id === "computer-use" && <ComputerUsePage embedded on={mod.on} />}
        {mod.id === "simulators" && <SimulatorsPage embedded before={!mod.installed} />}
        {mod.installed && mod.id === "connections" && <ConnectionsPage embedded enabled={mod.on} />}
        {mod.installed && !mod.global && (
          <SettingsSection title="Projects" description="Where it's on. New chats pick up changes." setting="Projects">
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
        <Information rows={info} title={window.brigadier?.platform === "darwin" ? "On this Mac" : "On this computer"} card />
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
          setBusy(true);
          setError(null);
          actions
            .remove(mod.id)
            .then((next) => {
              setRemoving(false);
              onChange(next);
              onBack();
            })
            .catch((cause: unknown) => {
              setRemoving(false);
              setError(errorText(cause));
            })
            .finally(() => setBusy(false));
        }}
      />
    </>
  );
}

/** The page's own Add to favorites, as its row's menu offers it. */
function PinButton({ place }: { place: Place }) {
  const pinned = findPin(usePins(), place);
  return (
    <TooltipIconButton tooltip={pinned ? PIN_WORDS.removeFromFavorites : PIN_WORDS.addToFavorites} pressed={!!pinned} onClick={() => togglePin(place)}>
      {pinned ? <PinFilled aria-hidden /> : <Pin aria-hidden />}
    </TooltipIconButton>
  );
}
