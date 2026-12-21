// Detects when a GitHub, GitLab or Bitbucket pull/merge request page cannot be shown because
// Brigadier's browser is signed out or signed in as another account (HTTP 401/403/404, redirect
// to a host/SSO sign-in page, or an SPA error screen). Nothing is injected into the page.
import type { WebContents } from "electron";

export type PrAccessIssue = {
  /** The PR/MR link the guest tried to open. */
  prUrl: string;
  /** Host name guessed from the PR link ("GitHub", "GitLab", "Bitbucket"). */
  host: string;
  /** "denied": HTTP 401/403/404 or host error page; "sign-in": redirected to login/SSO. */
  reason: "denied" | "sign-in";
};

const REDIRECT_WINDOW_MS = 8_000;

/** Known external identity providers that GitHub, GitLab and Bitbucket redirect to for sign-in or SSO. */
const IDP_HOSTS = new Set([
  "id.atlassian.com",
  "auth.atlassian.com",
  "accounts.google.com",
  "login.microsoftonline.com",
  "login.live.com",
  "appleid.apple.com",
  "idmsa.apple.com",
  "login.salesforce.com",
]);

const IDP_SUFFIXES = [
  ".okta.com",
  ".oktapreview.com",
  ".okta-emea.com",
  ".auth0.com",
  ".onelogin.com",
  ".duosecurity.com",
  ".pingidentity.com",
  ".pingone.com",
  ".jumpcloud.com",
];

function parsed(url: string): URL | null {
  try {
    const address = new URL(url);
    return address.protocol === "https:" || address.protocol === "http:" ? address : null;
  } catch {
    return null;
  }
}

/** Recognizes GitHub (and GHE), GitLab (any subgroup depth) and Bitbucket (Cloud & Server) PR/MR links. */
export function parsePrUrl(url: string): { host: string; hostname: string } | null {
  const address = parsed(url);
  if (!address) return null;
  const hostname = address.hostname.toLowerCase();
  const path = address.pathname;
  if (/^\/.+?\/-\/merge_requests\/\d+(?:\/|$)/.test(path)) return { host: "GitLab", hostname };
  if (hostname.includes("gitlab") && /^\/[^/]+\/[^/]+\/merge_requests\/\d+(?:\/|$)/.test(path)) return { host: "GitLab", hostname };
  if (/^\/[^/]+\/[^/]+\/pull-requests\/\d+(?:\/|$)/.test(path) || /^\/projects\/[^/]+\/repos\/[^/]+\/pull-requests\/\d+(?:\/|$)/.test(path)) {
    return { host: "Bitbucket", hostname };
  }
  if (/^\/[^/]+\/[^/]+\/pull\/\d+(?:\/|$)/.test(path)) return { host: "GitHub", hostname };
  return null;
}

/** Whether `url` is a sign-in or SSO page reached after requesting a PR on `prHostname`. */
export function isAuthRedirect(url: string, prHostname: string): boolean {
  const address = parsed(url);
  if (!address) return false;
  const host = address.hostname.toLowerCase();
  const path = address.pathname.toLowerCase();
  if (IDP_HOSTS.has(host) || IDP_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.endsWith(".atlassian.com") && /^\/(login|signin|authorize)(\/|$)/.test(path)) return true;
  const sameSite = host === prHostname || host.endsWith(`.${prHostname}`);
  if (sameSite) {
    if (/^\/(login|signin|sign_in|sign-in|session|sessions|sso|saml|auth|oauth|j_atl_security_check)(\/|$)/.test(path)) return true;
    if (/^\/users\/(sign_in|auth)(\/|$)/.test(path) || /^\/groups\/.+\/-\/saml\/sso(\/|$)/.test(path)) return true;
    if (/^\/(orgs|enterprises)\/[^/]+\/sso(\/|$)/.test(path)) return true;
    if (/^\/account\/signin(\/|$)/.test(path) || /^\/plugins\/servlet\/sso/.test(path)) return true;
  }
  if (/(^|\/)(login|signin|sign-in|sign_in|sso|saml|oauth|authorize|adfs|idp)(\/|$)/.test(path)) return true;
  const params = address.searchParams;
  if (params.has("SAMLRequest")) return true;
  for (const key of ["return_to", "redirect_uri", "continue", "next", "redirect"]) {
    const val = params.get(key);
    if (val && (val.includes(prHostname) || /\/(pull|pull-requests|merge_requests)\/\d+/.test(val))) return true;
  }
  return false;
}

