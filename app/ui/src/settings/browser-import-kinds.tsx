// What an import can bring: each kind's words, which of them a browser offers and why another can't come, and how far along it is.
import type { ReactNode } from "react";

import type { ImportKind, ImportProgress, ListedSource } from "../browser/imports";
import { CheckboxRow } from "../components/checkbox-row";
import { Globe, Key, Link, Search } from "../icons";
import { Camera, CreditCard, MapPin } from "../icons/browser";
import { History } from "../icons/note";
import { Pin } from "../icons/sidebar";

/** Each kind's name, what one and many of it are called, and what to do about what stayed behind. In the order shown. */
export const KINDS: Record<ImportKind, { label: string; one: string; many: string; todo: (browser: string) => string }> = {
  cookies: { label: "Sign-ins & cookies", one: "cookie", many: "cookies", todo: () => "If a site asks, sign in again here." },
  siteData: { label: "Site data", one: "set of site data", many: "sets of site data", todo: () => "If a site asks, sign in again here." },
  passwords: { label: "Saved passwords", one: "password", many: "passwords", todo: (browser) => `Still in ${browser}: save it here when you next sign in.` },
  addresses: { label: "Addresses", one: "address", many: "addresses", todo: (browser) => `Still in ${browser}: add it in Settings › Brigadier Vault.` },
  cards: { label: "Payment cards", one: "card", many: "cards", todo: (browser) => `Still in ${browser}: add it in Settings › Brigadier Vault.` },
  bookmarks: { label: "Bookmarks", one: "bookmark", many: "bookmarks", todo: (browser) => `Still in ${browser} if you need them.` },
  tabs: { label: "Open tabs & pins", one: "tab", many: "tabs", todo: (browser) => `Still in ${browser} if you need them.` },
  permissions: { label: "Site permissions", one: "site permission", many: "site permissions", todo: () => "The site asks again here." },
  searchEngines: { label: "Search engines", one: "search engine", many: "search engines", todo: (browser) => `Still in ${browser} if you need them.` },
  history: { label: "Browsing history", one: "page", many: "pages", todo: (browser) => `Still in ${browser} if you need them.` },
};

/** The kinds the user picks from; site data comes with the sign-ins. */
export type Pick = Exclude<ImportKind, "siteData">;
export const PICKS: { kind: Pick; icon: ReactNode }[] = [
  { kind: "cookies", icon: <Globe className="size-4" /> },
  { kind: "passwords", icon: <Key className="size-4" /> },
  { kind: "addresses", icon: <MapPin className="size-4" /> },
  { kind: "cards", icon: <CreditCard className="size-4" /> },
  { kind: "bookmarks", icon: <Link className="size-4" /> },
  { kind: "tabs", icon: <Pin className="size-4" /> },
  { kind: "permissions", icon: <Camera className="size-4" /> },
  { kind: "searchEngines", icon: <Search className="size-4" /> },
  { kind: "history", icon: <History className="size-4" /> },
];
export const ALL: Record<Pick, boolean> = { cookies: true, passwords: true, addresses: true, cards: true, bookmarks: true, tabs: true, permissions: true, searchEngines: true, history: true };

/** Its sign-ins, passwords and cards are locked with a key Brigadier can't have. */
export const keyless = (source: ListedSource) => source.family === "chromium" && (!source.signIns || source.state === "noKeychainKey");

/** The kinds `source` can bring: Safari's export file has no sign-ins, and Safari itself keeps its passwords to that file. */
export function offered(source: ListedSource, zip: boolean): Pick[] {
  if (zip) return ["passwords", "cards", "bookmarks", "history"];
  const some = (has: (profile: ListedSource["profiles"][number]) => boolean) => source.profiles.some(has);
  // Orion and DuckDuckGo keep their tabs, permissions and search engines in a form Brigadier doesn't read.
  const readable = source.key !== "orion" && source.key !== "duckduckgo";
  const kinds: Record<Pick, boolean> = {
    cookies: !keyless(source) && source.signIns && some((each) => each.hasCookies !== false && each.cookies !== 0),
    passwords: !keyless(source) && !source.supportsZip && some((each) => each.hasPasswords === true),
    addresses: some((each) => each.hasWallet === true),
    cards: !keyless(source) && some((each) => each.hasWallet === true),
    bookmarks: some((each) => each.hasBookmarks === true),
    tabs: readable && some(() => true),
    permissions: readable && some(() => true),
    searchEngines: readable && some(() => true),
    history: some((each) => each.hasHistory === true),
  };
  return PICKS.map(({ kind }) => kind).filter((kind) => kinds[kind]);
}

/** The kinds it has that can't come over this way, and why. */
export function missing(source: ListedSource, zip: boolean): Partial<Record<Pick, string>> {
  if (zip) return { cookies: "Not in Safari's export file. Read Safari directly to bring them." };
  if (source.supportsZip) return { passwords: "Only in Safari's export file.", cards: "Only in Safari's export file." };
  if (!keyless(source)) return {};
  const locked = `Locked with a key Brigadier can't get.`;
  return {
    cookies: `${locked} Sign in again here.`,
    passwords: `${locked} Export them to a file there, then import it in Settings › Brigadier Vault.`,
    ...(source.profiles.some((each) => each.hasWallet) ? { cards: `${locked} Add them in Settings › Brigadier Vault.` } : {}),
  };
}

const number = new Intl.NumberFormat();

/** What's coming over right now, by kind, and from which profile when there are several. */
export function progressLine({ type, done, total, profileName, index = 0, count = 1 }: ImportProgress, browser: string): string {
  const from = count > 1 && profileName ? `${profileName} (${index + 1} of ${count}) · ` : "";
  if (type === "reading") return `${from}Reading what ${browser} has…`;
  const label = KINDS[type].label;
  return `${from}${label}…${total ? ` ${number.format(done ?? 0)} of ${number.format(total)}` : ""}`;
}

/** Safari itself was picked and macOS hasn't let Brigadier in yet, so what it holds isn't known. */
export const needsAccess = (source: ListedSource, zip: boolean) => !zip && source.state === "needsFullDiskAccess";

/** The order importProfile brings the kinds in. */
export const STEPS: ImportProgress["type"][] = ["reading", "history", "bookmarks", "tabs", "permissions", "searchEngines", "siteData", "cookies", "passwords", "addresses", "cards"];

/** How far along the bar is, over every profile. */
export function importShare({ type, done = 0, total = 0, index = 0, count = 1 }: ImportProgress): number {
  const within = (STEPS.indexOf(type) + (total > 0 ? done / total : 0.5)) / STEPS.length;
  return ((index + within) / count) * 100;
}

/** One kind of data in the confirm list: its icon and checkbox, or why it can't come over (`unavailable`). */
export function DataRow({ icon, label, unavailable, checked, onCheckedChange }: { icon: ReactNode; label: string; unavailable?: string; checked: boolean; onCheckedChange: (next: boolean) => void }) {
  return (
    <div className="flex items-center gap-3.5 px-4 py-3">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control bg-fill-subtle text-muted-foreground">
        {icon}
      </span>
      <CheckboxRow label={label} note={unavailable} disabled={Boolean(unavailable)} checked={checked} onCheckedChange={onCheckedChange} />
    </div>
  );
}
