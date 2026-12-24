// What the phone's terminal sends for its key row and for each change of its text field (Terminal.tsx).
import type { Terminal as Term } from "@xterm/headless";

const arrow = (t: Term, key: string) => (t.modes.applicationCursorKeysMode ? `\x1bO${key}` : `\x1b[${key}`);
type KeySpec = { label: string; send: (t: Term) => string; raw?: boolean };
export const KEYS: KeySpec[] = [
  { label: "Esc", send: () => "\x1b", raw: true },
  { label: "Tab", send: () => "\t", raw: true },
  { label: "^C", send: () => "\x03", raw: true },
  { label: "^D", send: () => "\x04", raw: true },
  { label: "^Z", send: () => "\x1a", raw: true },
  { label: "←", send: (t) => arrow(t, "D"), raw: true },
  { label: "↑", send: (t) => arrow(t, "A"), raw: true },
  { label: "↓", send: (t) => arrow(t, "B"), raw: true },
  { label: "→", send: (t) => arrow(t, "C"), raw: true },
  { label: "/", send: () => "/" },
  { label: "|", send: () => "|" },
  { label: "~", send: () => "~" },
  { label: "-", send: () => "-" },
];

export const control = (typed: string) => (/^[@-_a-z]$/i.test(typed) ? String.fromCharCode(typed.toUpperCase().charCodeAt(0) & 0x1f) : typed);

// iOS writes its own marks over some keys (what went, then what came): the key pressed is what's sent.
const REWRITTEN: Record<string, string> = { "  . ": " ", "- –": "-", "- —": "-", "– —": "-", ".. …": ".", " “": '"', " ”": '"', " ‘": "'", " ’": "'" };

/** The keys that turn the field's text `was` into `now`: a DEL for each character gone, then the new ones. Text after
 *  the caret is the same in both, so a change mid-line goes once too. */
export function keysOf(was: string, now: string, caret: number) {
  const after = now.slice(caret);
  const tail = was.endsWith(after) ? after.length : 0;
  const [old, next] = [[...was.slice(0, was.length - tail)], [...now.slice(0, now.length - tail)]];
  let same = 0;
  while (same < old.length && old[same] === next[same]) same++;
  const [gone, came] = [old.slice(same), next.slice(same).join("")];
  const key = REWRITTEN[`${gone.join("")} ${came}`];
  return key ? { gone: 0, came: key } : { gone: gone.length, came };
}
