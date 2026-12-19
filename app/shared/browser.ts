// Web addresses as both apps' browsers take them: what's local, what's a page, what's a search.

/** Local development hosts: http there is the norm, not a warning. */
export const isLocalHost = (host: string): boolean => /^(localhost|.+\.localhost|.+\.test|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(host);

/** Only web URLs belong in the embedded browser. Local servers default to HTTP. */
export function webAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme) return scheme === "http" || scheme === "https" ? text : null;
  const host = text.split(/[/?#]/)[0] ?? "";
  const bareHost = host.startsWith("[") ? host.replace(/:\d+$/, "") : host.split(":")[0] ?? "";
  if (isLocalHost(bareHost)) {
    return `http://${text}`;
  }
  if (host.includes(".")) return `https://${text}`;
  // A single-label host (`devbox:3000`, `myserver/path`) is an internal machine, not a query;
  // a plain word without a port or path still searches.
  const single = /^(?!-)[a-z0-9-]+(?<!-)(:\d+)?$/i.exec(host);
  return single && (single[1] || text[host.length] === "/") ? `http://${text}` : null;
}

/** Blank input stays put; everything other than a web address is a Google query. */
export function browserAddress(typed: string): string | null {
  const text = typed.trim();
  return text ? webAddress(text) ?? `https://www.google.com/search?q=${encodeURIComponent(text)}` : null;
}

/** Hosts a local development server answers on: loopback addresses, `*.localhost`, and `*.test`. */
export function localUrl(url: string): boolean {
  try {
    return isLocalHost(new URL(url).hostname.toLowerCase());
  } catch {
    return false;
  }
}
