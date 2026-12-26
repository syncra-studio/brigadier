import { useEffect, useState } from "react";

import { showToast } from "../components/toast";
import { errorText, run, store } from "../onboarding/api";

/** A profile's bookmarks and history (crates/cli/src/browser/library.rs), as the page's star and the Library show and change them. */
export type LibraryRow = { url: string; title: string; at?: number; icon?: string; folder?: string };
export type LibraryList = "history" | "bookmarks";

/** The user's changes on their way to Rust, one after the other, and how many there were. */
let writes: Promise<unknown> = Promise.resolve();
let written = 0;
/** Goes up once a change is in Rust, or refused: what shows is read again. */
const settled = store(0);
export const libraryChanged = () => settled.set(settled.get() + 1);

/** The user's own words, never read as a flag: Rust trims them. */
const text = (words: string) => ` ${words}`;
const ask = (profile: string, words: string[]) => run(["browser", "-", "history", ...words, "--profile", profile]);

function write(profile: string, words: string[]): void {
  written += 1;
  writes = writes
    .then(() => ask(profile, words))
    .catch((cause: unknown) => showToast(errorText(cause), { tone: "error" }))
    .then(libraryChanged);
}

/** Rust's answer once it has every change made so far, so none shown flickers back. */
async function read(profile: string, words: string[]): Promise<Record<string, any>> {
  for (;;) {
    await writes;
    const at = written;
    const reply = await ask(profile, words);
    if (at === written) return reply;
  }
}

/** Each page's bookmark as last known: null for none. */
const marks = new Map<string, LibraryRow | null>();
const marked = store(0);
const keyOf = (profile: string, url: string) => `${profile}\0${url}`;
function mark(profile: string, url: string, row: LibraryRow | null): void {
  marks.set(keyOf(profile, url), row);
  marked.set(marked.get() + 1);
}

async function readMark(profile: string, url: string): Promise<LibraryRow | null> {
  const row = ((await read(profile, ["bookmarked", url])).bookmark ?? null) as LibraryRow | null;
  mark(profile, url, row);
  return row;
}

/** The bookmark of `url`, null for none, undefined until it is read; read again each time the tab comes to the front. */
export function useBookmark(profile: string, url: string, active: boolean): LibraryRow | null | undefined {
  const at = settled.use();
  marked.use();
  useEffect(() => {
    if (active) readMark(profile, url).catch((error: unknown) => console.error("reading a page's bookmark failed", error));
  }, [profile, url, active, at]);
  return marks.get(keyOf(profile, url));
}

/** Saves the page unless it is saved already, keeping the name it has. */
export async function bookmarkPage(profile: string, url: string, title: string): Promise<void> {
  if (marks.get(keyOf(profile, url)) ?? (await readMark(profile, url))) return;
  renameBookmark(profile, url, title);
}

export function renameBookmark(profile: string, url: string, title: string): void {
  mark(profile, url, { url, title: title || url });
  write(profile, ["bookmark", url, text(title)]);
}

export function removeBookmark(profile: string, url: string): void {
  mark(profile, url, null);
  write(profile, ["unbookmark", url]);
}

export const forgetPage = (profile: string, url: string): void => write(profile, ["forget", url]);

const TYPED_MS = 80;

/** The rows of `list` with every word of `query`; those before stay (`stale`) while the next are read. */
export function useLibrary(profile: string, list: LibraryList, query: string) {
  const at = settled.use();
  const [tries, setTries] = useState(0);
  const [got, setGot] = useState<{ key: string; list: LibraryList; rows: LibraryRow[]; more: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const key = `${list}\0${query}`;
  useEffect(() => {
    let live = true;
    const later = setTimeout(
      () =>
        read(profile, [list === "history" ? "pages" : "bookmarks", text(query)]).then(
          (reply) => {
            if (!live) return;
            setGot({ key, list, rows: reply.items as LibraryRow[], more: reply.more === true });
            setError(null);
          },
          (cause: unknown) => live && setError(errorText(cause)),
        ),
      query ? TYPED_MS : 0,
    );
    return () => {
      live = false;
      clearTimeout(later);
    };
  }, [profile, key, at, tries]);
  const shown = got?.list === list ? got : null;
  /** Shows a change to the rows at once. */
  const change = (to: (rows: LibraryRow[]) => LibraryRow[]) => setGot((now) => now && { ...now, rows: to(now.rows) });
  return { rows: shown?.rows, more: shown?.more === true, stale: shown?.key !== key, error, change, retry: () => (setError(null), setTries((now) => now + 1)) };
}
