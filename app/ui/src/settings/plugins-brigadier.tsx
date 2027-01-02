import { useState } from "react";

import { Button } from "../components/button";
import { ConfirmDialog } from "../components/confirm-dialog";
import { copyWithToast } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { ProgressLine } from "../components/progress-line";
import { Switch } from "../components/switch";
import { Spinner, Trash } from "../icons";
import { errorText, run } from "../onboarding/api";
import { type ModItem, type ModsPageData, modSizeText } from "../../../shared/mods";
import { ComputerUsePage } from "./computer-use";
import { ConnectionsPage } from "./connections";
import type { ModActions } from "./plugins-integrations";
import { Scene } from "./plugins-scenes";
import { SimulatorsPage } from "./simulators";

/* What Brigadier brings itself: its cards on top of the wall, and each one's own page with its settings. */

const LINE: Record<string, string> = {
  voice: "Talk instead of typing",
  connections: "Your chats, on your iPhone",
  mockups: "See it drawn before it's built",
  "computer-use": `Agents use your ${window.brigadier?.platform === "darwin" ? "Mac" : "computer"}'s apps`,
  simulators: "Agents try your phone app",
};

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

/** Gets, turns and takes out Brigadier's own; `onFailed` opens the one it went wrong for, whose page says why. */
export function useMods(actions: ModActions, onChange: (next: ModsPageData) => void, onFailed: (id: string) => void) {
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<{ id: string; text: string } | null>(null);
  const work = (mod: ModItem, send: () => Promise<ModsPageData>) => {
    setBusy(mod.id);
    setFailed(null);
    return send()
      .then(onChange, (cause: unknown) => {
        setFailed({ id: mod.id, text: errorText(cause) });
        onFailed(mod.id);
      })
      .finally(() => setBusy(null));
  };
  return {
    busy,
    failed,
    get: (mod: ModItem) => void work(mod, () => actions.install(mod.id)),
    set: (mod: ModItem, on: boolean) => void work(mod, () => actions.set(mod.id, { on })),
    remove: (mod: ModItem) => work(mod, () => actions.remove(mod.id)),
    reread: (mod: ModItem) => void work(mod, () => run(["mods"]) as Promise<ModsPageData>),
    reveal: (mod: ModItem) => void actions.reveal(mod.id).catch((cause: unknown) => setFailed({ id: mod.id, text: errorText(cause) })),
  };
}
type Mods = ReturnType<typeof useMods>;

/** Its switch; Get until it's here, and how far along it is on its way. */
function End({ mod, mods, small = false }: { mod: ModItem; mods: Mods; small?: boolean }) {
  const busy = mods.busy === mod.id;
  if (mod.status === "downloading") return <span className="text-xs text-muted-foreground">{percent(mod)}%</span>;
  if (!mod.installed || mod.status === "failed") {
    const word = mod.installed ? "Try again" : "Get";
    return (
      <Button size={small ? "sm" : "md"} className={cx("shrink-0", small && "px-3.5!")} disabled={busy} aria-label={`${word} ${mod.name}`} onClick={() => mods.get(mod)}>
        {busy && <Spinner aria-hidden className="animate-spin motion-reduce:animate-none" />}
        {word}
      </Button>
    );
  }
  return <Switch aria-label={mod.name} checked={mod.on} disabled={busy} onCheckedChange={(on) => mods.set(mod, on)} />;
}

/** The narrowest a card gets: its words, its switch and its whole picture fit. Narrower walls get another row instead. */
const CARD = 240;

/** Rows of at most `most`, as even as they go, the shorter ones first, so every row ends on the same edge. */
function share(items: ModItem[], most: number): ModItem[][] {
  const count = Math.ceil(items.length / most);
  return Array.from({ length: count }, (_, i) => items.slice(Math.floor((i * items.length) / count), Math.floor(((i + 1) * items.length) / count)));
}

