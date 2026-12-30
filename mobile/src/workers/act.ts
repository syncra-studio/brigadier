// The user's End, Pause and Resume of a session's workers, apart from the sheet so a thread row can use it.
import { forMac } from "../compose/state";

export type How = "stop" | "pause" | "resume";

/** Rust does each and logs "You ended …", "Paused …" or "Resumed …" in the parent. */
export const actOn = (parent: string, how: How, ids: readonly string[]) => forMac().run(["workers", parent, how, ...ids]);
