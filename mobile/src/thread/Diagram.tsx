import { render } from "pele";
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { useEffect, useMemo, useRef, useState } from "react";
import { AccessibilityInfo, Modal, Pressable, ScrollView, Share, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { type JsxAST, parse, Rect, Svg, SvgAst, type XmlAST } from "react-native-svg";
import { COPY_PICTURE, copyWords, DRAWING_DIAGRAM, languageName, sourceWords, undrawnWords } from "../../../app/shared/code";
import { DRAW_WORDS as D } from "../../../app/shared/draw";
import { fixedColors } from "../../../app/shared/markdown";
import { CopyButton, ToggleIconButton } from "../Button";
import { haptic } from "../haptics";
import { color, diagram, fontWeight, mono, space } from "../theme";
import { ArrowUpRight, Check, Code, Copy, Expand, ImageSquare, Nodes, X } from "../../../app/ui/src/icons";
import { asFile, Round } from "./Image";
import { RowIcon, useKept } from "./rows/parts";

const FONT = 16;
/** The enlarged diagram's ✕ bar, in points. */
const BAR = 64;

/**
 * pele's SVG as react-native-svg draws it: colours fixed, as it reads no CSS; the root's page styles dropped for its
 * font size, on a group inside it, as the root passes no font size on; each style a shape keeps (a corner's `rx`, a node's own fill) as its attribute, over the one it had, in
 * points. pele's text is escaped and its links and images are off; SvgAst runs no script, so no sanitizer here [D53].
 */
function forPhone(svg: string): string {
  // The outer svg only: an icon pele nests (an architecture diagram's) is a shape like any other.
  let root = true;
  const flat = fixedColors(svg, (name) => diagram[name]).replace(/<([\w:-]+)((?: [\w:-]+="[^"]*")*)(\s*\/?)>/g, (_, tag: string, list: string, end: string) => {
    const outer = root && tag === "svg";
    if (outer) root = false;
    const attributes = new Map([...list.matchAll(/ ([\w:-]+)="([^"]*)"/g)].map(([, name, value]) => [name!, value!]));
    const rules = attributes.get("style")?.split(";") ?? [];
    attributes.delete("style");
    if (!outer)
      for (const [name, value] of rules.map((rule) => rule.split(":").map((part) => part.trim())))
        if (name && value) attributes.set(name, value.replace(/px$/, "").replace(/"/g, "'"));
    return `<${tag}${[...attributes].map(([name, value]) => ` ${name}="${value}"`).join("")}${end}>${outer ? `<g font-size="${FONT}">` : ""}`;
  });
  return flat.replace(/<\/svg>\s*$/, "</g></svg>");
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
// react-native-svg's parser keeps a text's entities as written, so pele's `A &amp; B` is decoded once parsed, never as markup.
function decoded(node: XmlAST): XmlAST {
  node.children = node.children.map((child) =>
    typeof child !== "string"
      ? decoded(child)
      : child.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => (e[0] === "#" ? String.fromCodePoint(Number(e[1] === "x" || e[1] === "X" ? `0${e.slice(1)}` : e.slice(1))) : ENTITY[e.toLowerCase()]!)),
  );
  return node;
}

type Drawn = { ast: JsxAST | null; width: number; height: number } | { error: string };
// shortcut: never cleared, as the fold store; bound it if threads ever hold thousands of diagrams.
const drawn = new Map<string, Drawn>();
function draw(code: string, keep: string): Drawn {
  const at = `${keep}\n${code}`;
  if (!drawn.has(at)) {
    try {
      // Each block's own SVG ids, as the desktop's, so one diagram's accTitle never labels another's.
      const { svg, width, height } = render(code, { links: false, images: false, fontSize: FONT, idPrefix: `pele-${keep.replace(/[^\w-]/g, "-")}` });
      drawn.set(at, { ast: parse(forPhone(svg), decoded), width, height });
    } catch (error) {
      drawn.set(at, { error: undrawnWords(error instanceof Error ? error.message : String(error)) });
    }
  }
  return drawn.get(at)!;
}

/** The desktop's thread/diagram.tsx: a Mermaid fence drawn on the code card once it's written (`live` over), its code a tap away, copy and enlarge [D53]. */
export function Diagram({ code, keep, live }: { code: string; keep: string; live: boolean }) {
  if (live)
    return (
      <View style={st.card}>
        <View style={st.head}>
          <RowIcon icon={Nodes} tint={color.chatForeground} />
          <Text style={st.name}>{languageName("mermaid")}</Text>
        </View>
        <View style={[st.drawing, st.coming]}>
          <Text style={st.comingWords}>{DRAWING_DIAGRAM}</Text>
        </View>
      </View>
    );
  return <Finished code={code} keep={keep} />;
}

function Finished({ code, keep }: { code: string; keep: string }) {
  const [shown, setShown] = useKept(`${keep}:source`);
  const [big, setBig] = useState(false);
  const [taking, setTaking] = useState<"copy" | "share" | null>(null);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const done = useMemo(() => draw(code, keep), [code, keep]);
  const error = "error" in done ? done.error : null;
  const taken = async (png: string) => {
    setTaking(null);
    if (taking === "share") return asFile(`data:image/png;base64,${png}`, (file) => Share.share({ url: file.uri }), "diagram.png");
    await Clipboard.setImageAsync(png);
    clearTimeout(timer.current);
    haptic.success();
    setCopied(true);
    AccessibilityInfo.announceForAccessibility(copyWords(true));
    timer.current = setTimeout(() => setCopied(false), 3000);
  };
  return (
    <View style={st.card}>
      <View style={st.head}>
        <RowIcon icon={Nodes} tint={color.chatForeground} />
        <Text style={st.name}>{languageName("mermaid")}</Text>
        <View style={st.buttons}>
          {!error ? (
            <ToggleIconButton label={sourceWords(shown)} on={shown} size="code" onPress={() => setShown(!shown)}>
              <RowIcon icon={Code} tint={shown ? color.foreground : color.chatForeground} />
            </ToggleIconButton>
          ) : null}
          {!error && !shown ? (
            <>
              <ToggleIconButton label={copied ? copyWords(true) : COPY_PICTURE} on={false} size="code" onPress={() => setTaking("copy")}>
                <RowIcon icon={copied ? Check : ImageSquare} tint={color.chatForeground} />
              </ToggleIconButton>
              <ToggleIconButton label="Share" on={false} size="code" onPress={() => setTaking("share")}>
                <RowIcon icon={ArrowUpRight} tint={color.chatForeground} />
              </ToggleIconButton>
              <ToggleIconButton label={D.large} on={false} size="code" onPress={() => setBig(true)}>
                <RowIcon icon={Expand} tint={color.chatForeground} />
              </ToggleIconButton>
            </>
          ) : null}
          <CopyButton text={code} copied={copyWords(true)} size="code" />
        </View>
      </View>
      {error ? <Text style={st.error}>{error}</Text> : null}
      {"error" in done || shown ? (
        <ScrollView horizontal contentContainerStyle={st.pre}>
          <Text style={st.code} selectable>{code}</Text>
        </ScrollView>
      ) : (
        <Pressable accessibilityRole="imagebutton" accessibilityLabel={D.large} onPress={() => setBig(true)} style={st.drawing}>
          {/* The height is worked out from the whole width before `maxWidth` narrows it: held to the chart's own. */}
          <View style={{ width: "100%", maxWidth: done.width, maxHeight: done.height, aspectRatio: done.width / done.height }}>
            <SvgAst ast={done.ast} override={{ width: "100%", height: "100%" }} />
          </View>
        </Pressable>
      )}
      {taking && "ast" in done && done.ast ? <Picture {...done} ast={done.ast} onDrawn={(png) => void taken(png).catch(() => undefined)} /> : null}
      {big && "ast" in done ? <Enlarged {...done} code={code} onClose={() => setBig(false)} /> : null}
    </View>
  );
}

/** The longest side a picture gets, in points. */
const MOST = 1400;
/** The whole diagram on the card's colour as a PNG, at the screen's sharpness: iOS draws a view at the size it has, so one out of sight, there only while it's taken. */
function Picture({ ast, width, height, onDrawn }: { ast: JsxAST; width: number; height: number; onDrawn: (png: string) => void }) {
  const svg = useRef<Svg>(null);
  const fit = Math.min(1, MOST / Math.max(width, height));
  // Given to toDataURL too: without it, it takes the size last painted, which is none yet.
  const size = { width: Math.ceil(width * fit), height: Math.ceil(height * fit) };
  const [x, y, w, h] = String(ast.props.viewBox ?? `0 0 ${width} ${height}`).split(/[\s,]+/);
  return (
    <View style={st.unseen} pointerEvents="none" accessibilityElementsHidden onLayout={() => svg.current?.toDataURL(onDrawn, size)}>
      <Svg ref={svg} {...ast.props} style={undefined} {...size}>
        <Rect x={x} y={y} width={w} height={h} fill={color.codeCard} />
        {ast.children}
      </Svg>
    </View>
  );
}

/**
 * Full-screen diagram viewer with pinch-to-zoom, double-tap zoom, finger-tracking swipe-down dismiss, and Copy Mermaid.
 */
function Enlarged({ ast, width, height, code, onClose }: { ast: JsxAST | null; width: number; height: number; code: string; onClose: () => void }) {
  const screen = useWindowDimensions();
  const fit = Math.min((screen.width - 4 * space(4)) / width, (screen.height - 4 * space(4) - 2 * BAR) / height);
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);
  const dragY = useSharedValue(0);

  const pinch = Gesture.Pinch()
    .onUpdate((e) => { scale.value = Math.max(1, Math.min(5, savedScale.value * e.scale)); })
    .onEnd(() => {
      if (scale.value <= 1.05) {
        scale.value = withSpring(1);
        tx.value = withSpring(0);
        ty.value = withSpring(0);
        savedScale.value = 1;
        savedTx.value = 0;
        savedTy.value = 0;
      } else savedScale.value = scale.value;
    });
  const pan = Gesture.Pan()
    .onUpdate((e) => {
      if (savedScale.value > 1.05) {
        tx.value = savedTx.value + e.translationX;
        ty.value = savedTy.value + e.translationY;
      } else if (e.translationY > 0) {
        ty.value = e.translationY;
        dragY.value = e.translationY;
      }
    })
    .onEnd((e) => {
      if (savedScale.value > 1.05) {
        savedTx.value = tx.value;
        savedTy.value = ty.value;
      } else if (ty.value > 110 || e.velocityY > 700) {
        ty.value = withTiming(screen.height, { duration: 180 });
        runOnJS(onClose)();
      } else {
        ty.value = withSpring(0);
        dragY.value = withSpring(0);
      }
    });
  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd(() => {
      const next = savedScale.value > 1.05 ? 1 : 2.2;
      scale.value = withSpring(next);
      tx.value = withSpring(0);
      ty.value = withSpring(0);
      savedScale.value = next;
      savedTx.value = 0;
      savedTy.value = 0;
    });
  const bgStyle = useAnimatedStyle(() => ({ opacity: interpolate(Math.max(0, dragY.value), [0, 260], [1, 0.1], "clamp") }));
  const cardStyle = useAnimatedStyle(() => ({ transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value }] }));

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent supportedOrientations={["portrait", "landscape"]} onRequestClose={onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.imageViewer }, bgStyle]} />
        <GestureDetector gesture={Gesture.Simultaneous(pinch, pan, doubleTap)}>
          <View style={st.whole}>
            <Animated.View style={[st.sheet, cardStyle]}>
              <SvgAst ast={ast} override={{ width: width * fit, height: height * fit }} />
            </Animated.View>
          </View>
        </GestureDetector>
        <SafeAreaView edges={["top", "left", "right"]} style={st.bar} pointerEvents="box-none">
          <Round icon={X} label="Close" onPress={onClose} />
          <Round icon={Copy} label="Copy diagram source" onPress={() => { void Clipboard.setStringAsync(code); void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); }} />
        </SafeAreaView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const st = StyleSheet.create({
  card: { overflow: "hidden", borderRadius: 14, backgroundColor: color.codeCard },
  head: { flexDirection: "row", alignItems: "center", height: 44, gap: space(2), paddingStart: space(4), paddingEnd: space(1) },
  name: { fontSize: 15, flexShrink: 1, fontWeight: fontWeight.medium, color: color.chatForeground },
  buttons: { flexDirection: "row", alignItems: "center", marginStart: "auto" },
  pre: { paddingHorizontal: space(4), paddingBottom: space(3) },
  code: { fontSize: 13, lineHeight: 20, fontFamily: mono, color: color.chatForeground },
  error: { fontSize: 13, color: color.destructive, paddingHorizontal: space(4), paddingBottom: space(2) },
  drawing: { alignItems: "center", justifyContent: "center", paddingHorizontal: space(4), paddingBottom: space(4) },
  // The room held for a diagram while it's written.
  coming: { minHeight: space(48) },
  comingWords: { fontSize: 13, color: color.mutedForeground },
  sheet: { padding: space(4), borderRadius: 14, backgroundColor: color.codeCard },
  unseen: { position: "absolute", top: "100%", left: 0 },
  whole: { flexGrow: 1, alignItems: "center", justifyContent: "center" },
  bar: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", justifyContent: "space-between", paddingHorizontal: space(4), paddingTop: space(2) },
});
