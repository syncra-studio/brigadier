// Full-screen mockup viewer on iPhone, portrait or landscape: live sandboxed HTML (SiteView, desktop pages fitted and
// pinch-zoomed natively) or a pinch-zoomable still (static images and local previews' captured pictures), under a
// collapsible floating Liquid Glass HUD with A / B / C pills, Fit, Hide, the option's why, Comment and Build.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Modal, Pressable, ScrollView, type ScrollViewInstance, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  type Mockup as MockupRecord,
  type MockupOption,
  optionPicture,
  parseMockupTarget,
} from "../../../app/shared/mockup";
import { ArrowLeft, Check, Expand, Eye, EyeOff, X } from "../../../app/ui/src/icons";
import { SiteView, type SiteViewHandle } from "../../modules/site";
import { DialogButton } from "../Button";
import { forMac, wordsInto } from "../compose/state";
import { Glass } from "../Glass";
import { thread } from "../mac/mac";
import { color, fontWeight, radius, space, text, touch } from "../theme";
import { Round, ThreadImage } from "../thread/Image";
import { sendBuild } from "../thread/rows/moments";
import { ErrorLine } from "../thread/rows/parts";
import { sheet } from "./open";
import { useSheetHold } from "./Sheet";

function attachmentId(url: string | null | undefined): string | null {
  if (!url) return null;
  const clean = url.split("?")[0] ?? "";
  const parts = clean.split("/").filter(Boolean);
  // `/attachment/<session>/<id>`
  return parts[0] === "attachment" && parts[2] ? parts[2] : null;
}

export function Mockup({ target, onBack, onClose }: { target: string; onBack?: () => void; onClose: () => void }) {
  useSheetHold();
  const owner = sheet.get()?.id ?? thread.get()?.id ?? "";
  const parsed = parseMockupTarget(target);
  const site = useRef<SiteViewHandle>(null);
  const [chrome, setChrome] = useState(true);
  const [fitKey, setFitKey] = useState(0);

  const mockup: MockupRecord | null = useSyncExternalStore(thread.subscribe, () => {
    const snap = thread.get();
    const all = snap?.session?.mockups ?? [];
    if (!parsed.id) return all.at(-1) ?? null;
    const own = all.find((each) => each.id === parsed.id);
    if (own) return own;
    for (const item of snap?.session?.items ?? []) {
      if (item.kind === "mockup" && item.mockup?.id === parsed.id) return item.mockup;
    }
    return null;
  });

  const [selected, setSelected] = useState(parsed.key ?? mockup?.items[0]?.key ?? "A");
  const [html, setHtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setSelected(parsed.key ?? mockup?.items[0]?.key ?? "A");
  }, [target]);

  const option: MockupOption | null =
    mockup?.items.find((each) => each.key === selected) ?? mockup?.items[0] ?? null;
  const sourceSession = mockup?.session || owner;

  useEffect(() => {
    if (!mockup || !option || option.kind !== "html" || !sourceSession) {
      setHtml(null);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setHtml(null);
    const { run } = forMac();
    void run(["mockup", sourceSession, "page", mockup.id, option.key])
      .then((reply) => {
        if (!live) return;
        setHtml(typeof reply.html === "string" ? reply.html : null);
      })
      .catch(() => live && setHtml(null))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [sourceSession, mockup?.id, option?.key, option?.kind]);

  const [error, setError] = useState<string | null>(null);
  const build = () => {
    if (!mockup || !option || !owner) return;
    setError(null);
    void sendBuild(owner, mockup, option).then((refused) => (refused ? setError(refused) : onClose()));
  };

  const comment = () => {
    if (!mockup || !option || !owner) return;
    wordsInto.set({ id: owner, put: `On "${mockup.title}" option ${option.key} (${option.name}): ` });
    onClose();
  };

  // A live page fits natively; a still fits by being drawn again at its first zoom.
  const fit = () => (option?.kind === "html" ? void site.current?.fit().catch(() => {}) : setFitKey((n) => n + 1));
  const shotAtt = attachmentId(option ? optionPicture(option) : null);
  const dismiss = onBack ?? onClose;

  return (
    <Modal visible animationType="slide" presentationStyle="fullScreen" supportedOrientations={["portrait", "landscape"]} onRequestClose={dismiss}>
      {/* SafeAreaView measures the modal's own window, which rotates where the app may not. */}
      <SafeAreaView style={st.page}>
        {!mockup || !option ? (
          <Centered words="Mockup not available." />
        ) : option.kind === "html" ? (
          html ? (
            <SiteView
              ref={site}
              key={`${mockup.id}:${option.key}`}
              session={sourceSession}
              url={option.url}
              desktop={mockup.viewport === "desktop"}
              html={html}
              style={st.fill}
            />
          ) : (
            <Centered words={loading ? "Loading preview…" : "Preview couldn’t be loaded."} />
          )
        ) : shotAtt ? (
          <ZoomImage key={`${option.key}:${fitKey}`} owner={sourceSession} attachment={shotAtt} label={`${option.key} · ${option.name}`} />
        ) : (
          <Centered words={option.kind === "url" ? "Preview wasn’t captured." : "Image unavailable."} />
        )}
      </SafeAreaView>

      {chrome ? (
        <>
          <SafeAreaView edges={["top", "left", "right"]} style={st.top} pointerEvents="box-none">
            <View style={st.bar} pointerEvents="box-none">
              <Round icon={onBack ? ArrowLeft : X} label={onBack ? "Back" : "Close"} onPress={dismiss} />
              <Glass style={st.titlePill}>
                <Text style={st.title} numberOfLines={1}>{mockup?.title || "Mockup"}</Text>
              </Glass>
              {option ? <Round icon={Expand} label="Fit to screen" onPress={fit} /> : null}
              <Round icon={EyeOff} label="Hide controls" onPress={() => setChrome(false)} />
            </View>
            {mockup && option && mockup.items.length > 1 ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={st.pills}>
                {mockup.items.map((item) => {
                  const on = item.key === option.key;
                  return (
                    <Pressable key={item.key} accessibilityRole="button" accessibilityState={{ selected: on }} accessibilityLabel={`Option ${item.key}, ${item.name}`} onPress={() => setSelected(item.key)}>
                      <Glass interactive style={[st.pill, on && st.pillOn]}>
                        <Text style={[st.pillText, on && st.pillTextOn]} numberOfLines={1}>{`${item.key} · ${item.name}`}</Text>
                      </Glass>
                    </Pressable>
                  );
                })}
              </ScrollView>
            ) : null}
          </SafeAreaView>

          {mockup && option ? (
            <SafeAreaView edges={["bottom", "left", "right"]} style={st.bottom} pointerEvents="box-none">
              <Glass style={st.dock}>
                {option.why ? <Text style={st.why} numberOfLines={2}>{option.why}</Text> : null}
                <ErrorLine error={error} xs />
                <View style={st.actions}>
                  <DialogButton title="Comment" variant="secondary" size="sm" onPress={comment} />
                  <DialogButton Icon={Check} title={mockup.items.length === 1 ? "Build this" : `Build ${option.key}`} variant="default" size="sm" onPress={build} />
                </View>
              </Glass>
            </SafeAreaView>
          ) : null}
        </>
      ) : (
        <SafeAreaView edges={["top", "left", "right"]} style={st.show} pointerEvents="box-none">
          <Round icon={Eye} label="Show controls" onPress={() => setChrome(true)} />
        </SafeAreaView>
      )}
    </Modal>
  );
}

