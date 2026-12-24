// Where a link in a chat opens on the phone, as the desktop's browser/links.ts [D66, D69]: a local page in a tab of the
// chat on the computer, watched live here; a PR of this chat in its sheet, another on the PR page; any other page in
// Safari; mail in Mail.
// Touch and hold: Open in Safari, Copy link, Share; a local page instead offers to open on the computer.
import { choose } from "../ask";
import * as Haptics from "expo-haptics";
import * as Clipboard from "expo-clipboard";
import { Alert, Linking, Share } from "react-native";
import { localUrl } from "../../../app/shared/browser";
import { pastedRef } from "../../../app/shared/prs";
import { forMac } from "../compose/state";
import { linkOf, macNow } from "../link";
import { readView } from "../site/read";
import { lists, thread } from "../mac/mac";
import { openPr } from "../prs/open";
import { refusal } from "../powers/powers";
import { sheet } from "../sheets/open";

/** Opens `url` from the chat open now (`id`, else the thread's). */
export function openLink(url: string, id = thread.get()?.id): void {
  if (/^mailto:/i.test(url)) return void Linking.openURL(url);
  if (!id || !/^https?:\/\//i.test(url)) return;
  const ref = pastedRef(url);
  const pr = ref ? lists.get().rows.find((row) => row.id === id)?.prs?.prs.find((each) => each.url && pastedRef(each.url) === ref) : undefined;
  if (pr) return sheet.set({ id, kind: "pr", pr });
  // Any other PR on the PR page, as the desktop opens it in a tab rather than the browser.
  if (ref) return openPr(macNow(), ref);
  if (localUrl(url)) return openOnComputer(url, id);
  void Linking.openURL(url);
}

/** Opens local page `url` behind in a browser tab of chat `id` on the computer, then watches that tab live. */
export function openOnComputer(url: string, id = thread.get()?.id): void {
  if (!id) return;
  const pk = macNow();
  const link = linkOf(pk);
  const open = sheet.get();
  const session = thread.get()?.id;
  const current = () => macNow() === pk && thread.get()?.id === session && sheet.get() === open;
  void link.ready().then(async (ready) => {
    if (!current()) return;
    const stream = link.streamNow();
    const reply = ready ? await forMac(pk).run(["site", id, "open", url]) : { ok: false, error: "closed" };
    if (!current()) return;
    // If the reply got lost, look for the tab once without opening it again.
    if (ready && reply.error === "closed" && stream !== link.streamNow()) {
      const { tabs } = await readView(["tabs", id], pk);
      if (!current()) return;
      const tab = Array.isArray(tabs) && tabs.find((t) => t.kind === "browser" && t.target === url);
      if (typeof tab?.id === "string") return sheet.set({ id, kind: "screen", tab: tab.id });
    }
    if (!reply.ok) return Alert.alert("Couldn't open it on your computer", refusal(reply));
    // A computer from before the tab's id came back only opened it.
    if (typeof reply.tab === "string") sheet.set({ id, kind: "screen", tab: reply.tab });
    else Alert.alert("Opened on your computer", url);
  });
}

/** A link's touch and hold. */
export function holdLink(url: string, id = thread.get()?.id): void {
  if (!/^https?:\/\//i.test(url)) return;
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const local = localUrl(url);
  const options = local ? ["Open on the computer", "Copy link", "Share"] : ["Open in Safari", "Copy link", "Share"];
  choose(url, options).then((at) => {
    if (at === null) return;
    const picked = options[at];
    if (picked === "Open on the computer") openOnComputer(url, id);
    if (picked === "Open in Safari") void Linking.openURL(url);
    if (picked === "Copy link") void Clipboard.setStringAsync(url);
    if (picked === "Share") void Share.share({ url });
  });
}
