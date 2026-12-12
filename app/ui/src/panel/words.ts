/* The right panel's words, written from what Rust sends [D65]. */

import { ago } from "../../../shared/rows";
import { plural } from "../../../shared/words";
import { baseName } from "../../../shared/files";

export { ago, baseName, plural };

export type Tone = "quiet" | "good" | "warn" | "bad";

/** "14:32", the watch's clock time. */
export const clock = (atMs: number) => new Date(atMs).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
