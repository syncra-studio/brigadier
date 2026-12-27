import { useEffect } from "react";

import { GOOGLE, type SearchEngine, type SearchEngines } from "../../../shared/browser";
import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";

/*
 * Each profile's search engines and the one its address bar uses. Rust keeps them
 * (crates/cli/src/browser/search_engines.rs); this shows a pick at once and takes Rust's answer.
 */

type Known = SearchEngines & { error?: string };
/** Before Rust's answer. */
const FIRST: SearchEngines = { default: GOOGLE, engines: [] };
const profiles = store<Record<string, Known>>({});
const land = (profile: string, known: Known) => profiles.set({ ...profiles.get(), [profile]: known });

/** One call after the other, so no answer lands over a later pick's. */
let queue: Promise<unknown> = Promise.resolve();
const latest = new Map<string, number>();

function call(profile: string, args: string[]): Promise<void> {
  const mine = (latest.get(profile) ?? 0) + 1;
  latest.set(profile, mine);
  const done = queue.then(async () => {
    const reply = await run(["browser", "-", "search-engines", ...args, "--profile", profile]);
    if (latest.get(profile) !== mine) return;
    const engines = reply.engines as SearchEngine[];
    land(profile, { default: engines.find(({ id }) => id === reply.default) ?? GOOGLE, engines });
  });
  queue = done.catch(() => {});
  return done;
}

const load = (profile: string): Promise<void> =>
  call(profile, ["list"]).catch((error: unknown) => land(profile, { ...(profiles.get()[profile] ?? FIRST), error: errorText(error) }));

// A pick in one window (Settings or the app) is read again in the others, as their storage event says.
let changes = 0;
const changed = () => localStorage.setItem("searchEnginesChanged", `${Date.now()}-${++changes}`);
addEventListener("storage", (event) => {
  if (event.key === "searchEnginesChanged") for (const profile of Object.keys(profiles.get())) void load(profile);
});

/** Shown at once, then Rust's answer; a refusal says why and reads them again. */
export function pickSearchEngine(profile: string, engine: SearchEngine): void {
  land(profile, { ...(profiles.get()[profile] ?? FIRST), default: engine });
  call(profile, ["pick", engine.id]).then(changed, (error: unknown) => {
    showToast(`Couldn't change the search engine. ${errorText(error)}`, { tone: "error" });
    void load(profile);
  });
}

/** After an import: shown here and in the other windows. */
export const searchEnginesImported = (profile: string): Promise<void> => load(profile).then(changed);

/** The profile's engines, read once and again when one changes; Google alone until then, or while no profile is known. */
export function useSearchEngines(profile: string | null): Known & { retry: () => void } {
  useEffect(() => {
    if (profile && !profiles.get()[profile]) void load(profile);
  }, [profile]);
  const known = profiles.use();
  return { ...((profile && known[profile]) || FIRST), retry: () => void (profile && load(profile)) };
}
