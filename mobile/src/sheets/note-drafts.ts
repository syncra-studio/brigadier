// A note's typing on its way to its computer, as the desktop's note tab keeps it (shell/note-tab.tsx) [D913]: kept once
// typing rests, one write after another, each on the revision the last left. The phone may close or lose its link in
// between, so the words also wait on the device, by computer and note, till the computer confirms them.
import { AppState } from "react-native";
import { splitHead } from "../../../app/shared/notes";
import { store } from "../../../app/shared/store";
import { onForget } from "../cache";
import { forMac } from "../compose/state";
import { computers } from "../mac/mac";
import { refusal } from "../powers/powers";

/** How long typing rests before an edit is kept, as the desktop's. */
const KEEP_AFTER_MS = 500;
const PREFIX = "note-draft:";

type Text = { head: string; body: string };
export type Read = Text & { revision: string; title: string; chat: string | null };
/** `sent`: the text last sent with no answer yet: a conflict that holds it is this phone's own write, its reply lost. */
type Draft = Text & { id: string; project?: string; note: string; base: string; sent?: Text };
export type Keeping = { draft?: Draft; saving?: boolean; error?: string; conflict?: Read };

export const readOf = (reply: Record<string, any>): Read => ({ head: reply.head, body: reply.body, revision: reply.revision, title: reply.title, chat: reply.chat ?? null });
export const contentOf = ({ head, body }: Text) => ({ ...splitHead(head), body });
export const draftKey = (mac: string, note: string) => `${PREFIX}${mac}\n${note}`;
const macOf = (key: string) => key.slice(PREFIX.length, key.indexOf("\n"));

const saved = () => {
  const all: Record<string, Keeping> = {};
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(PREFIX)) continue;
    try {
      all[key] = { draft: JSON.parse(localStorage.getItem(key)!) };
    } catch {
      // Not a draft this build reads: left where it is.
    }
  }
  return all;
};
/** Each note with words its computer hasn't confirmed, by `draftKey`. */
export const keeping = store<Record<string, Keeping>>(saved());
/** Counts the writes that landed, so a list reads its notes again. */
export const landed = store(0);
// The revision each note was last seen at here; a draft holds its own.
const bases = new Map<string, string>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const busy = new Set<string>();

const put = (key: string, next: Keeping) => {
  if (next.draft) localStorage.setItem(key, JSON.stringify(next.draft));
  else localStorage.removeItem(key);
  keeping.set({ ...keeping.get(), [key]: next });
};
const same = (a: Text, b: Text | undefined) => b !== undefined && a.head.trim() === b.head.trim() && a.body.trim() === b.body.trim();

/** The note as read, with nothing typed here waiting. */
export const seen = (key: string, revision: string) => void bases.set(key, revision);

/** Words typed in the note: on the device at once, on their way once typing rests. */
export function typed(key: string, at: { id: string; project?: string; note: string }, text: Text) {
  const was = keeping.get()[key];
  put(key, { ...was, draft: { ...at, ...text, base: was?.draft?.base ?? bases.get(key) ?? "", sent: was?.draft?.sent } });
  clearTimeout(timers.get(key));
  timers.set(key, setTimeout(() => void push(key), KEEP_AFTER_MS));
}

/** Sends what waits now: leaving the note, Done, Try again, the computer back. A conflict waits for its answer. */
export async function push(key: string): Promise<void> {
  clearTimeout(timers.get(key));
  timers.delete(key);
  const { draft, conflict } = keeping.get()[key] ?? {};
  if (!draft || conflict || busy.has(key)) return;
  const text = { head: draft.head, body: draft.body };
  busy.add(key);
  put(key, { draft: { ...draft, sent: text }, saving: true });
  const reply = await forMac(macOf(key)).run(["note", draft.id, "write", draft.note, text.head, text.body, ...(draft.base ? ["--base", draft.base] : []), ...(draft.project ? ["--project", draft.project] : [])]);
  busy.delete(key);
  const now = keeping.get()[key]?.draft;
  // Deleted, or its computer forgotten, meanwhile.
  if (!now) return;
  if (reply.ok) {
    bases.set(key, reply.revision);
    const done = now.head === text.head && now.body === text.body;
    put(key, done ? {} : { draft: { ...now, base: reply.revision, sent: undefined } });
    landed.set(landed.get() + 1);
    return done ? undefined : push(key);
  }
  if (!reply.conflict) return put(key, { draft: now, error: refusal(reply) });
  const theirs = readOf(reply);
  if (!same(theirs, draft.sent) && !same(theirs, text)) return put(key, { draft: now, conflict: theirs });
  put(key, { draft: { ...now, base: theirs.revision, sent: undefined } });
  return push(key);
}

/** The conflict answered with these words: over the version it showed, never one newer. */
export function keepMine(key: string) {
  const { draft, conflict } = keeping.get()[key] ?? {};
  if (!draft || !conflict) return;
  put(key, { draft: { ...draft, base: conflict.revision, sent: undefined } });
  void push(key);
}

/** These words let go of: the other version taken, or the note deleted. */
export function dropDraft(key: string, revision?: string) {
  clearTimeout(timers.get(key));
  timers.delete(key);
  if (revision) bases.set(key, revision);
  put(key, {});
}

const pushAll = (which: (key: string) => boolean) => {
  for (const key of Object.keys(keeping.get())) if (which(key)) void push(key);
};
// A computer back, at launch too, takes what waited for it.
let live = new Set<string>();
const back = () => {
  const now = new Set(Object.entries(computers.get()).flatMap(([pk, each]) => (each.ready ? [pk] : [])));
  const was = live;
  live = now;
  pushAll((key) => now.has(macOf(key)) && !was.has(macOf(key)));
};
computers.subscribe(back);
back();
AppState.addEventListener("change", (state) => state !== "active" && pushAll((key) => timers.has(key)));
onForget.add((pk) => {
  for (const key of Object.keys(keeping.get())) if (macOf(key) === pk) dropDraft(key);
});
