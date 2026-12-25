// What an agent never sees of a request and its answer: cookies, authorization, tokens, passwords, codes and card
// numbers, told by their names and by how they are written. Best effort by nature, and it hides too much before too
// little; the values of the page's own password fields go besides (browserAgentSecrets.ts).
import { shownUrl } from "./browserShownUrl";

const HIDDEN = "(hidden)";
/** The most of a text that is looked at, and what is left off the end of one cut there: a secret cut in two passes unseen. */
const LOOKED_AT = 40_000;
const CUT_END = 2_000;

const words = (name: string) => name.replace(/([a-z0-9])([A-Z])|([A-Z]+)(?=[A-Z][a-z])/g, "$1$3_$2").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
/** Names an address may well have for something ordinary, and a request's data does not. */
const SECRET = /(^|_)(auth|cookies?|csrf|xsrf|credentials?|signature|sig|cvv2?|cvc2?|csc|pin|bearer|sessions?|nonce|iban|ssn)(_|$)|(^|_)(card|account)_?(number|num|no)$|(passw|passphrase|passcode|secret|token|jwt)/;
/** Names that hold a secret as often as a plain word, so what they hold tells. */
const EITHER = new Set(["state", "code", "key"]);

/** What a name says of its value: "secret", "either" or nothing. */
function telling(name: string): "secret" | "either" | null {
  const plain = words(name);
  const one = plain.replace(/s$/, "");
  if (EITHER.has(one)) return "either";
  const hides = (each: string) => shownUrl(`https://a.invalid/?${encodeURIComponent(each)}=1`).includes("hidden");
  return SECRET.test(plain) || hides(plain) || hides(one) ? "secret" : null;
}

/** A small number, a CONSTANT_NAME, a plain word or a sentence: no sign-in's state, code or key. */
const ordinary = (value: string) => value.length < 200 && (/^\d{0,3}$/.test(value) || /^[A-Z]+(_[A-Z]+)+$/.test(value) || /^[A-Za-z]?[a-z]{1,15}([_ -][a-z]{1,15})*$/.test(value) || /^[A-Za-z][a-z]{0,15}\s+[A-Za-z]{2,}/.test(value));
const hides = (name: string, value: string) => {
  const says = telling(name);
  return value !== "" && (says === "secret" || (says === "either" && !ordinary(value)));
};

