// An image the thread names, read from the Mac with `attachment` in 256 KiB pieces (crates/daemon/src/remote/files.rs): a
// session's sent and viewed images, and this phone's own unsent files. A grey square until it is in.
import { choose } from "../ask";
import * as Clipboard from "expo-clipboard";
import { File, Paths } from "expo-file-system";
import * as MediaLibrary from "expo-media-library/legacy";
import { type ComponentType, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, Animated, FlatList, Image as Native, type ImageStyle, Modal, Platform, Pressable, ScrollView, type ScrollViewInstance, Share, type StyleProp, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import * as Haptics from "expo-haptics";
import { SafeAreaView } from "react-native-safe-area-context";
import { A2UI_WORDS } from "../../../app/shared/words";
import { Download, type IconProps, X } from "../../../app/ui/src/icons";
import { Glass } from "../Glass";
import { ask, fromBase64, macNow, toBase64 } from "../link";
import { lists, thread } from "../mac/mac";
import { useSheetHold } from "../sheets/Sheet";
import { color, fontWeight, space, text, touch } from "../theme";

// shortcut: every image read this run stays in memory as a data URI; fine for a thread's few, upgrade to a file cache if threads hold many.
const read = new Map<string, Promise<string | null>>();
// Ids are each Mac's own: one Mac's image never stands in for another's; `rev`, a redrawn one under the same id.
const keyOf = (owner: string, attachment: string, rev = "", sentRaster = false) => `${macNow()}\n${owner}\n${attachment}\n${rev}\n${sentRaster}`;

/** The image's bytes as a data URI, or null when the Mac hasn't it (or the stream ended: tried again next time). */
export function imageUri(owner: string, attachment: string, mime = "image/png", rev = "", sentRaster = false): Promise<string | null> {
  const key = keyOf(owner, attachment, rev, sentRaster);
  const had = read.get(key);
  if (had) return had;
  const going = (async () => {
    const pieces: Uint8Array[] = [];
    let offset = 0;
    let mediaType = mime;
    for (;;) {
      const reply = await ask({ op: "attachment", owner, attachment, offset, ...(sentRaster ? { sentRaster } : {}) });
      // The stream's pieces for this minute are spent (remote/bridge.rs): asked again once some free.
      if (reply.error === "busy") {
        await new Promise((wake) => setTimeout(wake, 2000));
        continue;
      }
      if (!reply.ok) return null;
      if (sentRaster && offset === 0) {
        const ext = /\.(png|jpe?g|gif|webp)$/i.exec(reply.name)?.[1]?.toLowerCase();
        if (!ext) return null;
        mediaType = `image/${ext === "jpg" ? "jpeg" : ext}`;
      }
      const piece = fromBase64(reply.data);
      pieces.push(piece);
      offset += piece.length;
      if (reply.done || piece.length === 0) break;
    }
    const all = new Uint8Array(offset);
    let at = 0;
    for (const piece of pieces) all.set(piece, (at += piece.length) - piece.length);
    return `data:${mediaType};base64,${toBase64(all)}`;
  })().catch(() => null);
  read.set(key, going);
  // A failed read isn't kept, so the next draw asks again.
  void going.then((uri) => uri === null && read.delete(key));
  return going;
}

/** Read again next time: a viewed image's id is its path's, and the file there may have changed since. */
export const forgetImage = (owner: string, attachment: string) => void read.delete(keyOf(owner, attachment));

/** An image this phone sent the Mac (a picked photo), drawn from its own bytes rather than read back. */
export const keepImage = (owner: string, attachment: string, uri: string) => void read.set(keyOf(owner, attachment), Promise.resolve(uri));

/** A data URI's bytes as a file in the app's cache, by `name` (an image's own by its kind), for `use`; the file goes whatever happens. */
export async function asFile(uri: string, use: (file: File) => Promise<unknown>, name?: string) {
  const ext = /^data:image\/([a-z0-9.+-]+);/i.exec(uri)?.[1]?.replace("jpeg", "jpg").replace(/[^a-z0-9]/gi, "") || "png";
  const file = new File(Paths.cache, name ?? `image-${Date.now()}.${ext}`);
  try {
    file.create({ overwrite: true });
    await file.write(uri.slice(uri.indexOf(",") + 1), { encoding: "base64" });
    await use(file);
  } finally {
    try {
      if (file.exists) file.delete();
    } catch {
      // Gone already.
    }
  }
}

/** Saves a data URI's image to Photos (add only), as the desktop viewer's Download. */
async function saveToPhotos(uri: string) {
  try {
    const { granted } = await MediaLibrary.requestPermissionsAsync(true);
    if (!granted) return Alert.alert("Couldn't save to Photos", "Brigadier may not add to your photos. Allow it in Settings › Brigadier › Photos.");
    await asFile(uri, (file) => MediaLibrary.saveToLibraryAsync(file.uri));
    Alert.alert("Saved to Photos");
  } catch (e: any) {
    Alert.alert("Couldn't save to Photos", String(e?.message ?? e));
  }
}

/** The desktop's right-click menu on an image (Copy, Download), for a finger held on it; Share is the phone's own. */
const offer = (uri: string) =>
  (void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light), choose(undefined, ["Copy", "Save to Photos", "Share…"]).then((at) => {
    if (at === null) return;
    if (at === 0) void Clipboard.setImageAsync(uri.slice(uri.indexOf(",") + 1)).catch(() => Alert.alert("Couldn't copy the image"));
    else if (at === 1) void saveToPhotos(uri);
    else if (at === 2) void asFile(uri, (file) => Share.share({ url: file.uri })).catch(() => undefined);
  }));

