import fs from "node:fs";
import path from "node:path";
import { app, type Session } from "electron";

import { profileOfStorage } from "./profiles";

type SearchEngine = { name: string; url: string };

/** The same as app/shared/browser.ts's, which main can't load. */
const GOOGLE: SearchEngine = { name: "Google", url: "https://www.google.com/search?q={searchTerms}" };

/** What a page's profile searches with. Rust keeps it (crates/cli/src/browser/search_engines.rs); read each time the menu opens. */
export function searchEngineOf(session: Session): SearchEngine {
  const profileId = profileOfStorage(session.storagePath);
  if (!profileId) return GOOGLE;
  try {
    const kept = fs.readFileSync(path.join(app.getPath("userData"), "..", "browser", profileId, "search-engines.json"), "utf8");
    return (JSON.parse(kept) as { default?: SearchEngine | null }).default ?? GOOGLE;
  } catch (error) {
    // None yet: the default.
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.error("Reading the search engine failed", error);
    return GOOGLE;
  }
}

/** Where `engine` searches for `text`, as app/shared/browser.ts's `searchAddress`. */
export function searchAddress({ url }: SearchEngine, text: string): string {
  const query = url.search(/[?#]/);
  const inQuery = encodeURIComponent(text);
  return url.replaceAll("{searchTerms}", (_, at: number) => (query < 0 || at < query ? inQuery.replaceAll("%2F", "/") : inQuery));
}