function Centered({ words }: { words: string }) {
  return (
    <View style={st.empty}>
      <Text style={[text.sm, { color: color.mutedForeground }]}>{words}</Text>
    </View>
  );
}

/** A still in a native zoom: pinch up to 5x, pan, double-tap to zoom in there or back out. */
function ZoomImage({ owner, attachment, label }: { owner: string; attachment: string; label: string }) {
  const scroll = useRef<ScrollViewInstance>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const zoom = useRef(1);
  const tapped = useRef(0);
  const tap = (x: number, y: number) => {
    const now = Date.now();
    if (now - tapped.current > 300) return void (tapped.current = now);
    tapped.current = 0;
    const out = zoom.current > 1.05;
    const width = out ? box.width : box.width / 2.5;
    const height = out ? box.height : box.height / 2.5;
    scroll.current?.scrollResponderZoomTo({ x: out ? 0 : x - width / 2, y: out ? 0 : y - height / 2, width, height, animated: true });
  };
  return (
    <ScrollView
      ref={scroll}
      style={st.fill}
      onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })}
      minimumZoomScale={1}
      maximumZoomScale={5}
      centerContent
      bouncesZoom
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={32}
      onScroll={(e) => { zoom.current = e.nativeEvent.zoomScale ?? 1; }}
    >
      {box.width > 0 ? (
        <Pressable accessibilityLabel={label} accessibilityHint="Pinch or double-tap to zoom" onPress={(e) => tap(e.nativeEvent.locationX, e.nativeEvent.locationY)} style={box}>
          {/* The thread's own tap opens its viewer; here a tap is ours. */}
          <View pointerEvents="none" style={st.fill}>
            <ThreadImage owner={owner || undefined} attachment={attachment} label={label} whole style={st.fill} />
          </View>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const st = StyleSheet.create({
  page: { flex: 1, backgroundColor: color.mockupStage },
  fill: { flex: 1 },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", padding: space(6) },
  top: { position: "absolute", top: 0, left: 0, right: 0, gap: space(2), paddingTop: space(1.5), paddingHorizontal: space(3) },
  bar: { flexDirection: "row", alignItems: "center", gap: space(1.5) },
  titlePill: { flex: 1, height: touch, borderRadius: touch / 2, paddingHorizontal: space(3.5), justifyContent: "center" },
  title: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  pills: { gap: space(1.5) },
  pill: { minHeight: 34, paddingHorizontal: space(3), borderRadius: radius.capsule, justifyContent: "center", maxWidth: space(56) },
  pillOn: { backgroundColor: color.primary },
  pillText: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground },
  pillTextOn: { color: color.primaryFg },
  bottom: { position: "absolute", left: 0, right: 0, bottom: 0, alignItems: "center", padding: space(3) },
  dock: { width: "100%", maxWidth: space(150), borderRadius: radius.surface, padding: space(3), gap: space(2) },
  why: { ...text.xs, color: color.mutedForeground },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: space(2) },
  show: { position: "absolute", top: 0, right: 0, paddingTop: space(1.5), paddingRight: space(3) },
});