/** Fallback for SPA hosts (e.g. Bitbucket Cloud) that serve HTTP 200 then render an access-denied or 404 screen. */
export function isHostErrorTitle(title: string, url: string): boolean {
  if (!parsePrUrl(url)) return false;
  const text = title.trim();
  if (!text || /[#!]\d+\b/.test(text)) return false;
  if (/^(page not found|not found|access denied|resource not found|repository not found|forbidden|unauthorized|404|403|sign in)\b/i.test(text)) return true;
  return /\b(access denied|resource not found|repository not found)\s+(?:—|–|-|·|\|)\s*bitbucket/i.test(text);
}

const sameIssue = (a: PrAccessIssue | null, b: PrAccessIssue | null): boolean =>
  a === b || (a !== null && b !== null && a.prUrl === b.prUrl && a.host === b.host && a.reason === b.reason);

/** Watches a tab's guest for PR/MR access failures and notifies its host page. */
export function watchPrAccess(
  contents: WebContents,
  hasSignInField: () => Promise<boolean>,
  tell: (seen: { prAccess: PrAccessIssue | null }) => void,
): void {
  let target: { url: string; host: string; hostname: string; at: number } | null = null;
  let issue: PrAccessIssue | null = null;

  const send = (next: PrAccessIssue | null, force = false) => {
    const changed = !sameIssue(issue, next);
    issue = next;
    if (force || changed) tell({ prAccess: next });
  };

  contents.on("did-start-navigation", (_event, url, isInPlace, isMainFrame) => {
    if (!isMainFrame || isInPlace) return;
    const pr = parsePrUrl(url);
    if (pr) {
      target = { url, host: pr.host, hostname: pr.hostname, at: Date.now() };
      send(null);
      return;
    }
    if (!target) return;
    if (isAuthRedirect(url, target.hostname)) return;
    const nextHost = parsed(url)?.hostname.toLowerCase();
    // Keep target briefly across cross-host hops in case a custom corporate IdP redirects through an unknown domain.
    if (nextHost && nextHost !== target.hostname && Date.now() - target.at < REDIRECT_WINDOW_MS) return;
    target = null;
    send(null);
  });

  contents.on("did-navigate", (_event, url, httpResponseCode) => {
    const pr = parsePrUrl(url);
    if (pr) {
      target = { url, host: pr.host, hostname: pr.hostname, at: Date.now() };
      if (httpResponseCode === 401 || httpResponseCode === 403 || httpResponseCode === 404) {
        send({ prUrl: url, host: pr.host, reason: "denied" });
      } else {
        send(null);
      }
      return;
    }
    if (!target) return void send(null);
    if (isAuthRedirect(url, target.hostname)) {
      send({ prUrl: target.url, host: target.host, reason: "sign-in" });
      return;
    }
    if (httpResponseCode === 401 || httpResponseCode === 403 || httpResponseCode === 404) {
      send({ prUrl: target.url, host: target.host, reason: "denied" });
      return;
    }
    if (Date.now() - target.at >= REDIRECT_WINDOW_MS) {
      target = null;
      send(null);
    }
  });

  contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
    if (!isMainFrame) return;
    if (!parsePrUrl(url) && (!target || !isAuthRedirect(url, target.hostname))) {
      target = null;
      send(null);
    }
  });

  contents.on("did-finish-load", () => {
    // Re-send after dom-ready so a brand-new tab or Peek (whose first did-navigate raced page.ready) always hears it.
    if (issue) return void send(issue, true);
    if (!target) return;
    const url = contents.getURL();
    if (parsePrUrl(url)) {
      if (isHostErrorTitle(contents.getTitle(), url)) send({ prUrl: target.url, host: target.host, reason: "denied" }, true);
      return;
    }
    if (isAuthRedirect(url, target.hostname)) {
      send({ prUrl: target.url, host: target.host, reason: "sign-in" }, true);
      return;
    }
    const pending = target;
    void hasSignInField().then((found) => {
      if (contents.isDestroyed() || target !== pending) return;
      if (found) send({ prUrl: pending.url, host: pending.host, reason: "sign-in" }, true);
      else target = null;
    });
  });

  contents.on("page-title-updated", (_event, title) => {
    if (!target || issue) return;
    const url = contents.getURL();
    if (parsePrUrl(url) && isHostErrorTitle(title, url)) send({ prUrl: target.url, host: target.host, reason: "denied" }, true);
  });

  contents.once("destroyed", () => {
    if (issue) tell({ prAccess: null });
  });
}
