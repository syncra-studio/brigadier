import type { Freshness } from "./update";

/**
 * What the checkout really is, from Rust (2.37) [D1187]: its folder gone (and whether Restore can bring it back), a
 * detached HEAD's short id, the branch it's on, and the base's freshness.
 */
export type Truth = { missing: boolean; freed?: boolean; restorable: boolean; branch: string | null; head: string | null; detached: string | null; base: Freshness | null };

/** A repo of a folder chat's folder, as `source <id> repos` gives it [D494, D341]: `claimed`, its own copy. */
export type TouchedRepo = { name: string; claimed: boolean; changed: boolean; branch: string | null; added: number; removed: number };

export type Branch = { name: string; remote: boolean; atMs: number; author: string; subject: string };
