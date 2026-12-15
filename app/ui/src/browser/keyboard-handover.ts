// A page holding the keyboard keeps it through a host element's focus(): Chromium moves it back only when a frame
// of the host says it took focus (WebContentsImpl::SetFocusedFrame), a frame says so only when Blink's focused frame
// changes, and the app's page may already be that frame. So a hidden frame takes focus, then the app's page does.

let keyboardFrame: HTMLIFrameElement | null = null;
let keyboardAnchor: HTMLElement | null = null;
/** A page's shortcut just came through it, whatever document.hasFocus() says. */
let pageHadKey = false;
const nativeFocus = HTMLElement.prototype.focus;

export function keyboardInPage(): boolean {
  return pageHadKey || !document.hasFocus();
}

export function clearPageHadKey(): void {
  pageHadKey = false;
}

export function takeKeyboard(): void {
  if (!keyboardFrame || !keyboardAnchor) return;
  pageHadKey = false;
  const had = document.activeElement;
  nativeFocus.call(keyboardFrame, { preventScroll: true });
  nativeFocus.call(keyboardAnchor, { preventScroll: true });
  if (had instanceof HTMLElement && had !== document.body && had !== keyboardFrame && had !== keyboardAnchor && had.tagName !== "WEBVIEW") {
    nativeFocus.call(had, { preventScroll: true });
  } else {
    keyboardAnchor.blur();
  }
}

function focusTakingKeyboard(this: HTMLElement, options?: FocusOptions): void {
  if (this.tagName !== "WEBVIEW" && keyboardInPage()) takeKeyboard();
  nativeFocus.call(this, options);
}

export function installKeyboardHandover(): void {
  keyboardAnchor = document.createElement("div");
  keyboardAnchor.id = "brigadier-keyboard-anchor";
  keyboardAnchor.tabIndex = -1;
  keyboardAnchor.setAttribute("aria-hidden", "true");
  keyboardFrame = document.createElement("iframe");
  keyboardFrame.tabIndex = -1;
  keyboardAnchor.append(keyboardFrame);
  document.body.append(keyboardAnchor);
  HTMLElement.prototype.focus = focusTakingKeyboard;
  window.brigadierShell.onGuestKey(() => { pageHadKey = true; });
}
