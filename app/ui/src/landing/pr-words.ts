export { ago, STATE_WORDS } from "../../../shared/prs";

/** "2m 13s", "31s". */
export function duration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

/** A read younger than the watch's quickest pace isn't asked again on open or focus [D207]. */
export const FRESH_MS = 30_000;
