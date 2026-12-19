// What a word remarkRefs marked names, as both apps' refs read it: drawing stays in each.
import { LINE } from "./markdown";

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
export const hitOf = <Hit>(found: Record<string, Hit>, word: string): Hit | undefined => {
  const asked = word.replace(LINE, "");
  return Object.hasOwn(found, asked) ? found[asked] : undefined;
};

/** The composer's listed commands by the words that name them: `/review` and `review` alike. */
export function commandsByLabel<Command extends { label: string }>(listed: readonly Command[] | undefined): Map<string, Command> {
  const out = new Map<string, Command>();
  for (const each of listed ?? []) {
    out.set(each.label, each);
    if (each.label.startsWith("/")) out.set(each.label.slice(1), each);
  }
  return out;
}
