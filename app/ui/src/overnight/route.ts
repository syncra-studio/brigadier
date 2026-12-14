/* The Morning summary & comparison sheet: `#morning`, and `#morning/<sessionId>` focused on a run. */

const PREFIX = "#morning";

/** null off the page; "" on it with none focused; else the focused session id. */
export function morningPageOf(hash: string): string | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length + 1));
  } catch {
    return "";
  }
}

/** Opens the Morning summary & comparison sheet, optionally highlighting session `id`. */
export function openMorning(id?: string): void {
  window.location.hash = id ? `${PREFIX}/${encodeURIComponent(id)}` : PREFIX;
}
