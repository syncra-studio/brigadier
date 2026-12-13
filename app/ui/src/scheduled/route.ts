/* The Scheduled page: `#scheduled`, and `#scheduled/<id>` with a schedule picked. */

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

export const openScheduled = (id?: string) => void (window.location.hash = id ? `${PREFIX}/${encodeURIComponent(id)}` : PREFIX);
