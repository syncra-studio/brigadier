// Every guest frame, in its own isolated world: whether it has an address or a payment card form, which is when the
// address bar's key offers one, and the fill itself, asked for by main (browserFillSecret.ts). It runs in each frame, a
// payment provider's from another site too, so a card's values go only to the frame that has the box, never to its page
// around it. A card goes in only where the frame and all it's in are secure: https or this Mac.
import { ipcRenderer } from "electron";

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type Values = Partial<Record<string, string>>;
type Asked = { id: string; origin: string; values: Values };

const LOOK_WAIT_MS = 200;
/** A page swaps its states, and other boxes, for the country picked. */
const COUNTRY_WAIT_MS = 300;

/** The autocomplete names filled here; `country-name` and the like are read as their plain one. */
const NAMES = new Set([
  "name", "given-name", "family-name", "organization", "street-address", "address-line1", "address-line2", "address-line3",
  "address-level1", "address-level2", "postal-code", "country", "tel", "email",
  "cc-name", "cc-given-name", "cc-family-name", "cc-number", "cc-exp", "cc-exp-month", "cc-exp-year", "cc-csc",
]);
const SAME: Values = { "country-name": "country", "tel-national": "tel" };

/** What a box with no autocomplete name takes, by its own words; the first that fits. */
const HINTS: [RegExp, string | null][] = [
  [/coupon|promo|voucher|gift|discount|search|user ?name|captcha|password|one ?time|otp/, null],
  [/\bcv[cvn]2?\b|\bcsc\b|\bcid\b|security code|card (verification|code)/, "cc-csc"],
  [/\b(exp\w*|card|cc) ?(date )?(month|mm|mo)\b/, "cc-exp-month"],
  [/\b(exp\w*|card|cc) ?(date )?(year|yy|yyyy|yr)\b/, "cc-exp-year"],
  [/\bexp(iry|iration|ires|date)?\b|\bmm ?\/ ?yy/, "cc-exp"],
  [/name on (the )?card|card ?holder|\b(cc|card) ?name|\bccname/, "cc-name"],
  [/\b(credit |debit )?card ?(number|num|no)\b|\bcc ?(number|num|no)\b|\bpan\b/, "cc-number"],
  [/e-?mail/, "email"],
  [/phone|mobile|\btel\b/, "tel"],
  [/\bzip|post(al)? ?code|\bpostal\b/, "postal-code"],
  [/country/, "country"],
  [/\b(state|province|region|county)\b/, "address-level1"],
  [/\b(city|town|locality|suburb)\b/, "address-level2"],
  [/address ?(line)? ?2\b|\b(apt|apartment|suite|unit)\b/, "address-line2"],
  [/address ?(line)? ?3\b/, "address-line3"],
  [/\bstreet\b|address ?(line)? ?1\b|\baddress\b/, "address-line1"],
  [/\b(company|organi[sz]ation|business)\b/, "organization"],
  [/\b(first|given) ?name|\bforename/, "given-name"],
  [/\b(last|family) ?name|\bsurname/, "family-name"],
  [/\bfull ?name|\byour name|\brecipient|\bname\b/, "name"],
];
const TYPES = new Set(["", "text", "tel", "email", "number", "password", "month"]);

const shown = (field: Element) =>
  field.getAttribute("aria-hidden") !== "true" && field.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && field.getBoundingClientRect().width > 1;

/** The section a page puts a box in, such as `shipping`, and the name it goes by there; no name when it takes none of ours. */
function meaning(field: Field): { name: string | null; section: string } {
  const words = (field.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const section = words.filter((word) => word === "shipping" || word === "billing" || word.startsWith("section-")).join(" ");
  const last = words.at(-1) ?? "";
  const named = SAME[last] ?? last;
  if (NAMES.has(named)) return { name: named, section };
  if (last && !["on", "off", "nope", "new-password"].includes(last) && last !== section) return { name: null, section };
  const own = [field.name, field.id, field.getAttribute("aria-label"), field.getAttribute("placeholder"), field.labels?.[0]?.textContent]
    .join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[\s_\-[\].:*]+/g, " ").toLowerCase();
  return { name: HINTS.find(([hint]) => hint.test(own))?.[1] ?? null, section };
}