/** Whether digits are a card's (Luhn). */
function card(written: string): boolean {
  const digits = written.replace(/\D/g, "");
  let sum = 0;
  for (let at = 0; at < digits.length; at++) {
    const digit = Number(digits[digits.length - 1 - at]) * (at % 2 ? 2 : 1);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

const WRITTEN_SO: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\beyJ[\w-]{8,}\.[\w-]{8,}(\.[\w-]*)*/g,
  /\b(sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[a-z]|npm|hf|shpat)[-_][\w-]{12,}|\b(AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\bya29\.[\w-]+/g,
];

/** A name and what goes before its value. `{0,}` is `*`, which scripts/limits takes for a Tailwind class before a bracket. */
const NAMED = /([A-Za-z_$][\w.$-]{0,60})\\{0,}["']?\]?\s*(?::|=(?!=))\s*/g;
/** The value: a string, one in a string of its own (\"value\"), or the words up to what ends it. */
const VALUE = /"(?:[^"\\]|\\.)*(?:"|$)|'(?:[^'\\]|\\.)*(?:'|$)|\\+"[^"]*(?:"|$)|[^\s,;&<>"'\\(){}[\]][^,;&<>"'\r\n(){}[\]]*/y;

/** name=value, name: value and "name":"value". What isn't hidden is looked through too: it may hold the next name. */
function maskPairs(text: string): string {
  let shown = "", from = 0;
  NAMED.lastIndex = 0;
  for (let named = NAMED.exec(text); named; named = NAMED.exec(text)) {
    const name = named[1]!.split(".").at(-1)!, at = VALUE.lastIndex = NAMED.lastIndex;
    if (telling(name) === null) continue;
    const [, open = "", inner = ""] = /^(\\{0,}["']?)([\s\S]*?)\\{0,}["']?$/.exec(VALUE.exec(text)?.[0] ?? "") ?? [];
    if (inner.startsWith(HIDDEN) || ["true", "false", "null", "undefined"].includes(inner) || !hides(name, inner)) continue;
    shown += `${text.slice(from, at)}${open}${HIDDEN}${open}`;
    from = NAMED.lastIndex = VALUE.lastIndex;
  }
  return shown + text.slice(from);
}

/** Any text with the secrets in it hidden. */
export function maskText(whole: string): string {
  let text = whole.length > LOOKED_AT ? whole.slice(0, LOOKED_AT) : whole;
  for (const each of WRITTEN_SO) text = text.replace(each, HIDDEN);
  text = text
    .replace(/https?:\/\/[^\s"'<>\\]+/g, (url) => (/[?#@]/.test(url) ? shownUrl(url, false) : url))
    .replace(/\b(bearer|basic|digest|token)\s+(?=\S*\d|\S{20})[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`)
    .replace(/\b((?:set-)?cookie\\{0,}["']?\s*:\s*)[^\r\n"']+/gi, `$1${HIDDEN}`)
    .replace(/(?<![\d.])[2-6](?:[ -]?\d){13,18}(?![\d.])/g, (digits) => (card(digits) ? HIDDEN : digits))
    .replace(/\b(code|passcode|otp|pin)\b((?:\s+is)?\s*:?\s+)\d[\d -]{2,8}\d\b/gi, `$1$2${HIDDEN}`)
    // A form's parts, a page's own fields and an element, each by its name.
    .replace(/(name="([^"]{1,100})"[^\r\n]*\r?\n(?:[^\r\n]+\r?\n)*\r?\n)([\s\S]*?)(?=\r?\n--)/g, (part, head: string, name: string, value: string) => (hides(name, value) ? head + HIDDEN : part))
    .replace(/<(?:input|meta|button)\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi, field)
    .replace(/<([\w:.-]{1,60})((?:\s[^<>]*)?)>([^<]+)(?=<\/)/g, (element, name: string, rest: string, value: string) => (name.toLowerCase() !== "code" && hides(name.split(":").at(-1)!, value.trim()) ? `<${name}${rest}>${HIDDEN}` : element));
  text = maskPairs(text);
  return whole.length > LOOKED_AT ? `${text.slice(0, -CUT_END)}…` : text;
}

/** An <input>, <meta> or <button> whose value is private by its type or any of its names. */
function field(tag: string): string {
  const named = [...tag.matchAll(/\b(?:name|id|property|autocomplete)\s*=\s{0,}["']?([^"'\s>]+)/gi)].some(([, name = ""]) => telling(name) !== null);
  return named || /\btype\s*=\s{0,}["']?(password|hidden)\b/i.test(tag) ? tag.replace(/\b(value|content)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, `$1="${HIDDEN}"`) : tag;
}

/** JSON's values by their names, however deep. All under a secret's name goes, but for yes, no and nothing. */
export function maskJson(value: unknown, name = ""): unknown {
  let left = LOOKED_AT;
  const walk = (each: unknown, under: string): unknown => {
    if (each === null || typeof each === "boolean") return each;
    const says = under ? telling(under) : null;
    if (says === "secret") return each === "" ? each : HIDDEN;
    if (Array.isArray(each)) return each.map((item) => walk(item, under));
    if (typeof each === "object") {
      const entries = Object.entries(each);
      // { name: "password", value: "…" }: one part says what the other holds.
      const said = entries.some(([key, held]) => /^(name|key|id|field|type)$/i.test(key) && typeof held === "string" && telling(held) === "secret");
      return Object.fromEntries(entries.map(([key, held]) => [maskText(key), said && /^(value|values|content|text|data)$/i.test(key) ? HIDDEN : walk(held, key)]));
    }
    const text = String(each);
    if (says === "either" && !ordinary(text)) return HIDDEN;
    if (typeof each !== "string") return maskText(text) === text ? each : HIDDEN;
    if (left <= 0) return "…";
    left -= text.length;
    return maskBody(text);
  };
  return walk(value, name);
}

/** A body: JSON and a form by their names, anything else as text. */
export function maskBody(body: string, form = false): string {
  if (/^\s*(?:\[|\{)/.test(body)) {
    try {
      return JSON.stringify(maskJson(JSON.parse(body)));
    } catch {
      // Not JSON after all.
    }
  }
  if (!form) return maskText(body);
  return [...new URLSearchParams(body)].map(([name, value]) => `${maskText(name)}=${hides(name, value) ? HIDDEN : maskBody(value)}`).join("&");
}

/** Headers, a line each, with those that carry a sign-in hidden and every other's value looked through. */
export function maskHeaders(headers: Record<string, string>): string[] {
  const secret = (name: string) => /cookie|auth|token|secret|key|session|csrf|xsrf|credential|signature|passw|otp|\bsid\b/i.test(name) && !/^(access-control-|sec-|www-authenticate$)/i.test(name);
  return Object.entries(headers)
    .filter(([name]) => !name.startsWith(":"))
    .map(([name, value]) => {
      const shown = secret(name) ? HIDDEN : maskText(String(value).replace(/\s+/g, " "));
      return `  ${name}: ${shown.length > 300 ? `${shown.slice(0, 300)}…` : shown}`;
    });
}