/** Each shown doing its job. What you don't have yet comes first, in full colour. Getting one doesn't move its card while you look. */
export function OwnCards({ items, width, mods, onOpen }: { items: ModItem[]; width: number; mods: Mods; onOpen: (id: string) => void }) {
  const [had] = useState(() => new Set(items.filter((mod) => mod.installed).map((mod) => mod.id)));
  const order = [...items.filter((mod) => !had.has(mod.id)), ...items.filter((mod) => had.has(mod.id))];
  const rows = share(order, Math.max(1, Math.floor((width + 10) / (CARD + 10))));
  return (
    <div className="mt-5 flex flex-col gap-2.5">
      {rows.map((row) => (
        <div key={row[0]!.id} className="flex gap-2.5">
          {row.map((mod) => (
            <section key={mod.id} data-row={`mod:${mod.id}`} data-needs={mod.installed || rows.length > 1 ? CARD : CARD + 24} data-most={items.length < 3 ? 360 : undefined} className="own-card group relative flex flex-col overflow-hidden rounded-overlay bg-card">
              <Scene id={mod.id} lit={!mod.installed || mod.status === "downloading"} />
              <div className="flex flex-1 items-center gap-2 py-3 ps-3.5 pe-3">
                <button type="button" onClick={() => onOpen(mod.id)} className="min-w-0 flex-1 cursor-pointer text-start outline-none after:absolute after:inset-0 after:rounded-overlay focus-visible:after:focus-ring">
                  <span className={cx("block font-semibold", mod.installed ? "text-sm" : "text-base")}>{mod.name}</span>
                  <span className="block text-xs text-muted-foreground">{LINE[mod.id] ?? mod.line}</span>
                </button>
                <span className="relative z-1 flex">
                  <End mod={mod} mods={mods} small />
                </span>
              </div>
            </section>
          ))}
        </div>
      ))}
    </div>
  );
}

/** One's own page: what it does, and its settings once it's here. */
export function ModPage({ mod, mods, onGone }: { mod: ModItem; mods: Mods; onGone: () => void }) {
  const [removing, setRemoving] = useState(false);
  const disk = modSizeText(mod.disk_bytes || (mod.id === "voice" ? mod.size : 0));
  const error = mods.failed?.id === mod.id ? mods.failed.text : mod.id !== "simulators" && mod.status === "failed" ? (mod.error ?? "It couldn't be installed.") : null;
  return (
    <div className="addon-columns">
      <div className="flex min-w-0 flex-col">
        <Scene id={mod.id} large lit={!mod.installed || mod.status === "downloading"} />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
          <div className="min-w-0 flex-1 basis-60">
            <h1 className="truncate text-page-title font-semibold">{mod.name}</h1>
            <p className="mt-0.5 text-sm text-muted-foreground">{`Made by Brigadier${!mod.installed && disk ? `, ${disk} to download` : ""}`}</p>
          </div>
          <label className="flex items-center gap-3 text-sm text-muted-foreground">
            {mod.installed && !["failed", "downloading"].includes(mod.status) && (mod.on ? "On" : "Off")}
            <End mod={mod} mods={mods} />
          </label>
        </div>
        <p className="mt-7 max-w-ch-60 text-lg text-balance">{mod.about}</p>
        <ErrorLine error={error} className="mt-4" />
        <div className="mt-8 flex flex-col gap-6">
          {mod.id === "simulators" ? (
            <SimulatorsPage embedded before={!mod.installed} onDownload={() => mods.reread(mod)} />
          ) : !mod.installed ? null : mod.id === "computer-use" ? (
            <ComputerUsePage embedded on={mod.on} />
          ) : mod.id === "connections" ? (
            <ConnectionsPage embedded enabled={mod.on} />
          ) : null}
          {mod.id !== "computer-use" && mod.id !== "simulators" && mod.status === "downloading" && !!mod.size && <ProgressLine title={`Downloading ${mod.name}`} done={mod.done ?? 0} total={mod.size} meta={`${percent(mod)}% · ${modSizeText(mod.done)} of ${modSizeText(mod.size)}`} />}
        </div>
      </div>
      <aside className="flex flex-col items-start gap-2.5 pt-1 text-sm">
        <h2 className="text-xs font-medium text-faint-foreground">Made by Brigadier</h2>
        <span className="text-muted-foreground">{`Version ${mod.version}${mod.installed && disk ? `, ${disk}` : ""}`}</span>
        {mod.installed && mod.path && (
          <>
            <button type="button" className="cursor-pointer rounded-xs hover:underline focus-visible:focus-ring" onClick={() => mods.reveal(mod)}>
              Show its folder
            </button>
            <button type="button" className="cursor-pointer rounded-xs hover:underline focus-visible:focus-ring" onClick={() => copyWithToast(mod.path!, "folder path")}>
              Copy folder path
            </button>
          </>
        )}
        {mod.installed && (
          <Button variant="soft-destructive" className="mt-5" disabled={mod.status === "downloading"} onClick={() => setRemoving(true)}>
            <Trash aria-hidden />
            Remove
          </Button>
        )}
      </aside>
      <ConfirmDialog open={removing} onOpenChange={setRemoving} title={`Remove ${mod.name}?`} description={removeCopy(mod)} confirm="Remove" destructive busy={mods.busy === mod.id} onConfirm={() => void mods.remove(mod).then(() => (setRemoving(false), onGone()))} />
    </div>
  );
}
