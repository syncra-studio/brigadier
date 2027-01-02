import { Fragment, type ReactNode, useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { ProgressLine } from "../components/progress-line";
import { Switch } from "../components/switch";
import { ChevronDown, Pin, PinFilled, Spinner, Trash } from "../icons";
import { errorText, run } from "../onboarding/api";
import { togglePin, usePins } from "../sidebar/pin-store";
import { type ModItem, type ModsPageData, modSizeText } from "../../../shared/mods";
import { findPin, PIN_WORDS, type Place } from "../../../shared/pins";
import { ComputerUsePage } from "./computer-use";
import { ConnectionsPage } from "./connections";
import { modStyle } from "./plugins-nav";
import { SimulatorsPage } from "./simulators";

export type ModActions = {
  install: (id: string) => Promise<ModsPageData>;
  set: (id: string, change: { on: boolean }) => Promise<ModsPageData>;
  remove: (id: string) => Promise<ModsPageData>;
  reveal: (id: string) => Promise<unknown>;
};

export function ModMark({ mod, large = false }: { mod: Pick<ModItem, "id">; large?: boolean }) {
  const style = modStyle(mod.id);
  const Icon = style.icon;
  return (
    <span data-slot="plugin-mark" className={cx("flex shrink-0 items-center justify-center text-chat-title", style.tone, large ? "size-14 rounded-settings" : "size-9 rounded-control")}>
      <Icon aria-hidden className={large ? "size-7" : "size-4.5"} />
    </span>
  );
}

function removeCopy(mod: ModItem): string {
  if (mod.id === "mockups") return "Turns Mockups off: boards stop showing and agents stop drawing them. You can turn it on again any time.";
  if (mod.id === "voice") return "Removes Voice and its 549 MB speech model from this computer. You can install it again any time.";
  if (mod.id === "computer-use") return "Turns Computer Use off and removes Brigadier's Computer Use helper from this computer. You can install it again any time.";
  if (mod.id === "simulators")
    return window.brigadier?.platform === "darwin"
      ? "Stops running devices and removes Brigadier's simulator helper, Android CLI and JDK. Xcode, its iOS versions and your Android SDK stay."
      : "Stops running devices and removes Brigadier's Android CLI and JDK. Your Android SDK stays.";
  if (mod.id === "connections") return "Turns Phone Connections off and removes paired phones and relay settings from this computer. You can install and pair again any time.";
  return `Removes ${mod.name} from this computer. You can install it again any time.`;
}

const percent = (mod: ModItem) => (mod.size ? Math.floor(((mod.done ?? 0) / mod.size) * 100) : 0);

/** What comes with Brigadier, in one line of its own: each with its switch, and its settings opened under it. */
export function ModRows({ mods, open, actions, onOpen, onChange }: { mods: ModItem[]; open: string | null; actions: ModActions; onOpen: (id: string) => void; onChange: (next: ModsPageData) => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ModItem | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const work = (mod: ModItem, send: () => Promise<ModsPageData>) => {
    setBusy(mod.id);
    setFailed(null);
    return send()
      .then(onChange, (cause: unknown) => {
        setFailed({ id: mod.id, text: errorText(cause) });
        if (open !== `mod:${mod.id}`) onOpen(`mod:${mod.id}`);
      })
      .finally(() => setBusy(null));
  };
  const end = (mod: ModItem) => {
    if (mod.status === "downloading") return <span className="shrink-0 text-xs text-faint-foreground">{percent(mod)}%</span>;
    if (!mod.installed || mod.status === "failed")
      return (
        <Button variant="soft" size="xs" aria-label={`${mod.installed ? "Try again" : "Get"}: ${mod.name}`} disabled={busy === mod.id} onClick={() => void work(mod, () => actions.install(mod.id))}>
          {busy === mod.id && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {mod.installed ? "Try again" : "Get"}
        </Button>
      );
    return <Switch aria-label={mod.name} checked={mod.on} disabled={busy === mod.id} onCheckedChange={(on) => void work(mod, () => actions.set(mod.id, { on }))} />;
  };
  return (
    <div className="grid grid-flow-row-dense grid-cols-1 @card-one-row:grid-cols-2 @reading:mods-grid">
      {mods.map((mod) => {
        const { icon: Icon, tone } = modStyle(mod.id);
        const at = `mod:${mod.id}`;
        return (
          <Fragment key={mod.id}>
            <div data-row={at} className={cx("flex min-w-0 scroll-mt-24 items-center gap-2.5 rounded-control px-3 py-2", open === at ? "bg-fill" : "hover:bg-fill-subtle")}>
              <button type="button" aria-expanded={open === at} onClick={() => onOpen(at)} className={cx("flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-control text-start focus-visible:focus-ring", !(mod.installed && mod.on) && "opacity-disabled")}>
                <span className={cx("flex size-5 shrink-0 items-center justify-center rounded-sm text-chat-title", tone)}>
                  <Icon aria-hidden className="size-3.5" />
                </span>
                <span className="truncate text-label font-medium">{mod.name}</span>
                <ChevronDown aria-hidden className={cx("size-icon-xs shrink-0 text-faint-foreground transition-all", open === at && "rotate-180")} />
              </button>
              {end(mod)}
            </div>
            {open === at && <ModTray mod={mod} error={failed?.id === mod.id ? failed.text : null} onDownload={() => void work(mod, () => run(["mods"]) as Promise<ModsPageData>)} onReveal={() => void actions.reveal(mod.id).catch((cause: unknown) => setFailed({ id: mod.id, text: errorText(cause) }))} onRemove={() => setRemoving(mod)} />}
          </Fragment>
        );
      })}
      {removing && (
        <ConfirmDialog
          open
          onOpenChange={(next) => !next && setRemoving(null)}
          title={`Remove ${removing.name}?`}
          description={removeCopy(removing)}
          confirm="Remove"
          destructive
          busy={busy === removing.id}
          onConfirm={() => void work(removing, () => actions.remove(removing.id)).then(() => setRemoving(null))}
        />
      )}
    </div>
  );
}

function ModTray({ mod, error, onDownload, onReveal, onRemove }: { mod: ModItem; error: string | null; onDownload: () => void; onReveal: () => void; onRemove: () => void }) {
  const disk = modSizeText(mod.disk_bytes || (mod.id === "voice" ? mod.size : 0));
  const settings: ReactNode =
    mod.id === "simulators" ? <SimulatorsPage embedded before={!mod.installed} onDownload={onDownload} /> : !mod.installed ? null : mod.id === "computer-use" ? <ComputerUsePage embedded on={mod.on} /> : mod.id === "connections" ? <ConnectionsPage embedded enabled={mod.on} /> : null;
  return (
    <div className="tray-in col-span-full my-1.5 flex min-w-0 flex-col gap-5 rounded-settings bg-background p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-prose text-label">{mod.about}</p>
        <span className="flex items-center gap-2 text-xs text-faint-foreground">
          {[`Version ${mod.version}`, disk && (mod.installed ? disk : `${disk} to download`)].filter(Boolean).join(" · ")}
          <PinButton place={{ kind: "settings", route: `plugins/${encodeURIComponent(`mod:${mod.id}`)}`, label: mod.name }} />
        </span>
      </div>
      {mod.id !== "computer-use" && mod.id !== "simulators" && mod.status === "downloading" && mod.size && <ProgressLine title={`Downloading ${mod.name}`} done={mod.done ?? 0} total={mod.size} meta={`${percent(mod)}% · ${modSizeText(mod.done)} of ${modSizeText(mod.size)}`} />}
      <ErrorLine error={error ?? (mod.id !== "simulators" && mod.status === "failed" ? (mod.error ?? "It couldn't be installed.") : null)} />
      {settings && <div className="flex flex-col gap-6">{settings}</div>}
      {mod.installed && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="-ms-2 flex flex-wrap items-center">
            {mod.path && (
              <>
                <Button variant="ghost" size="xs" className="text-quiet-foreground" onClick={onReveal}>
                  Show its folder
                </Button>
                <Button variant="ghost" size="xs" className="text-quiet-foreground" onClick={() => copyWithToast(mod.path!, "folder path")}>
                  Copy folder path
                </Button>
              </>
            )}
          </span>
          <Button variant="soft-destructive" size="sm" disabled={mod.status === "downloading"} onClick={onRemove}>
            <Trash aria-hidden />
            Remove
          </Button>
        </div>
      )}
    </div>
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
