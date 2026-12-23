// What a word remarkRefs marked names, as both apps' refs read it: drawing stays in each.
import { absolute } from "./files";
import { LINE, linkedPaths } from "./markdown";
import type { Turn } from "./thread";

/** Another session's id. */
export const SESSION_ID = /^s(?:-[a-z0-9]+){2}$/;

/** A `#12` word's PR number; null for any other word. */
export const prNumber = (word: string) => (/^#\d+$/.test(word) ? Number(word.slice(1)) : null);

/** A path ref's line, `src/a.ts:12` → 12. */
export const lineOf = (word: string) => {
  const line = LINE.exec(word)?.[1]?.split(":")[1];
  return line ? Number(line) : undefined;
};

/** What Rust's `paths` found for a word, its line left off; its own entries only: `constructor` isn't a file. */
export const hitOf = <Hit>(found: Record<string, Hit | null>, word: string): Hit | undefined => {
  const asked = word.replace(LINE, "");
  return Object.hasOwn(found, asked) ? (found[asked] ?? undefined) : undefined;
};

/** What Rust's `paths` found of a session's words (`pathsSeen`), as far as `unlinked` reads it. */
export type Found = Record<string, { path: string; at?: string } | null>;
type Made = NonNullable<Turn["made"]>;
// The pictures and other files Rust counts as a folder's (crates/core/src/rewind/made.rs).
const MADE_PICTURE = /\.(png|jpe?g|gif|webp|avif|heic|tiff|bmp)$/i;
const MADE_FILE = /\.(pdf|docx?|odt|rtf|pages|epub|md|xlsx?|ods|csv|tsv|numbers|pptx?|odp|zip|tar|gz|tgz|7z|rar|dmg|pkg|apk|ipa|exe|msi|mp4|mov|webm|mkv|avi|mp3|wav|m4a|aac|flac|ogg|psd)$/i;

/**
 * What a turn made that its reply (`text`) doesn't link or show, compared by whole path, so another folder's file of the
 * same name stays; null when nothing is left. A word not yet answered names the file at its own path, so a box doesn't
 * come and go. A folder goes when the reply links it, or as many files in it as it holds.
 * shortcut: a folder says how many files, not which, so an older one of its files linked counts as one of them, until Rust sends their names.
 */
export function unlinked(made: Made, text: string, found: Found): Made | null {
  const { paths } = linkedPaths(text);
  const linked = (root: string) =>
    new Set(
      paths.flatMap((word) => {
        const hit = Object.hasOwn(found, word) ? found[word] : { path: word };
        return hit ? [(hit.at ?? (absolute(hit.path) ? hit.path : `${root}/${hit.path.replace(/^\.\//, "")}`)).replace(/(?<=.)\/+$/, "")] : [];
      }),
    );
  const files = made.files.filter((file) => !linked(file.root).has(file.path));
  const folders = made.folders.filter(({ path, root, n, kind }) => {
    const links = linked(root);
    const held = [...links].filter((link) => link.startsWith(`${path}/`) && (MADE_PICTURE.test(link) || (kind === "files" && MADE_FILE.test(link))) && !made.files.some((file) => file.path === link));
    return !links.has(path) && held.length < n;
  });
  if (files.length === made.files.length && folders.length === made.folders.length) return made;
  return files.length || folders.length ? { files, folders } : null;
}

/** The composer's listed commands by the words that name them: `/review` and `review` alike. */
export function commandsByLabel<Command extends { label: string }>(listed: readonly Command[] | undefined): Map<string, Command> {
  const out = new Map<string, Command>();
  for (const each of listed ?? []) {
    out.set(each.label, each);
    if (each.label.startsWith("/")) out.set(each.label.slice(1), each);
  }
  return out;
}
