// What a tab downloads (main's browser/browserDownloads.ts), for Rust's record of it, with the agent whose tab it came
// from. Whose it is is told as it starts: the user may take the tab over, or close it, before it ends.
import { run } from "../onboarding/api";
import { tabAnywhere } from "../shell/tab-store";
import { pageOf } from "./layer";
import { driverOf, isDriven } from "./pause";

type Told = { id: number; from?: number; url: string; path: string; size: number; state: "downloading" | "completed" | "cancelled" | "interrupted" };
type Going = { url: string; path: string; size: number; session: string; tab: string; profile?: string; agent: string };

const shell = window.brigadierShell as typeof window.brigadierShell & { onGuestDownload?(listener: (told: Told) => void): void };

const going = new Map<number, Going>();
/** The records on their way to Rust, one after the other. */
let recorded: Promise<unknown> = Promise.resolve();

function heard({ id, from, url, path, size, state }: Told): void {
  if (state === "downloading") {
    const tab = from === undefined ? undefined : pageOf(from)?.id;
    const found = tab === undefined ? null : tabAnywhere(tab);
    // A page in no tab (a quick look) has no session to record it under.
    if (tab && found) going.set(id, { url, path, size, session: found.owner, tab, profile: found.tab.profile, agent: isDriven(tab) ? driverOf(tab)?.driver ?? "" : "" });
    return;
  }
  const start = going.get(id);
  // Save As the user cancelled has no path.
  if (!start || !path) return void going.delete(id);
  const record = JSON.stringify({ url, path, size, state, agent: start.agent });
  // In the profile it began on: the tab may have closed or moved to another since. Only a sub-profile's page has none.
  const [session, ...where] = start.profile ? ["-", "--profile", start.profile] : [start.session, "--tab", start.tab];
  recorded = recorded
    .then(() => run(["browser", session!, "downloads", "record", record, ...where]))
    .catch((error: unknown) => console.error("recording a download failed", error))
    .finally(() => going.delete(id));
}

export const installDownloads = (): void => shell?.onGuestDownload?.(heard);

/** What agent `driver`'s tabs are still downloading, once what ended is in Rust's record. */
export async function downloadsOf(driver: string): Promise<Pick<Going, "url" | "path" | "size">[]> {
  await recorded;
  return [...going.values()].filter(({ agent }) => agent === driver).map(({ url, path, size }) => ({ url, path, size }));
}
