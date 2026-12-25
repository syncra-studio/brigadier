// Thread & gallery images backed by the disk LRU cache (image-cache.ts), plus an Apple Photos-grade full-screen viewer
// built on react-native-gesture-handler + Reanimated: 120 fps finger-tracking swipe-down-to-dismiss, pinch-to-zoom,
// double-tap zoom, single-tap chrome toggle, Share/Copy/Save Liquid Glass pill bar, and non-blocking toast feedback.
import { choose } from "../ask";
import * as Clipboard from "expo-clipboard";
import * as MediaLibrary from "expo-media-library/legacy";
import * as Haptics from "expo-haptics";
import { type ComponentType, memo, useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Alert, FlatList, Image as Native, type ImageStyle, Modal, Platform, Pressable, Share, type StyleProp, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { interpolate, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { SafeAreaView } from "react-native-safe-area-context";
import { PICTURE_HIGH } from "../../../app/shared/markdown";
import { ArrowUpRight as ShareIcon, Copy, Download, type IconProps, X } from "../../../app/ui/src/icons";
import { Glass, ToastLayer } from "../Glass";
import { macNow } from "../link";
import { computers } from "../mac/mac";
import { useThreadSession } from "./session-context";
import { useSheetHold } from "../sheets/hold";
import { color, fontWeight, radius, space, touch } from "../theme";
import { asFile, forgetImage, imageBase64, imageUri, keepImage, peekImageUri } from "./image-cache";

export { asFile, forgetImage, imageUri, keepImage };

/** Saves a cached image URI to Photos (add only), returning true on success. */
async function saveToPhotos(uri: string): Promise<boolean> {
  try {
    const { granted } = await MediaLibrary.requestPermissionsAsync(true);
    if (!granted) {
      Alert.alert("Couldn't save to Photos", "Brigadier may not add to your photos. Allow it in Settings › Brigadier › Photos.");
      return false;
    }
    await asFile(uri, (file) => MediaLibrary.saveToLibraryAsync(file.uri));
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    return true;
  } catch (e: any) {
    Alert.alert("Couldn't save to Photos", String(e?.message ?? e));
    return false;
  }
}

/** Puts a cached image on the clipboard: true once it's there, else it has said it isn't. */
export async function copyImage(uri: string | null): Promise<boolean> {
  try {
    await Clipboard.setImageAsync(await imageBase64(uri!));
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    return true;
  } catch {
    Alert.alert("Couldn't copy the image");
    return false;
  }
}

/** Long-press sheet for inline thumbnails: Copy, Save to Photos, Share. */
const offer = (uri: string) => {
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  void choose(undefined, ["Copy", "Save to Photos", "Share…"]).then(async (at) => {
    if (at === null) return;
    if (at === 0) {
      await copyImage(uri);
    } else if (at === 1) {
      await saveToPhotos(uri);
    } else if (at === 2) {
      await asFile(uri, (file) => Share.share({ url: file.uri })).catch(() => undefined);
    }
  });
};

/** One image a viewer shows: whose it is, its attachment id, and its label. */
export type Picture = { owner?: string | null; attachment: string; mime?: string; rev?: string; label: string };

/** Loads a picture from the disk cache or Mac, tracking loading/failed states and supporting tap-to-retry. */
export function usePicture({ owner, attachment, mime, rev = "" }: Picture) {
  const open = useThreadSession();
  const pk = (open.id && open.mac) || macNow();
  const ready = useSyncExternalStore(computers.subscribe, () => computers.get()[pk]?.ready);
  const from = owner ?? (open.id || undefined);
  const key = `${pk}\n${from ?? ""}\n${attachment}\n${rev}`;
  const syncUri = from ? peekImageUri(from, attachment, mime, rev, pk) : null;
  const [got, setGot] = useState<{ key: string; uri: string | null; done: boolean }>(() =>
    syncUri ? { key, uri: syncUri, done: true } : { key: "", uri: null, done: false },
  );
  const [tries, setTries] = useState(0);
  const uri = syncUri ?? (got.key === key ? got.uri : null);
  const failed = !syncUri && got.key === key && got.done && uri === null;

  useEffect(() => {
    let live = true;
    if (from && !uri) {
      void imageUri(from, attachment, mime, rev, pk).then((read) => {
        if (live) setGot({ key, uri: read, done: true });
      });
    }
    return () => {
      live = false;
    };
  }, [key, mime, ready, uri, tries]);

  const retry = useCallback(() => {
    if (!from) return;
    forgetImage(from, attachment, rev, pk);
    setGot({ key: "", uri: null, done: false });
    setTries((n) => n + 1);
  }, [from, attachment, rev, pk]);

  return { uri, from, failed, retry, ready };
}

// Kept, so one scrolled back into view has its room at once.
const shapes = new Map<string, number>();
/** An image in the thread or composer: loads from disk cache or Mac with spinner + retry, tap opens full-screen Viewer. */
export const ThreadImage = memo(function ThreadImage({
  set,
  style,
  whole,
  fit,
  still = false,
  ...picture
}: Picture & { style: StyleProp<ImageStyle>; whole?: boolean; fit?: boolean; /** Already full screen: a press does nothing. */ still?: boolean; set?: readonly Picture[] }) {
  const { uri, from, failed, retry, ready } = usePicture(picture);
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const [shape, setShape] = useState(() => shapes.get(picture.attachment) ?? null);
  useEffect(() => setBroken(false), [uri]);
  const sized = fit && shape ? [style as object, { aspectRatio: shape, maxWidth: PICTURE_HIGH * shape }] : style;

  if (failed || broken) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`Retry loading ${picture.label}`} onPress={() => (setBroken(false), retry())} style={[style as object, vs.placeholder]}>
        <Text style={vs.retryText}>Couldn’t load</Text>
        <Text style={vs.retryHint}>Tap to retry</Text>
      </Pressable>
    );
  }
  if (!uri) {
    return (
      <View accessibilityRole="image" accessibilityLabel={picture.label} style={[style as object, vs.placeholder]}>
        <ActivityIndicator size="small" color={color.mutedForeground} />
        {whole && <Text style={vs.retryHint}>{ready ? "Loading picture…" : "Connecting to your computer…"}</Text>}
      </View>
    );
  }
  const images = set && set.length > 1 ? set.map((each) => ({ ...each, owner: each.owner ?? from })) : [{ ...picture, owner: from }];
  return (
    <>
      <Pressable
        accessibilityRole={still ? "image" : "imagebutton"}
        accessibilityLabel={picture.label}
        accessibilityHint={still ? "Hold for Copy, Save and Share" : "Opens full screen; hold for Copy, Save and Share"}
        onPress={still ? undefined : () => setOpen(true)}
        onLongPress={() => offer(uri)}
        style={[sized as object, { overflow: "hidden" }]}
      >
        <Native
          source={{ uri }}
          style={{ width: "100%", height: "100%" }}
          resizeMode={whole ? "contain" : "cover"}
          onError={() => setBroken(true)}
          onLoad={
            fit
              ? ({ nativeEvent: { source } }) => {
                  const shape = source.width / source.height || null;
                  if (shape) shapes.set(picture.attachment, shape);
                  setShape(shape);
                }
              : undefined
          }
        />
      </Pressable>
      {open ? <Viewer images={images} index={Math.max(0, images.findIndex((each) => each.attachment === picture.attachment))} onClose={() => setOpen(false)} /> : null}
    </>
  );
});

