// What a tab downloads (main's browser/browserDownloads.ts), for Rust's record of it, with the agent whose tab it came
// from, and for the toolbar's list of them. Whose it is is told as it starts: the user may take the tab over, or close
// it, before it ends.
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";
import { tabAnywhere } from "../shell/tab-store";
import { pageOf } from "./layer";
import { driverOf, isDriven } from "./pause";
import { peek } from "./peek";

type State = "downloading" | "completed" | "cancelled" | "interrupted";
type Told = { id: number; from?: number; url: string; path: string; size: number; received: number; state: State };
/** Where a download began: `where` is what tells Rust its profile, which only a sub-profile's page has none of. */
type Start = { session: string; where: string[]; profile?: string; agent: string };
type Going = Start & { url: string; path: string; size: number; received: number; state: State; at: number; recorded?: true };
/** One that ended, by Rust's record of it. */
export type Downloaded = { id: number; url: string; path: string; size: number; state: State; at: number };
/** One since the app started: still going, or ended and not yet in Rust's list. */
export type LiveDownload = { id: number } & Pick<Going, "path" | "size" | "received" | "state" | "at">;
type Kept = { rows?: Downloaded[]; error?: string };

const shell = window.brigadierShell as typeof window.brigadierShell & {
  onGuestDownload?(listener: (told: Told) => void): void;
  cancelDownload(id: number): Promise<void>;
};

const going = new Map<number, Going>();
/** The records on their way to Rust, one after the other. */
let recorded: Promise<unknown> = Promise.resolve();

/** Rust's list of each profile read so far, and which profiles downloaded something since the app started. */
const kept = new Map<string, Kept>();
const active = new Set<string>();
/** The latest read of each profile's list: an older one's answer is dropped. */
const reads = new Map<string, number>();
const version = store(0);
const changed = () => version.set(version.get() + 1);

function startOf(from: number | undefined): Start | null {
  const tab = from === undefined ? undefined : pageOf(from)?.id;
  if (!tab) return null;
  const found = tabAnywhere(tab);
  if (found) {
    const { profile } = found.tab;
    const agent = isDriven(tab) ? driverOf(tab)?.driver ?? "" : "";
    // In the profile it began on: the tab may have closed or moved to another since.
    return profile ? { session: "-", where: ["--profile", profile], profile, agent } : { session: found.owner, where: ["--tab", tab], agent };
  }
  const look = peek.get();
  const profile = look?.id === tab ? look.profile ?? look.found?.profile : undefined;
  return profile ? { session: "-", where: ["--profile", profile], profile, agent: "" } : null;
}

function heard({ id, from, url, path, size, received, state }: Told): void {
  const before = going.get(id);
  if (state === "downloading") {
    // Progress already on its way doesn't undo a cancel shown.
    if (before && before.state !== "downloading") return;
    const start = before ?? startOf(from);
    if (!start) return;
    if (start.profile) active.add(start.profile);
    going.set(id, { ...start, url, path, size, received, state, at: before?.at ?? Date.now() });
    return changed();
  }
  // Save As the user cancelled has no path.
  if (!before || !path) {
    going.delete(id);
    return changed();
  }
  going.set(id, { ...before, path, size, received, state });
  changed();
  const { session, where, profile, agent } = before;
  recorded = recorded
    .then(() => run(["browser", session, "downloads", "record", JSON.stringify({ url, path, size, state, agent }), ...where]))
    .then(
      () => {
        const now = going.get(id);
        if (!now || !profile) return void going.delete(id);
        going.set(id, { ...now, recorded: true });
        void loadDownloads(profile);
      },
      // It stays in the toolbar's list as it ended, till the app quits.
      (error: unknown) => {
        console.error("recording a download failed", error);
        if (!profile) going.delete(id);
      },
    );
}

export const installDownloads = (): void => shell?.onGuestDownload?.(heard);

/** What agent `driver`'s tabs are still downloading, once what ended is in Rust's record. */
export async function downloadsOf(driver: string): Promise<Pick<Going, "url" | "path" | "size">[]> {
  await recorded;
  return [...going.values()].filter(({ agent, state }) => agent === driver && state === "downloading").map(({ url, path, size }) => ({ url, path, size }));
}

/** Reads `profile`'s list again; what it now has leaves the live ones in the same step. */
export async function loadDownloads(profile: string): Promise<void> {
  const read = (reads.get(profile) ?? 0) + 1;
  reads.set(profile, read);
  const landed = [...going].filter(([, each]) => each.recorded && each.profile === profile).map(([id]) => id);
  const next: Kept = await run(["browser", "-", "downloads", "list", "--profile", profile]).then(
    (reply) => ({ rows: reply.downloads as Downloaded[] }),
    (cause: unknown) => ({ ...kept.get(profile), error: errorText(cause) }),
  );
  if (reads.get(profile) !== read) return;
  kept.set(profile, next);
  if (!next.error) for (const id of landed) going.delete(id);
  changed();
}

/** `profile`'s downloads: the live ones, Rust's `rows` once read, and whether any began since the app started. */
export function useDownloads(profile: string): Kept & { live: LiveDownload[]; active: boolean } {
  version.use();
  const live = [...going]
    // One whose Save As is still open has no path yet.
    .flatMap(([id, each]) => (each.profile === profile && each.path ? [{ ...each, id }] : []))
    .reverse();
  return { ...kept.get(profile), live, active: active.has(profile) };
}

/** Shown as cancelled at once; main then says how it ended. */
export function cancelDownload(id: number): void {
  const now = going.get(id);
  if (!now) return;
  going.set(id, { ...now, state: "cancelled" });
  changed();
  shell.cancelDownload(id).catch((cause: unknown) => {
    if (going.get(id)?.state === "cancelled") going.set(id, now);
    changed();
    showToast(errorText(cause), { tone: "error" });
  });
}

/** Takes one off `profile`'s list, never its file off the disk. */
export async function removeDownload(profile: string, id: number): Promise<void> {
  const now = kept.get(profile);
  kept.set(profile, { ...now, rows: now?.rows?.filter((row) => row.id !== id) });
  // A read already on its way would bring it back.
  reads.set(profile, (reads.get(profile) ?? 0) + 1);
  changed();
  await run(["browser", "-", "downloads", "remove", String(id), "--profile", profile]).catch((cause: unknown) => showToast(errorText(cause), { tone: "error" }));
  await loadDownloads(profile);
}
