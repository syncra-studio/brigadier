// Which boxes take a card's number or security code, told by their own words: the one answer for filling them
// (guestForms.ts), for keeping them out of saved logins (guestPasswords.ts) and out of what an agent sees
// (browserAgentSecrets.ts, browser_agent.js).

export type CardBox = ReturnType<typeof cardBox>;

/** Its source goes into pages' scripts too, so it names nothing outside itself. */
export function cardBox() {
  const code = /\bcv[cvn]2?\b|\bcsc\b|\bcid\b|security ?code|card ?(verification|code)/;
  const number = /card ?num|\bcard ?no\b|\bcc ?(num|no\b)|\bpan\b/;
  /** A box's name, id and labels as plain lower-case words: `cardNo` and `card_no` are both "card no". */
  const words = (field: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string =>
    [field.name, field.id, field.getAttribute("aria-label"), field.getAttribute("placeholder"), field.labels?.[0]?.textContent]
      .join(" ").replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[\s_\-[\].:*]+/g, " ").toLowerCase();
  /** Only a box one types in: a hidden `cid` is a page's own business. */
  const secret = (field: HTMLInputElement | HTMLTextAreaElement): boolean => {
    if (!/^(text|textarea|tel|number|password|email|search|month)$/.test(field.type)) return false;
    if (/\bcc-(number|csc)\b/i.test(field.getAttribute("autocomplete") ?? "")) return true;
    const own = words(field);
    return code.test(own) || number.test(own);
  };
  return { code, number, words, secret };
}

// A sandboxed preload can't import another file, so this is one itself, run before those that read it here.
if (typeof window !== "undefined") Object.assign(globalThis, { brigadierCardBox: cardBox() });
