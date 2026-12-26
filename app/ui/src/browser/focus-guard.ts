// A driven click never takes the user's keyboard. A debugger press moves Chromium's focus into the guest, and only the
// app's page can move it back, so the element the user was in is put back as soon as it goes, and again after each input;
// and a press during IME composition is refused, since the blur would commit their unfinished text.
//
// The behaviour is Orca's src/renderer/src/components/browser-pane/host-guest/agent-input-focus-guard.ts and its main
// half (stablyai/orca at 10b8666, MIT, Copyright (c) 2026 Lovecast Inc.), adapted: our input is sent from this page, so
// there is no token handshake with main, and the page's focus goes back through the tab layer's handover.

import { takeKeyboard } from "./keyboard-handover";

/** The input's own focus move can reach this page just after it ends. */
const LATE_FOCUS_RECHECK_MS = 50;

let composingElement: EventTarget | null = null;
/** Where the user last was: never an agent's page. */
let userElement: Element | null = null;
/** The pages an input is on its way to, one entry each. */
const inputs: HTMLElement[] = [];
let covered: (page: HTMLElement) => boolean = () => false;

/** Tracks the window's open composition. */
function watchUserComposition(): void {
  document.addEventListener("compositionstart", (event) => { composingElement = event.target; }, true);
  // Nonempty updates can begin composition without a start; empty ones don't end an open candidate popup.
  document.addEventListener("compositionupdate", (event) => { if (event.data !== "") composingElement = event.target; }, true);
  document.addEventListener("compositionend", () => { composingElement = null; }, true);
  // Input outside a composition clears an ending that was missed.
  document.addEventListener("input", (event) => { if (!(event instanceof InputEvent && event.isComposing)) composingElement = null; }, true);
}

export const userComposing = (): boolean => composingElement !== null && composingElement === document.activeElement;

/** Whether `element` is a page the user can't be typing in: hidden, an agent's, or taking an input now. */
const agentsPage = (element: Element | null): boolean =>
  element instanceof HTMLElement && element.tagName === "WEBVIEW" && (element.inert || inputs.includes(element) || covered(element));

/** Whether the user is typing, in a field of the app or in a page of theirs, which a tab coming to the front would interrupt. */
export const typing = (focused = document.activeElement): boolean =>
  focused instanceof HTMLElement && (focused.tagName === "WEBVIEW" ? !agentsPage(focused) : focused.tagName === "INPUT" || focused.tagName === "TEXTAREA" || focused.isContentEditable);

/** Whether the user is in the middle of typing: as `typing`, but an empty field, as the composer after a message goes, isn't. */
export const writing = (): boolean => {
  const at = document.activeElement;
  return typing(at) && (at?.tagName === "WEBVIEW" || Boolean((at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement ? at.value : at?.textContent)?.trim()));
};

function giveBack(): void {
  // Always, whatever document.hasFocus() says: the cursor alone can come back while the page still gets the keys.
  takeKeyboard();
  if (userElement instanceof HTMLElement && userElement !== document.body && userElement.isConnected) userElement.focus({ preventScroll: true });
}

/** Keeps the keyboard with the user from now on. `isCovered` says an agent holds a page. */
export function watchUserFocus(isCovered: (page: HTMLElement) => boolean): void {
  covered = isCovered;
  watchUserComposition();
  document.addEventListener("focusin", ({ target }) => {
    if (target instanceof Element && !agentsPage(target) && !target.closest("#brigadier-keyboard-anchor")) userElement = target;
  }, true);
  document.addEventListener("focusout", ({ target }) => {
    // They left it for nothing else, rather than a page or another app taking the keyboard.
    setTimeout(() => { if (userElement === target && document.activeElement === document.body && document.hasFocus()) userElement = null; });
  }, true);
  // A page taking the keyboard blurs this window, with no focusin. It goes back at once, not when the page has answered:
  // a slow one would get the user's typing until then. A task later, since taking it back mid-blur doesn't hold.
  window.addEventListener("blur", (event) => {
    const page = document.activeElement;
    if (event.target !== window || page?.tagName !== "WEBVIEW") return;
    if (agentsPage(page)) setTimeout(giveBack);
    else userElement = page;
  }, true);
}

/** Holds the user's focus through an input to `page`; the answer puts it back. A window's page (null) isn't in this one. */
export function guardFocus(page: HTMLElement | null): () => void {
  if (!page) return () => {};
  if (!agentsPage(document.activeElement)) userElement = document.activeElement;
  inputs.push(page);
  let released = false;
  const restore = () => {
    if (document.activeElement !== page && document.hasFocus()) return;
    giveBack();
  };
  return () => {
    if (released) return;
    released = true;
    restore();
    setTimeout(() => {
      restore();
      inputs.splice(inputs.indexOf(page), 1);
    }, LATE_FOCUS_RECHECK_MS);
  };
}