/** Apple Photos-grade full-screen image viewer with 120 fps gesture-driven zoom, pan, swipe-down dismiss, and chrome toggle. */
export function Viewer({ images, index, onClose }: { images: readonly Picture[]; index: number; onClose: () => void }) {
  const { width, height } = useWindowDimensions();
  const [at, setAt] = useState(index);
  const [visible, setVisible] = useState(true);
  const [chrome, setChrome] = useState(true);
  const [toast, setToast] = useState<string | null>(null);
  const [scrollEnabled, setScrollEnabled] = useState(true);
  useSheetHold();
  const close = useCallback(() => (Platform.OS === "ios" ? setVisible(false) : onClose()), [onClose]);
  const dragY = useSharedValue(0);
  const chromeOpacity = useSharedValue(1);
  const current = images[at] ?? images[0]!;
  const { uri } = usePicture(current);

  const toggleChrome = useCallback(() => {
    setChrome((was) => {
      const next = !was;
      chromeOpacity.value = withTiming(next ? 1 : 0, { duration: 180 });
      return next;
    });
  }, [chromeOpacity]);

  const flash = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((now) => (now === msg ? null : now)), 1600);
  }, []);

  const onCopy = async () => {
    if (uri && (await copyImage(uri))) flash("Copied");
  };
  const onSave = async () => {
    if (!uri) return;
    if (await saveToPhotos(uri)) flash("Saved to Photos");
  };
  const onShare = async () => {
    if (!uri) return;
    void Haptics.selectionAsync();
    await asFile(uri, (file) => Share.share({ url: file.uri })).catch(() => undefined);
  };

  const backdropStyle = useAnimatedStyle(() => ({
    opacity: interpolate(Math.max(0, dragY.value), [0, 260], [1, 0.1], "clamp"),
  }));
  const chromeStyle = useAnimatedStyle(() => ({
    opacity: chromeOpacity.value * interpolate(Math.max(0, dragY.value), [0, 80], [1, 0], "clamp"),
  }));

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent supportedOrientations={["portrait", "landscape"]} onRequestClose={close} onDismiss={onClose}>
      <GestureHandlerRootView style={vs.fill}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: color.imageViewer }, backdropStyle]} />
        <FlatList
          horizontal
          pagingEnabled
          scrollEnabled={scrollEnabled && images.length > 1}
          data={images}
          initialScrollIndex={index}
          getItemLayout={(_, i) => ({ length: width, offset: width * i, index: i })}
          keyExtractor={(each, i) => `${i}\n${each.attachment}`}
          showsHorizontalScrollIndicator={false}
          onMomentumScrollEnd={(e) => {
            const next = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
            if (next !== at) (setAt(next), setScrollEnabled(true));
          }}
          renderItem={({ item, index: i }) => (
            <ZoomPage
              picture={item}
              active={i === at}
              width={width}
              height={height}
              dragY={dragY}
              onZoomChange={(zoomed) => i === at && setScrollEnabled(!zoomed)}
              onToggleChrome={toggleChrome}
              onClose={close}
            />
          )}
        />

        <Animated.View style={[vs.topWrap, chromeStyle]} pointerEvents={chrome ? "box-none" : "none"}>
          <SafeAreaView edges={["top", "left", "right"]} style={vs.bar} pointerEvents="box-none">
            <Round icon={X} label="Close image preview" onPress={close} />
            <View style={vs.titleBox} pointerEvents="none">
              {images.length > 1 ? <Text style={vs.count}>{`${at + 1} of ${images.length}`}</Text> : null}
              <Text style={vs.caption} numberOfLines={1}>{current.label}</Text>
            </View>
            <View style={vs.spacer} />
          </SafeAreaView>
        </Animated.View>

        {toast ? (
          <ToastLayer>
            <View style={{ alignItems: "center" }} pointerEvents="none">
              <Glass style={vs.toast}><Text style={vs.toastText}>{toast}</Text></Glass>
            </View>
          </ToastLayer>
        ) : null}

        <Animated.View style={[vs.bottomWrap, chromeStyle]} pointerEvents={chrome ? "box-none" : "none"}>
          <SafeAreaView edges={["bottom", "left", "right"]} style={vs.bottomBar} pointerEvents="box-none">
            <Glass style={vs.actionPill}>
              <ActionButton icon={ShareIcon} label="Share" disabled={!uri} onPress={() => void onShare()} />
              <ActionButton icon={Copy} label="Copy" disabled={!uri} onPress={() => void onCopy()} />
              <ActionButton icon={Download} label="Save" disabled={!uri} onPress={() => void onSave()} />
            </Glass>
          </SafeAreaView>
        </Animated.View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const DISMISS_Y = 110;

