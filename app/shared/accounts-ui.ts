// An account's row as both apps' Settings › Providers say it: its title, its sign-in's words, whether work starts on it.
import { type Account, maskEmails, OWN_LOGIN, PROFILE_UNAVAILABLE } from "./accounts";

/** Work can start on it: signed in, its sign-in kept apart, its profile readable. */
export const usable = (account: Account) => account.check.signed_in === true && account.check.kept_apart !== false && !account.check.profile_unavailable;

/** Named by the user, not just its email. */
export const renamed = (account: Account) => account.name !== "" && account.name !== (account.check.email ?? null);

/** Its title: the name it was given, else its email, else the computer's own login or "Added account"; `show` masks
 * emails until the user shows them. */
export function titleOf(account: Account, show: (text: string) => string = maskEmails): string {
  const email = account.check.email ?? null;
  return renamed(account) ? show(account.name) : email ? show(email) : account.id === "" ? OWN_LOGIN : "Added account";
}

/** Its sign-in's words, which its row's line says after its email (`bare`: with no email, as the line is these alone). */
export function signInLine(account: Account, label: string): { words: string | null; bare: boolean } {
  const c = account.check;
  if (c.profile_unavailable) return { words: PROFILE_UNAVAILABLE, bare: true };
  if (!c.installed) return { words: `${label} isn't installed`, bare: true };
  if (account.sign_in?.running) return { words: "Signing in…", bare: false };
  if (c.signed_in !== true) return { words: c.error ? "Couldn't check sign-in" : account.external ? "Sign in from your terminal" : "Not signed in", bare: false };
  if (c.kept_apart === false) return { words: `${c.how} · sign-in kind isn't kept apart`, bare: false };
  return { words: c.how ?? null, bare: false };
}
