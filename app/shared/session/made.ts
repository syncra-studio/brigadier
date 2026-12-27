// What a finished turn leaves under its answer, as Rust collects it (thread/made.rs): what it made,
// and where its facts came from.
import { baseName, fileKind } from "../files";
import type { Named } from "../picture-rows";
import type { PageSource } from "./sources";
import { shownLink } from "./sources";

/** A file still on disk, as an answer's file refs have it (`at`: its own place, which a phone may not be told; `shown`: its answer draws it), or a site still answering. */
export type Result = { path: string; at?: string; image?: boolean; outside?: boolean; shown?: boolean; url?: undefined } | { url: string };
export type Made = { results?: Result[]; sources?: PageSource[]; /** Up to three short replies its agent suggests to its answer, till anything is sent. */ replies?: string[] };

export const MADE_WORDS = { results: "Results", replies: "Suggested replies", site: "Local site", saveAs: "Save as…", copyPath: "Copy path", copyLink: "Copy link" } as const;

/** How many results show before Show more. */
export const FIRST_RESULTS = 4;
export const resultKey = (result: Result) => result.url ?? result.at ?? result.path;
export const resultName = (result: Result) => (result.url === undefined ? baseName(result.path) : shownLink(result.url));
export const resultKind = (result: Result) => (result.url === undefined ? fileKind(result.path) : MADE_WORDS.site);

/** The pictures drawn under the answer itself: never one it already draws. */
export function underAnswer(results: readonly Result[] = []): Named[] {
  const pictures: Named[] = [];
  for (const result of results) {
    if (result.url !== undefined || result.shown || !result.image) continue;
    const { path, at = path, outside } = result;
    // As a reply's own picture names its file: encoded, by its path in the checkout or its whole one.
    pictures.push({ src: encodeURIComponent(outside ? at : path), alt: baseName(path) });
  }
  return pictures;
}

/** Every turn's results, the newest first, each once. */
export function resultsOf(turns: readonly Made[]): Result[] {
  const all = new Map<string, Result>();
  for (const turn of turns.toReversed()) for (const result of turn.results ?? []) if (!all.has(resultKey(result))) all.set(resultKey(result), result);
  return [...all.values()];
}
