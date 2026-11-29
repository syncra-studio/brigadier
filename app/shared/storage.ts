// Settings › Storage as Rust's `storage` measures it, and the words both apps say of it: the desktop's
// (settings/storage*.ts*) and the phone's (mobile/src/settings/Storage.tsx) [D103].

/** What Rust measures for Settings › Storage, in bytes. */
export type Kind = "worktrees" | "build" | "temp" | "history" | Whole;
/** The kinds no chat holds. */
export type Whole = "browser" | "programs";
export type Own = Exclude<Kind, Whole>;
/** The two things Free up space takes: live chats' finished workers' build files, and archived chats' leftovers. */
export type Group = "build" | "left";
/** A chat's own files, or one of its workers'. `goes`: the kinds Rust says can go now, each with its group; `archives`: those its archive would let go. */
export type Holder = { id: string; title: string; archived: boolean; worker: boolean; working: boolean; unmerged: boolean; goes: Partial<Record<Own, Group>>; archives?: Own[] };
export type Chat = Holder & { project: string | null; workers: Holder[] };

/** The Storage page's rows, for Settings search. */
export const STORAGE_ROWS = {
  free: { label: "Free up space", description: "Finished workers' build files and leftovers of archived chats" },
  kinds: { label: "What it is", description: "Build files, worktrees, temp files, chat history, browser data and Brigadier's programs" },
  archive: { label: "Archive to free more", description: "Chats nothing is working in, and how much archiving each would free" },
} as const;

export const GROUPS: { group: Group; label: string; line: string }[] = [
  { group: "build", label: "Finished workers' build files", line: "The next build makes them again. Their code stays." },
  { group: "left", label: "Leftovers of archived chats", line: "Build files, temp files, and worktrees with nothing unmerged. Unarchive makes the worktree again." },
];

/** The kinds each chat holds. */
export const PER_CHAT: readonly Own[] = ["build", "worktrees", "temp", "history"];

const GB = 1e9;
export const gb = (size: number) => (size >= 0.95 * GB ? `${(size / GB).toFixed(1)} GB` : `${Math.round(size / 1e6)} MB`);