/** One image a viewer shows, as the desktop's ViewerImage: whose it is, its id there, and its name. */
export type Picture = { owner?: string | null; attachment: string; mime?: string; rev?: string; sentRaster?: boolean; label: string };

/** A picture's bytes once read, as a data URI; null till then, or when the Mac hasn't it. */
function usePicture({ owner, attachment, mime, rev = "", sentRaster = false }: Picture) {
  const open = useSyncExternalStore(thread.subscribe, () => thread.get()?.id);
  // Signed in again: a read that failed meanwhile is tried again.
  const ready = useSyncExternalStore(lists.subscribe, () => lists.get().ready);
  const from = owner ?? open;
  // The image drawn, by what it is: a lost stream keeps it; another image starts grey.
  const [got, setGot] = useState<{ key: string; uri: string | null }>({ key: "", uri: null });
  const key = keyOf(from ?? "", attachment, rev, sentRaster);
  const uri = got.key === key ? got.uri : null;
  useEffect(() => {
    let live = true;
    if (from && ready && !uri) void imageUri(from, attachment, mime, rev, sentRaster).then((read) => live && (read || sentRaster) && setGot({ key, uri: read }));
    return () => {
      live = false;
    };
  }, [key, mime, ready, uri]);
  return { uri, from, failed: sentRaster && got.key === key && uri === null };
}

/**
 * An image of the open thread's session (or `owner`'s), drawn once its bytes are in. A tap opens it whole in the viewer,
 * among `set` (its message's images) when it is one of several; held, Copy, Save to Photos and Share.
 */
export function ThreadImage({ set, style, whole, fit, ...picture }: Picture & { style: StyleProp<ImageStyle>; /** Fitted whole in its box, not cropped to fill it. */ whole?: boolean; /** Its box takes the image's own shape once read, at most as wide as the desktop's ReplyImage (widthOf, D289). */ fit?: boolean; set?: readonly Picture[] }) {
  const { uri, from, failed } = usePicture(picture);
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const [shape, setShape] = useState<number | null>(null);
  const sized = fit && shape ? [style as object, { aspectRatio: shape, maxWidth: shape >= 2 ? "100%" : shape > 1.01 ? space(120) : space(100) }] : style;
  if (failed || broken) return <Text style={[text.sm, { color: color.mutedForeground }]}>{A2UI_WORDS.unavailableImage(picture.label)}</Text>;
  if (!uri) return <View accessibilityRole="image" accessibilityLabel={picture.label} style={[style as object, { backgroundColor: color.fill }]} />;
  const images = set && set.length > 1 ? set.map((each) => ({ ...each, owner: each.owner ?? from })) : [{ ...picture, owner: from }];
  return (
    <>
      {/* The box is the Pressable's, so a width in percent still has its parent's to go by. */}
      <Pressable accessibilityRole="imagebutton" accessibilityLabel={picture.label} accessibilityHint="Opens it whole; hold for Copy, Save and Share" onPress={() => setOpen(true)} onLongPress={() => offer(uri)} style={[sized as object, { overflow: "hidden" }]}>
        <Native source={{ uri }} style={{ width: "100%", height: "100%" }} resizeMode={whole ? "contain" : "cover"} onError={picture.sentRaster ? () => setBroken(true) : undefined} onLoad={fit ? (e) => setShape(e.nativeEvent.source.width / e.nativeEvent.source.height || null) : undefined} />
      </Pressable>
      {/* Beside the thumbnail, not in it, so no touch in the viewer reaches the thumbnail's own. */}
      {open ? <Viewer images={images} index={Math.max(0, images.findIndex((each) => each.attachment === picture.attachment))} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

/**
 * The desktop's image viewer (components/image-viewer.tsx) for a finger, as Photos': the image whole over its near-black
 * backdrop; pinch or a double tap zooms, a swipe across goes between a set's images ("2 of 5"), a swipe down closes
 * it, fading the backdrop as it goes. ✕ and Download (to Photos) as the desktop's buttons; held, Copy, Save and Share.
 */
export function Viewer({ images, index, onClose }: { images: readonly Picture[]; index: number; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const [at, setAt] = useState(index);
  const [visible, setVisible] = useState(true);
  useSheetHold();
  const close = () => Platform.OS === "ios" ? setVisible(false) : onClose();
  const pull = useRef(new Animated.Value(0)).current;
  const fade = pull.interpolate({ inputRange: [-240, 0, 240], outputRange: [0, 1, 0], extrapolate: "clamp" });
  const { uri } = usePicture(images[at] ?? images[0]!);
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent supportedOrientations={["portrait", "landscape"]} onRequestClose={close} onDismiss={onClose}>
      <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.imageViewer, opacity: fade }]} />
      <FlatList
        horizontal
        pagingEnabled
        data={images}
        initialScrollIndex={index}
        getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
        keyExtractor={(each, i) => `${i}\n${each.attachment}`}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setAt(Math.round(e.nativeEvent.contentOffset.x / width))}
        renderItem={({ item }) => <Page picture={item} width={width} height={height} pull={pull} onClose={close} />}
      />
      <SafeAreaView edges={["top", "left", "right"]} style={vs.bar} pointerEvents="box-none">
        <Round icon={X} label="Close image preview" onPress={close} />
        <Text style={vs.count}>{images.length > 1 ? `${at + 1} of ${images.length}` : ""}</Text>
        <Round icon={Download} label="Download image" disabled={!uri} onPress={() => uri && void saveToPhotos(uri)} />
      </SafeAreaView>
    </Modal>
  );
}

