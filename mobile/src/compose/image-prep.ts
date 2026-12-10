// Resizes and compresses large photos on-device before upload so 12MP/48MP iPhone photos upload 10x faster and stay
// well under the 10 MB attachment ceiling. Animated GIFs and non-image files pass through untouched.
import { useEffect, useRef } from "react";
import * as DocumentPicker from "expo-document-picker";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { Image } from "react-native";
import Link from "../../modules/link";
import { haptic } from "../haptics";
import { withSheetHold } from "../sheets/Sheet";
import type { Picked } from "./state";

/** Enables native image paste while `active` and forwards pasted clipboard images to `onPaste`. */
export function useImagePaste(active: boolean, onPaste: (picked: Picked) => void) {
  const latest = useRef(onPaste);
  latest.current = onPaste;
  useEffect(() => {
    Link.setImagePasteEnabled?.(active);
    if (!active) return;
    const sub = Link.addListener("pastedImage", (event) => {
      haptic.light();
      latest.current({ uri: event.uri, name: event.name, mime: event.mime, size: event.size });
    });
    return () => {
      sub.remove();
      Link.setImagePasteEnabled?.(false);
    };
  }, [active]);
}

export const pickCamera = () =>
  withSheetHold(async () => {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return null;
    const got = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 });
    return got.canceled ? null : got.assets.map((each): Picked => ({ uri: each.uri, name: each.fileName || `Photo-${Date.now()}.jpg`, mime: each.mimeType ?? "image/jpeg", size: each.fileSize }));
  });

export const pickPhotos = () =>
  withSheetHold(async () => {
    const got = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsMultipleSelection: true, preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible });
    return got.canceled ? null : got.assets.map((each): Picked => ({ uri: each.uri, name: each.fileName || `Image.${each.mimeType?.split("/")[1] ?? "jpg"}`, mime: each.mimeType, size: each.fileSize }));
  });

export const pickDocuments = () =>
  withSheetHold(async () => {
    const got = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    return got.canceled ? null : got.assets.map((each): Picked => ({ uri: each.uri, name: each.name, mime: each.mimeType, size: each.size }));
  });

const MAX_EDGE = 2048;
const COMPRESS_OVER_BYTES = 500 * 1024;
const COMPRESS_QUALITY = 0.85;

function dimensions(uri: string): Promise<{ width: number; height: number } | null> {
  return new Promise((done) => {
    Image.getSize(
      uri,
      (width, height) => done({ width, height }),
      () => done(null),
    );
  });
}

/** Returns an upload-ready copy of `picked`, resizing/compressing oversized raster photos while leaving GIFs & docs intact. */
export async function prepareImage(picked: Picked, actualSize: number): Promise<Picked> {
  const mime = (picked.mime ?? "").toLowerCase();
  const isImage = mime.startsWith("image/") || /\.(heic|heif|jpe?g|png|webp)$/i.test(picked.name);
  if (!isImage || mime === "image/gif" || /\.gif$/i.test(picked.name) || mime === "image/svg+xml") return picked;

  const isHeic = mime.includes("heic") || mime.includes("heif") || /\.(heic|heif)$/i.test(picked.name);
  const size = await dimensions(picked.uri);
  const longest = size ? Math.max(size.width, size.height) : 0;
  const needsResize = longest > MAX_EDGE;
  const needsCompress = isHeic || needsResize || actualSize > COMPRESS_OVER_BYTES;
  if (!needsCompress) return picked;

  try {
    const ctx = ImageManipulator.manipulate(picked.uri);
    if (needsResize && size) {
      if (size.width >= size.height) ctx.resize({ width: MAX_EDGE });
      else ctx.resize({ height: MAX_EDGE });
    }
    const rendered = await ctx.renderAsync();
    const keepPng = mime === "image/png" && actualSize <= 2 * 1024 * 1024 && !needsResize;
    const saved = await rendered.saveAsync({
      format: keepPng ? SaveFormat.PNG : SaveFormat.JPEG,
      compress: keepPng ? 1 : COMPRESS_QUALITY,
    });
    const base = picked.name.replace(/\.[^.]*$/, "") || "Photo";
    return {
      uri: saved.uri,
      name: keepPng ? `${base}.png` : `${base}.jpg`,
      mime: keepPng ? "image/png" : "image/jpeg",
      size: undefined,
    };
  } catch {
    return picked;
  }
}
