// Every guest's top frame, in its own isolated world: the page can't reach this or forge what it sends. It tells main
// when a password box comes or goes, and catches what the user signs in with. It decides nothing: main judges whether the
// sign-in worked (browserLogins.ts), and the app's page whether to offer a save (app/ui/src/browser/login-offers.ts).
// Every frame also says whether it has a box a saved login goes in, which is when the address bar shows its key.
import { ipcRenderer } from "electron";

import type { CardBox } from "./cardBox";

const { brigadierCardBox: cardBox } = globalThis as unknown as { brigadierCardBox: CardBox };

const NAME_HINT = /user|login|email|identifier|account/i;
const FIELD_WAIT_MS = 200;
const AFTER_LOAD_MS = 400;

// A box with its own aria-hidden is a decoy for password managers, which name-first pages keep beside the name.
const shown = (field: HTMLElement) =>
  field.getAttribute("aria-hidden") !== "true" && field.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && field.getBoundingClientRect().width > 1;

/** Boxes that took a password once: "show password" makes one a text box, which isn't a sign-in that worked. */
const wasPassword = new WeakSet<HTMLInputElement>();
const isPassword = (field: HTMLInputElement) => {
  if (field.type === "password") wasPassword.add(field);
  // A card's security code is often one too, and is never a login to save.
  return wasPassword.has(field) && !/\bcc-/.test(field.autocomplete) && !cardBox.code.test(cardBox.words(field));
};
const visiblePasswords = () => [...document.querySelectorAll<HTMLInputElement>("input")].filter((field) => isPassword(field) && shown(field));

const textLike = (field: HTMLInputElement) => ["text", "email", "tel", ""].includes(field.getAttribute("type")?.toLowerCase() ?? "") && !isPassword(field);

/** Whether a box holds a card's number or code, as one above a checkout's "create a password" does: a bank's customer number is a name. */
const holdsCard = (box: HTMLInputElement) => /^(\d{3,4}|\d[\d -]{11,})$/.test(box.value) && cardBox.secret(box);

/** The username beside a password box: the box marked as one, else the last text box before it in its form, else the name
 * a two-step page carries over in a hidden box. */
function usernameBeside(password: HTMLInputElement): string {
  const scope: ParentNode = password.form ?? document;
  const all = [...scope.querySelectorAll<HTMLInputElement>("input")];
  const boxes = all.filter((box) => textLike(box) && shown(box) && !holdsCard(box));
  const marked = boxes.find((box) => /\busername\b/.test(box.autocomplete));
  if (marked) return marked.value;
  const before = boxes.filter((box) => box.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING);
  const carried = () => all.find((box) => !shown(box) && !isPassword(box) && box.value.includes("@") && (/\busername\b/.test(box.autocomplete) || NAME_HINT.test(`${box.name} ${box.id}`)));
  return (before.at(-1) ?? carried())?.value ?? "";
}

/** A name-first step, such as Google's: one name box alone in its form, with no password box in sight. */
function nameStep(): HTMLInputElement | null {
  if (visiblePasswords().length > 0) return null;
  for (const form of document.forms) {
    const boxes = [...form.querySelectorAll<HTMLInputElement>("input")].filter((box) => textLike(box) && shown(box));
    const only = boxes.length === 1 ? boxes[0]! : null;
    if (only && (/\busername\b/.test(only.autocomplete) || NAME_HINT.test(`${only.name} ${only.id}`))) return only;
  }
  return null;
}

/** A page whose address says it signs people in: there an email box takes a login, elsewhere a newsletter's. */
const SIGN_IN_ADDRESS = /log-?[io]n|sign-?in|auth(?!or)|account|\bsso\b/i;
const CODE_HINT = /otp|mfa|2fa|two.?factor|one.?time|verif|auth\w*.?code|passcode/i;

