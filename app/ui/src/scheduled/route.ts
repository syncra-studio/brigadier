/* The Scheduled page: `#scheduled`, and `#scheduled/<id>` with a schedule picked. */

import { openInPlace } from "../sidebar/in-place";

const PREFIX = "#scheduled";

/** null off the page; "" on it with none picked; else the picked schedule's id. */
export function scheduledPageOf(hash: string): string | null {
  if (hash === PREFIX) return "";
  if (!hash.startsWith(`${PREFIX}/`)) return null;
  try {
    return decodeURIComponent(hash.slice(PREFIX.length + 1));
  } catch {
    return "";
  }
}

/** Opens the page, on schedule `id` where given: in the Library's pane where it shows, else the sheet. */
export function openScheduled(id?: string): void {
  if (scheduledPageOf(window.location.hash) === null && openInPlace("scheduled", id ?? "")) return;
  window.location.hash = id ? `${PREFIX}/${encodeURIComponent(id)}` : PREFIX;
}
