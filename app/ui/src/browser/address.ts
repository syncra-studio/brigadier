import { isLocalHost } from "../../../shared/browser";

export { browserAddress, isLocalHost, searchOf, webAddress } from "../../../shared/browser";

/**
 * What the address bar shows while nobody types in it: the site without `https://` or `www.`,
 * and with Show full URL on its path, query and fragment too (a bare `/` path dropped). The
 * whole URL shows once the field is focused. Other addresses (about:blank) show as they are.
 */
export function shownAddress(url: string, full: boolean): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return url;
  const site = parsed.host.replace(/^www\./i, "");
  if (!full) return site;
  const rest = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  return rest === "/" ? site : site + rest;
}

/**
 * How the site information button reads a page: https is secure; http is not, unless the page
 * is on this computer; anything else (the New tab page, about:blank) has no site to describe.
 */
export function siteSecurity(url: string): "secure" | "insecure" | "local" | null {
  try {
    const { protocol, hostname } = new URL(url);
    if (protocol === "https:") return "secure";
    if (protocol === "http:") return isLocalHost(hostname) ? "local" : "insecure";
    return null;
  } catch {
    return null;
  }
}
