import { useEffect } from "react";

import { showToast } from "../components/toast";
import { useDaemon } from "../daemon";
import { errorText, run, store } from "../onboarding/api";
import { type Chat, type Group, type Holder, type Kind, type Own, type Whole, GROUPS, PER_CHAT, gb } from "../../../shared/storage";

export { type Chat, type Group, type Holder, type Kind, GROUPS, PER_CHAT, gb };

/** What is counted so far: the chats, and each kind as it lands. */
export type Counted = {
  chats?: Chat[];
  /** The disk's free space. */
  free?: number | null;
  sizes: Partial<Record<Own, Record<string, number>>>;
  whole: Partial<Record<Whole, number>>;
  freeing: { done: number; total: number } | null;
  error?: string;
};

export const KINDS: { kind: Kind; label: string; what: string; fill: string }[] = [
  { kind: "build", label: "Build files", what: "Made by builds in workers' worktrees. The next build makes them again.", fill: "bg-tile-sky" },
  { kind: "worktrees", label: "Worktrees", what: "Each chat's and worker's copy of its project.", fill: "bg-tile-violet" },
  { kind: "temp", label: "Temp files", what: "Scratch files agents leave while they work.", fill: "bg-tile-sunflower" },
  { kind: "history", label: "Chat history", what: "Every chat's messages. They go only with the chat.", fill: "bg-tile-mint" },
  { kind: "browser", label: "Browser data", what: "Brigadier's browser: sign-ins, cookies and its cache.", fill: "bg-tile-coral" },
  { kind: "programs", label: "Brigadier's programs", what: "The agents' command line tools Brigadier set up.", fill: "bg-tile-periwinkle" },
];
const WHOLE: readonly Whole[] = ["browser", "programs"];
const isWhole = (kind: Kind): kind is Whole => WHOLE.includes(kind as Whole);

const GB = 1e9;
/** Less than this counts as none, where a part of it all is drawn or offered. */
export const SOME = 0.05 * GB;
/** The chats the page names; the rest are counted together. */
const NAMED = 10;

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const holdersOf = (chat: Chat): Holder[] => [chat, ...chat.workers];

export type Storage = ReturnType<typeof storageOf>;

/** The page's sums over what is counted; `named`: how many chats it names. */
export function storageOf(counted: Counted, acts: { free: (groups: readonly Group[]) => void; recount: () => void }, named = NAMED) {
  const { sizes, whole, freeing } = counted;
  const ready = (kind: Kind) => (isWhole(kind) ? whole[kind] !== undefined : sizes[kind] !== undefined);
  const sizeOf = (holder: Holder, kind: Own) => sizes[kind]?.[holder.id] ?? 0;
  const holderSize = (holder: Holder) => sum(PER_CHAT.map((kind) => sizeOf(holder, kind)));
  const chatSize = (chat: Chat, kind?: Own) => sum(holdersOf(chat).map((holder) => (kind ? sizeOf(holder, kind) : holderSize(holder))));
  const kindSize = (kind: Kind) => (isWhole(kind) ? (whole[kind] ?? 0) : sum(Object.values(sizes[kind] ?? {})));
  const total = sum(KINDS.map(({ kind }) => kindSize(kind)));
  const all = [...(counted.chats ?? [])].sort((a, b) => chatSize(b) - chatSize(a));
  const chats = all.slice(0, named);
  const smaller = all.slice(named);
  /** What Free up space takes of one chat or worker. */
  const freeableOf = (holder: Holder, group?: Group) => sum(PER_CHAT.map((kind) => (holder.goes[kind] && (!group || holder.goes[kind] === group) ? sizeOf(holder, kind) : 0)));
  const freeableIn = (chat: Chat, group?: Group) => sum(holdersOf(chat).map((holder) => freeableOf(holder, group)));
  /** What archiving a live chat would let go, as Rust says. */
  const archiveFrees = (chat: Chat) => sum(holdersOf(chat).flatMap((holder) => (holder.archives ?? []).map((kind) => sizeOf(holder, kind))));
  return {
    counting: !counted.error && (!counted.chats || KINDS.some(({ kind }) => !ready(kind))),
    error: counted.error,
    ready,
    kindSize,
    total,
    chats,
    smaller,
    /** What Free up space takes of one kind. */
    kindFreeable: (kind: Kind) => (isWhole(kind) ? 0 : sum(all.flatMap(holdersOf).map((holder) => (holder.goes[kind] ? sizeOf(holder, kind) : 0)))),
    chatSize,
    holderSize,
    freeableIn,
    archiveFrees,
    freeable: (group?: Group) => sum(all.map((chat) => freeableIn(chat, group))),
    freeing,
    disk: counted.free,
    ...acts,
  };
}