/** Whether a saved login's username, password or one-time code goes in this box. */
function takesLogin(field: HTMLInputElement): boolean {
  if (isPassword(field) || /\b(username|one-time-code)\b/.test(field.autocomplete)) return true;
  if (!textLike(field) && field.type !== "number") return false;
  if (CODE_HINT.test([field.name, field.id, field.getAttribute("aria-label"), field.placeholder].join(" "))) return true;
  return SIGN_IN_ADDRESS.test(location.host + location.pathname + location.hash) && (field.type === "email" || NAME_HINT.test(`${field.name} ${field.id}`));
}

/** The login box the user last went into: a box inside a page's web component is seen no other way. */
let entered: HTMLInputElement | null = null;
let toldTakes = false;

function reportTakes(gone = false): void {
  const boxes = () => [...document.querySelectorAll<HTMLInputElement>("input"), ...(entered?.isConnected ? [entered] : [])];
  const takes = !gone && boxes().some((field) => takesLogin(field) && shown(field));
  if (takes === toldTakes) return;
  toldTakes = takes;
  ipcRenderer.send("brigadier:guest-takes-login", takes);
}

let reported: boolean | null = null;
let loaded = false;

function report(): void {
  const hasPassword = visiblePasswords().length > 0;
  // A page draws its form late: "nothing here" waits for its load, or it would read as a sign-in that worked.
  if (hasPassword === reported || (!hasPassword && !loaded)) return;
  reported = hasPassword;
  ipcRenderer.send("brigadier:guest-login-fields", hasPassword);
}

/** Runs `look` now and, at most once in a while, after the page changes. */
function watch(look: () => void): void {
  let due: ReturnType<typeof setTimeout> | null = null;
  look();
  new MutationObserver(() => {
    due ??= setTimeout(() => {
      due = null;
      look();
    }, FIELD_WAIT_MS);
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["style", "class", "hidden", "type", "aria-hidden"] });
}

/** The user pressed to go on: what the boxes hold now goes to main, which keeps it until the sign-in worked or failed. */
function caught(target: EventTarget | null): void {
  // The new password when a form has several.
  const password = visiblePasswords().filter((field) => field.value).at(-1);
  if (password) {
    // A button of another form, such as the site's search, isn't this sign-in.
    const from = target instanceof Element ? target.closest("form") : null;
    if (from && password.form && from !== password.form) return;
    // Main starts judging from here, so it must know the box is there even if it only just came.
    report();
    ipcRenderer.send("brigadier:guest-login-attempt", { username: usernameBeside(password), password: password.value });
    return;
  }
  const name = nameStep();
  if (name?.value) ipcRenderer.send("brigadier:guest-login-name", name.value);
}

const topSecure = window === window.top && window.isSecureContext;
window.addEventListener("DOMContentLoaded", () =>
  watch(() => {
    reportTakes();
    if (topSecure) report();
  }),
);
window.addEventListener("focusin", (event) => {
  const field = event.composedPath()[0];
  if (!(field instanceof HTMLInputElement) || !takesLogin(field)) return;
  entered = field;
  reportTakes();
}, true);
// A page left, or a frame taken out, has none; Back can bring the same document again.
window.addEventListener("pagehide", () => reportTakes(true));
window.addEventListener("pageshow", () => reportTakes());

// The preload runs in subframes too (browserHost.ts lets the passkey one in), where nothing is caught. Only https and
// localhost are secure contexts.
if (topSecure) {
  // A submit the page's own script starts is trusted too, so it counts only once the user has touched the page.
  window.addEventListener("submit", (event) => { if (event.isTrusted && navigator.userActivation.hasBeenActive) caught(event.target); }, true);
  window.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest("button, input[type=submit], input[type=button], input[type=image], [role=button]");
    if (button) caught(button);
  }, true);
  window.addEventListener("keydown", (event) => {
    if (event.isTrusted && event.key === "Enter" && event.target instanceof HTMLInputElement) caught(event.target);
  }, true);
  window.addEventListener("load", () => {
    setTimeout(() => {
      loaded = true;
      report();
    }, AFTER_LOAD_MS);
  });
}
