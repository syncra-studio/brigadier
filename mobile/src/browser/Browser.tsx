// Brigadier's browser on the phone [D66, D67, D69]: one page, full screen, with an address bar, back, forward, reload
// and the link's menu. A web address loads straight from the internet; a page on the computer (localhost, 127.x…) goes
// through the link (src/site/site.ts) on a port the computer grants it: the chat's servers and its browser tabs' pages,
// nothing else [D70]. Any other local page says so and offers to open on the computer. The bar is Safari's: the address
// on top, the moves at the bottom, the desktop's icons in glass [D4].
import { type ComponentType, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { browserAddress } from "../../../app/ui/src/browser/address";
import { ArrowLeft, ArrowRight, DotsHorizontal, type IconProps, Reload, X } from "../../../app/ui/src/icons";
import Site, { HOST, type Page, SiteView, type SiteViewHandle } from "../../modules/site";
import { DialogButton } from "../Button";
import { forMac } from "../compose/state";
import { Input } from "../kit";
import { send, shownStream } from "../link";
import { lists } from "../mac/mac";
import { refusal } from "../powers/powers";
import { type Way, wayWords } from "../site/site";
import { Glass } from "../Glass";
import { color, fontWeight, space, touch } from "../theme";
import { ErrorLine } from "../thread/rows/parts";
import { holdLink, localUrl, openOnComputer } from "./links";

/** The computer's word for a port that is none of the chat's. */
const NOT_LISTED = "That site isn't running now";

const portOf = (url: URL) => Number(url.port) || 80;
/** A local page as the web view asks for it: on the stand-in host, which the proxy swaps for localhost both ways. */
const standIn = (url: string) => {
  const at = new URL(url);
  return `http://${HOST}:${portOf(at)}${at.pathname}${at.search}${at.hash}`;
};

export function Browser({ id, url, onClose }: { id: string; url: string; onClose: () => void }) {
  const { run } = forMac();
  const view = useRef<SiteViewHandle>(null);
  /** What the web view opened on; later pages go by `go`. */
  const [first, setFirst] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [way, setWay] = useState<Way | null>(null);
  /** A local page the phone may not open, and why. */
  const [stopped, setStopped] = useState<{ url: string; why: string } | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const ports = useRef(new Set<number>());
  const opened = useRef(false);

  /** The computer's grant for `port`; false, with why shown, if it said no. */
  const grant = async (port: number, at: string) => {
    if (!Site.supported()) return (setStopped({ url: at, why: "Opening a page on your computer needs iOS 17 or later." }), false);
    const reply = await run(["site", id, String(port)]);
    if (!reply.ok) return (setStopped({ url: at, why: reply.error === NOT_LISTED ? "Runs on the computer, not one of this chat's servers." : refusal(reply) }), false);
    ports.current.add(port);
    setWay(reply as unknown as Way);
    return true;
  };

  const open = async (to: string) => {
    setStopped(null);
    let target = to;
    if (localUrl(to)) {
      if (!(await grant(portOf(new URL(to)), to))) return;
      target = standIn(to);
    }
    if (!opened.current) return ((opened.current = true), setFirst(target));
    // A build before D67's has no `go` (the call itself throws, so it goes in a promise): the address the view shows moves instead.
    await Promise.resolve().then(() => view.current?.go(target)).catch(() => setFirst(target));
  };

  useEffect(() => void open(url), [id, url]);

  // A new stream holds no grant: ask again for each port on it, and reload the page once they're back.
  const conn = useSyncExternalStore(lists.subscribe, () => (lists.get().ready ? shownStream() : -1));
  const was = useRef(conn);
  useEffect(() => {
    if (conn < 0 || was.current === conn) return;
    was.current = conn;
    if (ports.current.size === 0) return;
    void Promise.all([...ports.current].map((port) => run(["site", id, String(port)]))).then(() => view.current?.reload());
  }, [conn]);
  useEffect(
    () => () => {
      try {
        if (ports.current.size > 0) send({ op: "site_stop" });
      } catch {}
    },
    [],
  );

  const shown = (stopped?.url ?? (page?.url || first?.replace(`//${HOST}`, "//localhost") || url)).replace(`//${HOST}`, "//localhost");
  const local = localUrl(shown);
  const go = (typed: string) => {
    setTyping(null);
    const to = browserAddress(typed);
    if (to) void open(to);
  };
  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" onRequestClose={onClose}>
      <SafeAreaView style={styles.page} edges={["top", "bottom"]}>
        <View style={styles.bar}>
          <Round icon={X} label="Close" onPress={onClose} />
          {typing !== null ? (
            <Input
              label="Address"
              placeholder=""
              value={typing}
              onChange={setTyping}
              onSubmitEditing={() => go(typing)}
              onBlur={() => setTyping(null)}
              autoFocus
              selectTextOnFocus
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
              style={styles.field}
            />
          ) : (
            <Pressable style={styles.title} accessibilityRole="button" accessibilityLabel={`Address ${shown}`} onPress={() => setTyping(shown)}>
              <Text style={styles.name} numberOfLines={1}>{page?.title || hostOf(shown)}</Text>
              <Text style={styles.url} numberOfLines={1}>{shown.replace(/^https?:\/\//, "")}</Text>
            </Pressable>
          )}
          <Round icon={page?.loading ? X : Reload} label={page?.loading ? "Stop" : "Reload"} disabled={!first} onPress={() => void (page?.loading ? Promise.resolve().then(() => view.current?.stop()).catch(() => {}) : view.current?.reload())} />
        </View>
        <View style={styles.web}>
          {first && <SiteView ref={view} style={StyleSheet.absoluteFill} session={id} url={first} onPage={(e) => setPage(e.nativeEvent)} onLocal={(e) => void open(e.nativeEvent.url)} />}
          {!first && !stopped && <Text style={styles.over}>Opening…</Text>}
          {stopped ? (
            <View style={[styles.over, styles.stopped]}>
              <Text style={styles.why}>{stopped.why}</Text>
              {localUrl(stopped.url) && Site.supported() ? <DialogButton title="Open on the computer" variant="secondary" onPress={() => openOnComputer(stopped.url, id)} /> : null}
            </View>
          ) : page?.error ? (
            <View style={styles.over}>
              <ErrorLine error={page.error} />
            </View>
          ) : null}
        </View>
        <View style={styles.bar}>
          <Round icon={ArrowLeft} label="Back" disabled={!page?.back} onPress={() => void Promise.resolve().then(() => view.current?.back()).catch(() => {})} />
          <Round icon={ArrowRight} label="Forward" disabled={!page?.forward} onPress={() => void Promise.resolve().then(() => view.current?.forward()).catch(() => {})} />
          <Text style={styles.way} numberOfLines={1}>{way && local ? wayWords(way) : ""}</Text>
          <Round icon={DotsHorizontal} label="More" onPress={() => holdLink(shown, id)} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** A round glass button with a desktop icon, as Safari's bar has. */
function Round({ icon: Icon, label, disabled, onPress }: { icon: ComponentType<IconProps>; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}>
      <Glass interactive style={styles.button}>
        <Icon width={17} height={17} color={disabled ? color.placeholder : color.foreground} />
      </Glass>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.background },
  bar: { flexDirection: "row", alignItems: "center", gap: space(2), paddingHorizontal: space(4), paddingVertical: space(2) },
  button: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  title: { flex: 1, alignItems: "center" },
  field: { flex: 1 },
  name: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  url: { fontSize: 12, color: color.mutedForeground },
  web: { flex: 1, backgroundColor: color.background },
  over: { position: "absolute", top: space(6), left: space(4), right: space(4), alignItems: "center", fontSize: 15, color: color.mutedForeground },
  stopped: { gap: space(4) },
  why: { fontSize: 15, color: color.foreground, textAlign: "center" },
  way: { flex: 1, fontSize: 12, color: color.mutedForeground, textAlign: "center" },
});