const NONE: Counted = { sizes: {}, whole: {}, freeing: null };
const counted = store<Counted>(NONE);
const patch = (change: Partial<Counted>) => counted.set({ ...counted.get(), ...change });

// Kept while other pages show: a count goes on, and coming back starts no other.
let counting = 0;
let asked = false;

async function list(): Promise<Pick<Counted, "chats" | "free">> {
  const reply = await run(["storage"]);
  return { chats: reply.chats as Chat[], free: reply.free as number | null };
}

/** Counts it all, each part shown as it lands. */
function recount(): void {
  const mine = ++counting;
  asked = true;
  counted.set(NONE);
  const land = (asking: Promise<Partial<Counted> | (() => Partial<Counted>)>) =>
    asking.then(
      (change) => mine === counting && patch(typeof change === "function" ? change() : change),
      (cause: unknown) => {
        if (mine !== counting) return;
        const gone = errorText(cause) === "disconnected";
        // Counted again once it's back.
        if (gone) asked = false;
        patch({ error: gone ? "Brigadier isn't running" : errorText(cause) });
      },
    );
  void land(list());
  for (const kind of PER_CHAT) void land(run(["storage", kind]).then((reply) => () => ({ sizes: { ...counted.get().sizes, [kind]: reply.sizes as Record<string, number> } })));
  for (const kind of WHOLE) void land(run(["storage", kind]).then((reply) => () => ({ whole: { ...counted.get().whole, [kind]: reply.total as number } })));
}

/** Frees each chat and worker in `groups`, one by one; what Rust no longer lets go stays. */
async function free(groups: readonly Group[]): Promise<void> {
  if (counted.get().freeing) return;
  const now = storageOf(counted.get(), { free: () => {}, recount });
  const jobs = groups.flatMap((group) => [...now.chats, ...now.smaller].flatMap(holdersOf).map((holder) => ({ group, holder, size: sum(PER_CHAT.map((kind) => (holder.goes[kind] === group ? (counted.get().sizes[kind]?.[holder.id] ?? 0) : 0))) })));
  const asking = jobs.filter((job) => job.size > 0);
  const total = sum(asking.map((job) => job.size));
  let [done, freed] = [0, 0];
  const failed: string[] = [];
  patch({ freeing: { done, total } });
  for (const { group, holder, size } of asking) {
    try {
      const went = (await run(["storage", "free", group, holder.id])).went as Own[];
      const sizes = { ...counted.get().sizes };
      for (const kind of went) {
        freed += sizes[kind]?.[holder.id] ?? 0;
        sizes[kind] = { ...sizes[kind], [holder.id]: 0 };
      }
      patch({ sizes });
    } catch (cause) {
      const why = errorText(cause);
      failed.push(`“${holder.title || "New session"}”: ${why === "disconnected" ? "Brigadier isn't running" : why}`);
      if (why === "disconnected") break;
    }
    done += size;
    patch({ freeing: { done, total } });
  }
  patch({ freeing: null });
  if (failed.length > 0) {
    showToast(`Freed ${gb(freed)}. Couldn't free up ${failed.length === 1 ? failed[0] : `${failed.length} chats and workers, first ${failed[0]}`}`, { tone: "error" });
    // What it left half gone is counted anew.
    return recount();
  }
  showToast(`Freed ${gb(freed)}`);
  list().then(patch, (cause: unknown) => console.error(cause));
}

/** Counted as the page first shows, and again on Refresh. */
export function useStorage(): Storage {
  const online = Boolean(useDaemon().daemon);
  useEffect(() => {
    if (online && !asked) recount();
  }, [online]);
  return storageOf(counted.use(), { free: (groups) => void free(groups), recount });
}
