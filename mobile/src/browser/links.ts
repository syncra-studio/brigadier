// Where a link in a chat opens on the phone, as the desktop's browser/links.ts [D66, D69]: always in Brigadier's own
// browser page (a page on the computer through it, as far as the computer lets it), a PR of this chat in its sheet,
// mail in Mail. Touch and hold: Open in Safari, Copy link, Share; a local page instead offers to open on the computer,
// as Safari can't reach it.
import { choose } from "../ask";
import * as Haptics from "expo-haptics";
import * as Clipboard from "expo-clipboard";
import { Alert, Linking, Share } from "react-native";
import { pastedRef } from "../../../app/shared/prs";
import { forMac } from "../compose/state";
import { lists, thread } from "../mac/mac";
import { refusal } from "../powers/powers";
import { sheet } from "../sheets/open";

/** Hosts a local development server answers on, as the desktop's `localUrl`: loopback addresses and `*.localhost`. */
export function localUrl(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host.endsWith(".localhost") || host === "0.0.0.0" || host === "[::1]" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
  } catch {
    return false;
  }
}

/** Opens `url` from the chat open now (`id`, else the thread's). */
export function openLink(url: string, id = thread.get()?.id): void {
  if (/^mailto:/i.test(url)) return void Linking.openURL(url);
  if (!id || !/^https?:\/\//i.test(url)) return;
  const ref = pastedRef(url);
  const pr = ref ? lists.get().rows.find((row) => row.id === id)?.prs?.prs.find((each) => each.url && pastedRef(each.url) === ref) : undefined;
  sheet.set(pr ? { id, kind: "pr", pr } : { id, kind: "site", url });
}

/** Opens local page `url` behind in a browser tab of chat `id` on the computer. */
export function openOnComputer(url: string, id = thread.get()?.id): void {
  if (!id) return;
  void forMac().run(["site", id, "open", url]).then((reply) => (reply.ok ? Alert.alert("Opened on your computer", url) : Alert.alert("Couldn't open it on your computer", refusal(reply))));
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