function ZoomPage({
  picture,
  active,
  width,
  height,
  dragY,
  onZoomChange,
  onToggleChrome,
  onClose,
}: {
  picture: Picture;
  active: boolean;
  width: number;
  height: number;
  dragY: { value: number };
  onZoomChange: (zoomed: boolean) => void;
  onToggleChrome: () => void;
  onClose: () => void;
}) {
  const { uri, failed, retry, ready } = usePicture(picture);
  const [zoomed, setZoomed] = useState(false);
  const zoom = (on: boolean) => (setZoomed(on), onZoomChange(on));
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const savedTx = useSharedValue(0);
  const savedTy = useSharedValue(0);

  // Reset zoom cleanly whenever swiping away from this page.
  useEffect(() => {
    if (!active) {
      setZoomed(false);
      scale.value = 1;
      savedScale.value = 1;
      tx.value = 0;
      ty.value = 0;
      savedTx.value = 0;
      savedTy.value = 0;
    }
  }, [active]);

  const clampOffset = (val: number, max: number) => {
    "worklet";
    return Math.max(-max, Math.min(max, val));
  };

  const pinch = Gesture.Pinch()
    .onUpdate((e) => {
      const next = Math.max(1, Math.min(5, savedScale.value * e.scale));
      scale.value = next;
    })
    .onEnd(() => {
      if (scale.value <= 1.05) {
        scale.value = withSpring(1);
        tx.value = withSpring(0);
        ty.value = withSpring(0);
        savedScale.value = 1;
        savedTx.value = 0;
        savedTy.value = 0;
        runOnJS(zoom)(false);
      } else {
        savedScale.value = scale.value;
        runOnJS(zoom)(true);
      }
    });

  const pan = Gesture.Pan()
    .minPointers(1)
    .maxPointers(2)
    .onUpdate((e) => {
      if (savedScale.value > 1.05) {
        const maxX = ((savedScale.value - 1) * width) / 2;
        const maxY = ((savedScale.value - 1) * height) / 2;
        tx.value = clampOffset(savedTx.value + e.translationX, maxX);
        ty.value = clampOffset(savedTy.value + e.translationY, maxY);
      } else if (e.translationY > 0 && Math.abs(e.translationY) > Math.abs(e.translationX)) {
        ty.value = e.translationY;
        dragY.value = e.translationY;
      }
    })
    .onEnd((e) => {
      if (savedScale.value > 1.05) {
        savedTx.value = tx.value;
        savedTy.value = ty.value;
      } else if (ty.value > DISMISS_Y || e.velocityY > 700) {
        ty.value = withTiming(height, { duration: 180 });
        dragY.value = withTiming(height, { duration: 180 });
        runOnJS(onClose)();
      } else {
        ty.value = withSpring(0);
        dragY.value = withSpring(0);
      }
    });
  // Unzoomed, only a downward drag is this page's (it closes the viewer): a sideways one is the list's, to the next picture.
  if (!zoomed) pan.activeOffsetY(12).failOffsetX([-12, 12]);

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .maxDuration(250)
    .onEnd((e) => {
      if (savedScale.value > 1.05) {
        scale.value = withSpring(1);
        tx.value = withSpring(0);
        ty.value = withSpring(0);
        savedScale.value = 1;
        savedTx.value = 0;
        savedTy.value = 0;
        runOnJS(zoom)(false);
      } else {
        const target = 2.5;
        const maxX = ((target - 1) * width) / 2;
        const maxY = ((target - 1) * height) / 2;
        const nextX = clampOffset((width / 2 - e.x) * (target - 1), maxX);
        const nextY = clampOffset((height / 2 - e.y) * (target - 1), maxY);
        scale.value = withSpring(target);
        tx.value = withSpring(nextX);
        ty.value = withSpring(nextY);
        savedScale.value = target;
        savedTx.value = nextX;
        savedTy.value = nextY;
        runOnJS(zoom)(true);
      }
    });

  const singleTap = Gesture.Tap()
    .numberOfTaps(1)
    .maxDistance(10)
    .requireExternalGestureToFail(doubleTap)
    .onEnd(() => runOnJS(onToggleChrome)());

  const composed = Gesture.Simultaneous(pinch, pan, Gesture.Exclusive(doubleTap, singleTap));

  const imgStyle = useAnimatedStyle(() => {
    const dismissScale = savedScale.value <= 1.05 ? interpolate(Math.max(0, dragY.value), [0, 300], [1, 0.86], "clamp") : 1;
    return {
      transform: [{ translateX: tx.value }, { translateY: ty.value }, { scale: scale.value * dismissScale }],
    };
  });

  return (
    <GestureDetector gesture={composed}>
      <View style={{ width, height, alignItems: "center", justifyContent: "center" }}>
        {uri ? (
          <Animated.View style={[{ width, height, alignItems: "center", justifyContent: "center" }, imgStyle]}>
            <Native source={{ uri }} style={{ width, height }} resizeMode="contain" />
          </Animated.View>
        ) : failed ? (
          <Pressable accessibilityRole="button" onPress={retry} style={vs.retryModal}>
            <Text style={vs.retryText}>Couldn’t load image</Text>
            <Text style={vs.retryHint}>Tap to retry</Text>
          </Pressable>
        ) : (
          <View style={vs.retryModal}><ActivityIndicator color={color.foreground} /><Text style={vs.retryText}>{ready ? "Loading picture…" : "Connecting to your computer…"}</Text></View>
        )}
      </View>
    </GestureDetector>
  );
}

