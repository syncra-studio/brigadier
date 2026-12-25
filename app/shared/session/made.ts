// What a finished turn leaves under its answer, as Rust collects it (thread/made.rs): what it made, its code edits
// counted, and where its facts came from.
import { baseName, fileKind } from "../files";
import type { ReviewScope } from "../review";
import type { Named } from "../picture-rows";
import type { PageSource } from "./sources";
import { shownLink } from "./sources";

/** A file still on disk, as an answer's file refs have it (`at`: its own place, which a phone may not be told; `shown`: its answer draws it), or a site still answering. */
export type Result = { path: string; at?: string; image?: boolean; outside?: boolean; shown?: boolean; url?: undefined } | { url: string };
/** The turn's edits; null where no count was reported. `scope`: what Review opens on. */
export type TurnChanges = { files: number; added: number | null; removed: number | null; scope: ReviewScope };
export type Made = { results?: Result[]; changes?: TurnChanges; sources?: PageSource[]; /** Up to three short replies its agent suggests to its answer, till anything is sent. */ replies?: string[] };

export const MADE_WORDS = { results: "Results", replies: "Suggested replies", site: "Local site", saveAs: "Save as…", copyPath: "Copy path", copyLink: "Copy link" } as const;

/** How many results show before Show more. */
export const FIRST_RESULTS = 4;
export const resultKey = (result: Result) => result.url ?? result.at ?? result.path;
export const resultName = (result: Result) => (result.url === undefined ? baseName(result.path) : shownLink(result.url));
export const resultKind = (result: Result) => (result.url === undefined ? fileKind(result.path) : MADE_WORDS.site);

/** What shows under the answer itself, its pictures drawn and the rest listed: never what it already shows, a site its words link or a picture it draws. */
export function underAnswer(results: readonly Result[] = []): { pictures: Named[]; files: Result[] } {
  const pictures: Named[] = [];
  const files: Result[] = [];
  for (const result of results) {
    if (result.url !== undefined || result.shown) continue;
    const { path, at = path, image, outside } = result;
    // As a reply's own picture names its file: encoded, by its path in the checkout or its whole one.
    if (image) pictures.push({ src: encodeURIComponent(outside ? at : path), alt: baseName(path) });
    else files.push(result);
  }
  return { pictures, files };
}

/** Every turn's results, the newest first, each once. */
export function resultsOf(turns: readonly Made[]): Result[] {
  const all = new Map<string, Result>();
  for (const turn of turns.toReversed()) for (const result of turn.results ?? []) if (!all.has(resultKey(result))) all.set(resultKey(result), result);
  return [...all.values()];
}