/** How far a drag down (or up) at full size goes before it closes the viewer, in points. */
const DISMISS = 90;
/** How long two taps may be apart to count as one double tap, in ms. */
const DOUBLE_TAP = 300;

/** One image of the viewer, in its own zooming scroll view, so iOS pinches, pans and bounces it as Photos does. */
function Page({ picture, width, height, pull, onClose }: { picture: Picture; width: number; height: number; pull: Animated.Value; onClose: () => void }) {
  const { uri } = usePicture(picture);
  const zoom = useRef<ScrollViewInstance>(null);
  const scale = useRef(1);
  const tapped = useRef(0);
  // A double tap zooms in on where it fell, or back out to the whole image.
  const tap = (x: number, y: number) => {
    const now = Date.now();
    if (now - tapped.current > DOUBLE_TAP) return void (tapped.current = now);
    tapped.current = 0;
    const [w, h] = scale.current > 1.01 ? [width, height] : [width / 2.5, height / 2.5];
    zoom.current?.scrollResponderZoomTo({ x: scale.current > 1.01 ? 0 : x - w / 2, y: scale.current > 1.01 ? 0 : y - h / 2, width: w, height: h, animated: true });
  };
  return (
    <ScrollView
      ref={zoom}
      style={{ width, height }}
      contentContainerStyle={{ width, height }}
      minimumZoomScale={1}
      maximumZoomScale={5}
      centerContent
      bouncesZoom
      alwaysBounceVertical
      showsHorizontalScrollIndicator={false}
      showsVerticalScrollIndicator={false}
      scrollEventThrottle={16}
      onScroll={(e) => {
        scale.current = e.nativeEvent.zoomScale ?? 1;
        if (scale.current <= 1.01) pull.setValue(e.nativeEvent.contentOffset.y);
      }}
      onScrollEndDrag={(e) => {
        if ((e.nativeEvent.zoomScale ?? 1) <= 1.01 && Math.abs(e.nativeEvent.contentOffset.y) > DISMISS) onClose();
      }}
    >
      <Pressable accessibilityRole="image" accessibilityLabel={picture.label} onPress={(e) => tap(e.nativeEvent.locationX, e.nativeEvent.locationY)} onLongPress={() => uri && offer(uri)} style={vs.page}>
        {uri ? <Native source={{ uri }} style={{ width, height }} resizeMode="contain" /> : <ActivityIndicator color={color.foreground} />}
      </Pressable>
    </ScrollView>
  );
}

/** A round glass button with a desktop icon, as the Browser's bar has. */
export function Round({ icon: Icon, label, disabled, onPress }: { icon: ComponentType<IconProps>; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}>
      <Glass interactive style={vs.round}>
        <Icon width={17} height={17} color={disabled ? color.placeholder : color.foreground} />
      </Glass>
    </Pressable>
  );
}

const vs = StyleSheet.create({
  bar: { position: "absolute", top: 0, left: 0, right: 0, flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(4), paddingTop: space(2) },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  count: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  page: { flex: 1, alignItems: "center", justifyContent: "center" },
});
