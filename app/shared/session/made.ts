// What a finished turn leaves under its answer, as Rust collects it (thread/made.rs): what it made, its code edits
// counted, and where its facts came from.
import { baseName, fileKind } from "../files";
import type { ReviewScope } from "../review";
import type { PageSource } from "./sources";
import { shownLink } from "./sources";

/** A file still on disk, as an answer's file refs have it (`at`: its own place, which a phone may not be told), or a site still answering. */
export type Result = { path: string; at?: string; image?: boolean; outside?: boolean; url?: undefined } | { url: string };
/** The turn's edits; null where no count was reported. `scope`: what Review opens on. */
export type TurnChanges = { files: number; added: number | null; removed: number | null; scope: ReviewScope };
export type Made = { results?: Result[]; changes?: TurnChanges; sources?: PageSource[]; /** Up to three short replies its agent suggests to its answer, till anything is sent. */ replies?: string[] };

export const MADE_WORDS = { results: "Results", replies: "Suggested replies", site: "Local site", saveAs: "Save as…", copyPath: "Copy path", copyLink: "Copy link" } as const;

/** How many results show before Show more. */
export const FIRST_RESULTS = 4;
export const resultKey = (result: Result) => result.url ?? result.at ?? result.path;
export const resultName = (result: Result) => (result.url === undefined ? baseName(result.path) : shownLink(result.url));
export const resultKind = (result: Result) => (result.url === undefined ? fileKind(result.path) : MADE_WORDS.site);

/** What shows under the answer itself: never a site, which its own words already link. */
export const underAnswer = (results: readonly Result[] = []) => results.filter((result) => result.url === undefined);

/** Every turn's results, the newest first, each once. */
export function resultsOf(turns: readonly Made[]): Result[] {
  const all = new Map<string, Result>();
  for (const turn of turns.toReversed()) for (const result of turn.results ?? []) if (!all.has(resultKey(result))) all.set(resultKey(result), result);
  return [...all.values()];
}
