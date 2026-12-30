// A page's right-click menu. The OS draws it, so no pane or window edge can clip it. What it offers follows
// the thing clicked, as in a normal browser: Back, Forward and Reload only on the page itself. Inspect comes
// with section 9.
import { BrowserWindow, clipboard, Menu, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from "electron";

import { agentRightClicked } from "./browserAgentInput";
import { askWhereToSave } from "./browserDownloads";
import { searchAddress, searchEngineOf } from "./searchEngines";

type Item = { id: string; label: string; enabled?: boolean; run: () => void };

type OpenAsTab = (from: WebContents, url: string, behind?: boolean) => void;

const isWeb = (url: string) => /^https?:/.test(url);

/** As a menu shows it: one short line, its "&" not taken for a mnemonic. */
const short = (text: string) => (text.length > 30 ? `${text.slice(0, 30).trimEnd()}…` : text).replaceAll("&", "&&");

/** A picture's, video's or sound's own items: a page's own stream (blob:) has no address to open or save. */
function mediaItems(contents: WebContents, { mediaType, mediaFlags, srcURL, x, y }: ContextMenuParams, openAsTab: OpenAsTab): Item[] {
  const name = mediaType === "image" ? "Image" : mediaType === "video" ? "Video" : mediaType === "audio" ? "Audio" : null;
  if (!name || !srcURL) return [];
  return [
    ...(isWeb(srcURL) ? [{ id: "open-media", label: `Open ${name} in New Tab`, run: () => openAsTab(contents, srcURL, true) }] : []),
    ...(name === "Image" || (isWeb(srcURL) && mediaFlags.canSave) ? [{ id: "save-media", label: `Save ${name} As…`, run: () => (askWhereToSave(srcURL), contents.downloadURL(srcURL)) }] : []),
    ...(name === "Image" ? [{ id: "copy-image", label: "Copy Image", run: () => contents.copyImageAt(x, y) }] : []),
    ...(name === "Video" ? [{ id: "copy-frame", label: "Copy Video Frame", run: () => contents.copyVideoFrameAt(x, y) }] : []),
    ...(isWeb(srcURL) ? [{ id: "copy-media-address", label: `Copy ${name} Address`, run: () => clipboard.writeText(srcURL) }] : []),
  ];
}

function spellingItems(contents: WebContents, { misspelledWord, dictionarySuggestions }: ContextMenuParams): Item[] {
  return [
    ...dictionarySuggestions.map((word, at) => ({ id: `spelling-${at}`, label: short(word), run: () => contents.replaceMisspelling(word) })),
    ...(dictionarySuggestions.length === 0 ? [{ id: "no-spelling", label: "No Guesses Found", enabled: false, run: () => {} }] : []),
    { id: "learn-spelling", label: "Add to Dictionary", run: () => void contents.session.addWordToSpellCheckerDictionary(misspelledWord) },
  ];
}

function editItems(contents: WebContents, { editFlags }: ContextMenuParams): Item[] {
  return [
    { id: "cut", label: "Cut", enabled: editFlags.canCut, run: () => contents.cut() },
    { id: "copy", label: "Copy", enabled: editFlags.canCopy, run: () => contents.copy() },
    { id: "paste", label: "Paste", enabled: editFlags.canPaste, run: () => contents.paste() },
    { id: "select-all", label: "Select All", enabled: editFlags.canSelectAll, run: () => contents.selectAll() },
  ];
}

function sections(contents: WebContents, params: ContextMenuParams, openAsTab: OpenAsTab): Item[][] {
  const { editFlags, isEditable, linkURL, misspelledWord } = params;
  const selected = params.selectionText.trim().replace(/\s+/g, " ");
  const media = mediaItems(contents, params, openAsTab);
  const found: Item[][] = [];
  if (misspelledWord) found.push(spellingItems(contents, params));
  if (linkURL) {
    found.push([
      ...(isWeb(linkURL) ? [{ id: "open-link", label: "Open Link in New Tab", run: () => openAsTab(contents, linkURL, true) }] : []),
      { id: "copy-link", label: "Copy Link Address", run: () => clipboard.writeText(linkURL) },
    ]);
  }
  if (media.length > 0) found.push(media);
  if (isEditable) {
    found.push(editItems(contents, params));
  } else if (selected) {
    found.push([
      { id: "copy", label: "Copy", run: () => contents.copy() },
      ...(contents.hostWebContents ? [{ id: "ask", label: "Ask Brigadier", run: () => contents.hostWebContents?.send("brigadier:guest-action", { from: contents.id, action: "ask", text: params.selectionText }) }] : []),
    ]);
  }
  // The address field's own search.
  if (selected) {
    const engine = searchEngineOf(contents.session);
    found.push([{ id: "search", label: `Search ${short(engine.name)} for “${short(selected)}”`, run: () => openAsTab(contents, searchAddress(engine, selected)) }]);
  }
  // A Mac right-click selects the word under it, so text alone mustn't take these away.
  if (!linkURL && !isEditable && media.length === 0) {
    const history = contents.navigationHistory;
    found.push([
      { id: "back", label: "Back", enabled: history.canGoBack(), run: () => history.goBack() },
      { id: "forward", label: "Forward", enabled: history.canGoForward(), run: () => history.goForward() },
      { id: "reload", label: "Reload", run: () => contents.reload() },
      { id: "print", label: "Print…", run: () => contents.print() },
      ...(selected ? [] : [{ id: "select-all", label: "Select All", enabled: editFlags.canSelectAll, run: () => contents.selectAll() }]),
    ]);
  }
  if (contents.hostWebContents) {
    found.push([
      { id: "pick", label: "Pick Element for Agent", run: () => contents.hostWebContents?.send("brigadier:guest-action", { from: contents.id, action: "pick" }) },
      { id: "inspect", label: "Inspect", run: () => contents.hostWebContents?.send("brigadier:guest-action", { from: contents.id, action: "inspect" }) },
    ]);
  }
  return found;
}

function popUp(contents: WebContents, found: Item[][]): void {
  const template: MenuItemConstructorOptions[] = found.flatMap((section, index) => [
    ...(index > 0 ? [{ type: "separator" as const }] : []),
    ...section.map(({ id, label, enabled, run }) => ({ id, label, enabled: enabled ?? true, click: run })),
  ]);
  const window = BrowserWindow.fromWebContents(contents.hostWebContents ?? contents);
  if (window) Menu.buildFromTemplate(template).popup({ window });
}

export function installGuestMenu(contents: WebContents, openAsTab: OpenAsTab): void {
  contents.on("context-menu", (_event, params) => {
    if (agentRightClicked(contents)) return;
    popUp(contents, sections(contents, params, openAsTab));
  });
}

/** The app's own text fields. A right-click the page answers with its own menu never gets here. */
export function installFieldMenu(contents: WebContents): void {
  contents.on("context-menu", (_event, params) => {
    if (params.isEditable) popUp(contents, [...(params.misspelledWord ? [spellingItems(contents, params)] : []), editItems(contents, params)]);
  });
}
