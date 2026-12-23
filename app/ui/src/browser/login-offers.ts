// The app's half of saving a sign-in (main's browser/browserLogins.ts): which tab it was in, whether an agent holds that
// tab, and what Rust's vault says of it. The password stays in main: here it only passes from a claim to one call to Rust.
import { run, store } from "../onboarding/api";
import { getSettings } from "../settings/api";
import { loadVault } from "../settings/vault-modals";
import { guestPage } from "./layer";

type Login = { site: string; username: string; password: string };
type Seen = { from: number; offerId: string; gone?: true; site?: string; username?: string };
type Takes = { from: number; takesLogin: boolean };
/** A sign-in that worked, waiting for the user's answer; `itemId`: the saved login whose password it changes. */
export type SaveOffer = { id: string; tab: string; origin: string; site: string; username: string; itemId?: string };
export type OfferAnswer = "save" | "never" | "notNow";

/** The sign-ins' part of the browser's door (main's preload.ts). */
const shell = window.brigadierShell as typeof window.brigadierShell & {
  logins(op: "claim", args: { offerId: string }): Promise<Login | null>;
  logins(op: "dismiss", args: { offerId: string }): Promise<void>;
  onGuestLogin(listener: (details: Seen | Takes) => void): void;
};

const offers = store<SaveOffer[]>([]);
export const useSaveOffer = (tab: string): SaveOffer | undefined => offers.use().findLast((offer) => offer.tab === tab);

/** The pages with a box a saved login goes in, by guest: only there does the address bar show its key. */
const takesLogin = store<ReadonlySet<number>>(new Set());
export const useTakesLogin = takesLogin.use;

const credentials = (...args: string[]) => run(["browser", "-", "credentials", ...args]);
const claim = async (offerId: string) => {
  const login = await shell.logins("claim", { offerId });
  if (!login) throw new Error("This sign-in is no longer waiting to be saved.");
  return login;
};
/** Main forgets the password, and answers with `gone`, which takes the prompt down. */
const dismiss = (offerId: string) => shell.logins("dismiss", { offerId });

async function signedIn({ from, offerId, site: origin = "", username = "" }: Seen): Promise<void> {
  // None for a tab under an agent's shield: only the user's own sign-in is offered.
  const tab = guestPage(from)?.dataset.tab;
  if (!tab || getSettings()?.vault_enabled === false) return dismiss(offerId);
  try {
    const { password } = await claim(offerId);
    const found = await credentials("offer-check", JSON.stringify({ origin, username, secret: password }));
    if (found.status !== "save" && found.status !== "update") return await dismiss(offerId);
    // Main may have dropped it while Rust was asked: then it never shows.
    if (!(await shell.logins("claim", { offerId }))) return;
    offers.set([...offers.get(), { id: offerId, tab, origin, site: String(found.site), username, itemId: found.itemId }]);
  } catch (cause: unknown) {
    await dismiss(offerId);
    throw cause;
  }
}

shell?.onGuestLogin?.((seen) => {
  if ("takesLogin" in seen) {
    const pages = new Set(takesLogin.get());
    if (seen.takesLogin) pages.add(seen.from);
    else pages.delete(seen.from);
    takesLogin.set(pages);
  } else if (seen.gone) offers.set(offers.get().filter((offer) => offer.id !== seen.offerId));
  else signedIn(seen).catch((cause: unknown) => console.error("offering to save a sign-in failed", cause));
});

/** Does what the user chose; the offer stays up when that fails. */
export async function answerOffer(offer: SaveOffer, answer: OfferAnswer): Promise<void> {
  if (answer === "never") await credentials("never-save", offer.origin);
  if (answer === "save") {
    const { password } = await claim(offer.id);
    if (offer.itemId) await credentials("edit", offer.itemId, JSON.stringify({ secret: password }));
    else await credentials("save", JSON.stringify({ kind: "login", origin: offer.origin, username: offer.username, secret: password }));
    // The address bar's key asks again after any load of the vault (autofill.tsx).
    await loadVault();
  }
  await dismiss(offer.id);
}
