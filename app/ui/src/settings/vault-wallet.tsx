// Brigadier Vault's addresses and payment cards: their rows on an item's page and their part of its form. Each field
// goes by its web autocomplete name, as Rust keeps it (crates/cli/src/browser/vault/wallet.rs).
import { type ReactNode } from "react";

import { CopyButton } from "../components/copy-button";
import { Input } from "../components/input";
import { Select } from "../components/select";
import { Textarea } from "../components/textarea";
import type { VaultItem } from "./vault-modals";

export type Details = Partial<Record<string, string>>;

const ADDRESS = [
  ["name", "Full name"],
  ["organization", "Company"],
  ["street-address", "Street"],
  ["address-level2", "City"],
  ["address-level1", "State or region"],
  ["postal-code", "Postal code"],
  ["country", "Country"],
  ["tel", "Phone"],
  ["email", "Email"],
] as const;

const COUNTRIES =
  "AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW".split(" ");
const regions = new Intl.DisplayNames(undefined, { type: "region", fallback: "code" });
/** A country's name; what isn't a country code stays as it is. */
const countryName = (code: string) => (/^[A-Z]{2}$/.test(code) ? (regions.of(code) ?? code) : code);
const COUNTRY_OPTIONS = COUNTRIES.map((value) => ({ value, label: countryName(value) })).sort((a, b) => a.label.localeCompare(b.label));

const MONTHS = Array.from({ length: 12 }, (_, at) => String(at + 1).padStart(2, "0"));
const THIS_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: 21 }, (_, at) => String(THIS_YEAR + at));

/** `own` too when the list lacks it: an imported card may have run out years ago. */
const optionsOf = (values: string[], own: string | undefined) => [...(own && !values.includes(own) ? [own] : []), ...values].map((value) => ({ value, label: value }));

export const expiryOf = (details: Details | undefined) => {
  const [month, year] = [details?.["cc-exp-month"], details?.["cc-exp-year"]];
  return month && year ? `${month}/${year.slice(-2)}` : (month ?? year ?? "");
};
/** What a list says under an item's name. */
export function lineOf({ kind, label, username, site, details, last4 }: VaultItem): string {
  if (kind === "card") {
    const number = last4 && !label.includes(last4) && `•••• ${last4}`;
    return [number, expiryOf(details) && `Expires ${expiryOf(details)}`].filter(Boolean).join(" · ") || "Payment card";
  }
  if (kind === "address") return details?.["street-address"]?.split("\n")[0] ?? "Address";
  return username || site || kind;
}
/** A card number in fours. */
export const grouped = (number: string) => (/^\d{12,19}$/.test(number) ? number.replace(/(\d{4})(?=\d)/g, "$1 ") : number);
/** A card number before it's revealed. */
export const hiddenNumber = (item: VaultItem) => `•••• •••• •••• ${item.last4 ?? "••••"}`;

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-11 items-center gap-3 px-4 py-2">
      <span className="w-24 shrink-0 text-xs text-quiet-foreground">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">{children}</div>
    </div>
  );
}

/** What an address or card says beside its number. A security code stays hidden until `revealed` has it. */
export function WalletRows({ item, revealed }: { item: VaultItem; revealed: Details | null }) {
  const { details = {} } = item;
  if (item.kind === "card") {
    const expiry = expiryOf(details);
    return (
      <>
        {details["cc-name"] && (
          <Field label="Name on card">
            <span className="min-w-0 flex-1 truncate">{details["cc-name"]}</span>
            <CopyButton text={details["cc-name"]} tooltip="Copy name" />
          </Field>
        )}
        {expiry && <Field label="Expires">{expiry}</Field>}
        {item.hasCode && (
          <Field label="Security code">
            <span className="font-mono">{revealed?.["cc-csc"] ?? "•••"}</span>
          </Field>
        )}
      </>
    );
  }
  return ADDRESS.map(([name, label]) => {
    const value = details[name];
    if (!value) return null;
    const shown = name === "country" ? countryName(value) : value;
    return (
      <Field key={name} label={label}>
        <span className="min-w-0 flex-1 whitespace-pre-line">{shown}</span>
        <CopyButton text={shown} tooltip={`Copy ${label.toLowerCase()}`} />
      </Field>
    );
  });
}

/** An address says more than its country. */
export const isAddress = (details: Details) => ADDRESS.some(([name]) => name !== "country" && details[name]?.trim());

/** An address's fields, or a card's beside its number. `shown`: the security code can be read. */
export function WalletForm({ kind, details, shown = false, disabled, onChange }: { kind: "address" | "card"; details: Details; shown?: boolean; disabled?: boolean; onChange: (details: Details) => void }) {
  const set = (name: string) => (value: string) => onChange({ ...details, [name]: value });
  if (kind === "card") {
    return (
      <>
        <Input value={details["cc-name"] ?? ""} onChange={(event) => set("cc-name")(event.target.value)} placeholder="Name on card" aria-label="Name on card" autoComplete="off" disabled={disabled} />
        <div className="flex items-center gap-1.5">
          <Select label="Expiry month" value={details["cc-exp-month"] ?? ""} options={optionsOf(MONTHS, details["cc-exp-month"])} onChange={set("cc-exp-month")} placeholder="Month" align="start" disabled={disabled} />
          <Select label="Expiry year" value={details["cc-exp-year"] ?? ""} options={optionsOf(YEARS, details["cc-exp-year"])} onChange={set("cc-exp-year")} placeholder="Year" align="start" disabled={disabled} />
          <Input
            type={shown ? "text" : "password"}
            inputMode="numeric"
            maxLength={4}
            value={details["cc-csc"] ?? ""}
            onChange={(event) => set("cc-csc")(event.target.value)}
            placeholder="Security code (optional)"
            aria-label="Security code"
            autoComplete="off"
            disabled={disabled}
          />
        </div>
      </>
    );
  }
  const own = details.country;
  return ADDRESS.map(([name, label]) => {
    if (name === "street-address") {
      return <Textarea key={name} value={details[name] ?? ""} onChange={(event) => set(name)(event.target.value)} placeholder={label} aria-label={label} rows={2} />;
    }
    if (name === "country") {
      const options = own && !COUNTRIES.includes(own) ? [{ value: own, label: own }, ...COUNTRY_OPTIONS] : COUNTRY_OPTIONS;
      return <Select key={name} label={label} value={own ?? ""} options={options} onChange={set(name)} placeholder={label} align="start" />;
    }
    return <Input key={name} value={details[name] ?? ""} onChange={(event) => set(name)(event.target.value)} placeholder={label} aria-label={label} autoComplete="off" />;
  });
}