/** Every box under `root` that shows, open shadow roots included, in document order. */
function* boxes(root: ParentNode): Generator<Field> {
  for (const element of root.querySelectorAll("*")) {
    if (element.shadowRoot) yield* boxes(element.shadowRoot);
    const field = element instanceof HTMLSelectElement || element instanceof HTMLTextAreaElement || (element instanceof HTMLInputElement && TYPES.has(element.getAttribute("type")?.toLowerCase() ?? ""));
    if (field && !(element as Field).disabled && !(element as HTMLInputElement).readOnly && shown(element)) yield element as Field;
  }
}

type Known = { field: Field; name: string; section: string };
const known = (): Known[] =>
  [...boxes(document)].flatMap((field) => {
    const { name, section } = meaning(field);
    return name ? [{ field, name, section }] : [];
  });

/** Whether these boxes take an address: a postal code alone may look up a shop, or go with a card. */
const isPlace = (form: Known[]) => {
  const has = (name: string) => form.some((each) => each.name === name);
  return has("street-address") || has("address-line1") || (has("postal-code") && has("address-level2"));
};
const ofCard = ({ name }: Known) => name.startsWith("cc-");

/** The box the user was last in: of two addresses on a page, theirs is the one filled. */
let entered: EventTarget | null = null;

/** The boxes of one form: a card's anywhere in the frame, or the first that takes an address. */
function formOf(card: boolean): Known[] {
  const all = known().filter((each) => ofCard(each) === card);
  if (card) return all;
  const last = all.find(({ field }) => field === entered);
  const of = (at: Known) => all.filter(({ field, section }) => field.form === at.field.form && (!section || !at.section || section === at.section));
  return [...(last ? [last] : []), ...all].map(of).find(isPlace) ?? [];
}

/** What a frame says it takes. A lone expiry or name isn't a card's form, but a code's own frame is part of one. */
function takes(): string[] {
  const card = window.isSecureContext && formOf(true).some(({ name }) => name === "cc-number" || name === "cc-csc");
  return [...(formOf(false).length > 0 ? ["address"] : []), ...(card ? ["card"] : [])];
}

let told = "";
function tell(gone = false): void {
  const now = gone ? [] : takes();
  if (now.join() === told) return;
  told = now.join();
  ipcRenderer.send("brigadier:guest-takes-form", now);
}

const bare = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

function countryNames(code: string): string[] {
  if (!/^[A-Z]{2}$/.test(code)) return [code];
  const locales = [document.documentElement.lang, navigator.language, "en"].filter(Boolean);
  return [...locales.flatMap((locale) => {
    try {
      return new Intl.DisplayNames(locale, { type: "region" }).of(code) ?? [];
    } catch {
      return [];
    }
  }), code];
}

