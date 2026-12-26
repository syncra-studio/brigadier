// Web addresses as both apps' browsers take them: what's local, what's a page, what's a search.

/** Local development hosts: http there is the norm, not a warning. */
export const isLocalHost = (host: string): boolean => /^(localhost|.+\.localhost|.+\.test|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])$/i.test(host);

/** Endings of a file's or code's name that no site has: `index.html`, `app.tsx` and `package.json` search. */
const FILE_ENDING = /\.(js|mjs|cjs|jsx|ts|tsx|json|html?|css|scss|vue|txt|csv|xml|ya?ml|toml|lock|log|env|sql|png|jpe?g|gif|svg|webp|pdf|docx?|xlsx?|pptx?|exe|dmg|php|rb|java|swift|cpp|kt)$/i;

/** Whether `host`, dots and all, can be a site's: an IP address, or a name whose last part is a real ending's shape. */
function siteName(host: string): boolean {
  if (/^\d+(\.\d+){3}$/.test(host)) return host.split(".").every((part) => Number(part) < 256);
  const parts = host.replace(/\.$/, "").split(".");
  // `Node.js`, `3.5`, `e.g.` and `wait...` are words.
  return parts.length > 1 && parts.every((part) => /^[\p{L}\p{M}\p{N}_-]+$/u.test(part) && !/^-|-$/.test(part)) && /^(\p{L}[\p{L}\p{M}]+|xn--.+)$/iu.test(parts.at(-1)!) && !FILE_ENDING.test(host);
}

/** Only web URLs belong in the embedded browser. Local servers default to HTTP. */
export function webAddress(typed: string): string | null {
  const text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme) return scheme === "http" || scheme === "https" ? text : null;
  const start = text.split(/[/?#]/)[0] ?? "";
  // A name and password before the site is still an address, never sent to a search; `name@site` alone is an email.
  const login = /^[^@:]+:.*@/.exec(start)?.[0] ?? "";
  const host = start.slice(login.length);
  const bareHost = host.replace(/:\d+$/, "");
  if (isLocalHost(bareHost)) {
    return `http://${text}`;
  }
  if (siteName(bareHost)) return `https://${text}`;
  // A single-label host (`devbox:3000`, `myserver/path`) is an internal machine, not a query;
  // a plain word without a port or path still searches, as do `24/7` and `12:30`.
  const single = /^(?!-)[a-z0-9-]+(?<!-)(:\d+)?$/i.exec(host);
  return single && /[a-z]/i.test(host) && (single[1] || text[start.length] === "/") ? `http://${text}` : null;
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