function ActionButton({ icon: Icon, label, disabled, onPress }: { icon: ComponentType<IconProps>; label: string; disabled?: boolean; onPress: () => void }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={({ pressed }) => [vs.actionBtn, pressed && { opacity: 0.65 }, disabled && { opacity: 0.4 }]}>
      <Icon width={18} height={18} color={color.foreground} />
      <Text style={vs.actionLabel}>{label}</Text>
    </Pressable>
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
  fill: { flex: 1 },
  placeholder: { backgroundColor: color.fill, alignItems: "center", justifyContent: "center", gap: 2, padding: space(2) },
  retryText: { fontSize: 13, fontWeight: fontWeight.medium, color: color.foreground, textAlign: "center" },
  retryHint: { fontSize: 12, color: color.link, textAlign: "center" },
  retryModal: { padding: space(4), borderRadius: 14, backgroundColor: color.card, gap: 4, alignItems: "center" },
  topWrap: { position: "absolute", top: 0, left: 0, right: 0 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: space(4), paddingTop: space(2), gap: space(2) },
  spacer: { width: touch },
  titleBox: { flex: 1, alignItems: "center" },
  round: { width: touch, height: touch, borderRadius: touch / 2, alignItems: "center", justifyContent: "center" },
  count: { fontSize: 15, fontWeight: fontWeight.semibold, color: color.foreground },
  caption: { fontSize: 12, color: color.mutedForeground },
  bottomWrap: { position: "absolute", bottom: 0, left: 0, right: 0 },
  bottomBar: { alignItems: "center", paddingBottom: space(3), paddingHorizontal: space(4) },
  actionPill: { flexDirection: "row", alignItems: "center", borderRadius: radius.capsule, paddingHorizontal: space(2), paddingVertical: space(1), gap: space(1) },
  actionBtn: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 40, paddingHorizontal: space(3) },
  actionLabel: { fontSize: 14, fontWeight: fontWeight.medium, color: color.foreground },
  toast: { paddingHorizontal: space(4), paddingVertical: space(2), borderRadius: radius.capsule },
  toastText: { fontSize: 14, fontWeight: fontWeight.medium, color: color.foreground },
});