/** The ways `name`'s value may be written, the likeliest for `field` first; none when it isn't known. */
function written(name: string, field: Field, values: Values, form: Known[]): string[] {
  const own = values[name];
  const has = (other: string) => form.some((each) => each.name === other);
  const room = field instanceof HTMLInputElement && field.maxLength > 0 ? field.maxLength : Infinity;
  const hint = `${field.getAttribute("placeholder") ?? ""} ${field.labels?.[0]?.textContent ?? ""}`.toLowerCase();
  const lines = (values["street-address"] ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  const first = (full = "") => full.trim().split(/\s+/).slice(0, -1).join(" ") || full.trim();
  const last = (full = "") => full.trim().split(/\s+/).slice(1).at(-1) ?? "";
  const month = values["cc-exp-month"] ?? "", year = values["cc-exp-year"] ?? "";
  const said = (() => {
    switch (name) {
      case "given-name": return [first(values.name)];
      case "family-name": return [last(values.name)];
      case "cc-given-name": return [first(values["cc-name"])];
      case "cc-family-name": return [last(values["cc-name"])];
      case "street-address": return [lines.join(field instanceof HTMLTextAreaElement ? "\n" : ", ")];
      case "address-line1": return [has("address-line2") ? lines[0] : lines.join(", ")];
      case "address-line2": return [has("address-line3") ? lines[1] : lines.slice(1).join(", ")];
      case "address-line3": return [lines.slice(2).join(", ")];
      case "country": return own ? (room < 4 ? [own] : countryNames(own)) : [];
      case "cc-exp-month": return month ? [month, String(Number(month))] : [];
      case "cc-exp-year": return year ? (room < 4 || (/\byy\b/.test(hint) && !/yyyy/.test(hint)) ? [year.slice(-2), year] : [year, year.slice(-2)]) : [];
      case "cc-exp":
        if (!month || !year) return [];
        if (field instanceof HTMLInputElement && field.type === "month") return [`${year}-${month}`];
        return [room < 5 ? `${month}${year.slice(-2)}` : `${month}/${/yyyy/.test(hint) ? year : year.slice(-2)}`];
      default: return [own];
    }
  })();
  return said.filter((each): each is string => Boolean(each));
}

function put(field: Field, ways: string[]): boolean {
  if (field instanceof HTMLSelectElement) {
    const options = [...field.options];
    const wanted = ways.map(bare);
    // A month may read "04 - April".
    const option = options.find(({ value, text }) => wanted.includes(bare(value)) || wanted.includes(bare(text)))
      ?? options.find(({ text }) => /^\d/.test(ways[0]!) && wanted.includes(/^\d+/.exec(text.trim())?.[0] ?? ""));
    if (!option) return false;
    field.value = option.value;
    field.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }
  const text = ways[0]!;
  field.focus();
  field.select();
  if (!document.execCommand("insertText", false, text)) {
    const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(field, text);
    field.dispatchEvent(new InputEvent("input", { bubbles: true, composed: true, inputType: "insertText", data: text }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  }
  return true;
}

/** Fills each name once, its first box in the form, and answers with the names filled. */
async function fill(values: Values): Promise<string[]> {
  const card = Object.keys(values).some((name) => name.startsWith("cc-"));
  if (card && !window.isSecureContext) return [];
  const done = new Set<string>();
  const run = (only?: string) => {
    const form = formOf(card);
    for (const { field, name } of form) {
      if (done.has(name) || (only && name !== only)) continue;
      const ways = written(name, field, values, form);
      if (ways.length > 0 && put(field, ways)) done.add(name);
    }
  };
  if (!card) {
    run("country");
    if (done.size > 0) await new Promise((resolve) => setTimeout(resolve, COUNTRY_WAIT_MS));
  }
  run();
  return [...done];
}

ipcRenderer.on("brigadier:fill-form", (_event, { id, origin, values }: Asked) => {
  // The frame may have gone to another page since main looked at it.
  const filled = self.origin === origin ? fill(values).catch(() => []) : Promise.resolve([]);
  void filled.then((names) => ipcRenderer.send("brigadier:form-filled", id, names));
});

window.addEventListener("DOMContentLoaded", () => {
  let due: ReturnType<typeof setTimeout> | null = null;
  tell();
  new MutationObserver(() => {
    due ??= setTimeout(() => {
      due = null;
      tell();
    }, LOOK_WAIT_MS);
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "hidden", "type", "aria-hidden"] });
});
window.addEventListener("focusin", (event) => {
  entered = event.composedPath()[0] ?? null;
  tell();
}, true);
// A page left, or a frame taken out, has none; Back can bring the same document again.
window.addEventListener("pagehide", () => tell(true));
window.addEventListener("pageshow", () => tell());
