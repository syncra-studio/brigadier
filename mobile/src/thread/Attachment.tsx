// A file that isn't an image, opened as the desktop opens it in its attachment tab (shell/attachment-tab.tsx): its text
// read only, or, for one with no text to show (a PDF, an archive), iOS's QuickLook over it as it comes, as the desktop
// shows a PDF in its viewer [D146], and its name and kind with Open and Share, so iOS can preview, keep or send it. Its
// bytes come as an image's do, through `attachment` (crates/daemon/src/remote/files.rs).
import { useEffect, useRef, useState } from "react";
import Link from "../../modules/link";
import { ActivityIndicator, Share, StyleSheet, Text } from "react-native";
import { IMAGE_FILE } from "../../../app/shared/files";
import { baseName, kindOf } from "../../../app/shared/session/composer";
import { DialogButton } from "../Button";
import { FileText } from "../sheets/FileBody";
import { Sheet } from "../sheets/Sheet";
import { color, radius, space } from "../theme";
import { asFile, imageUri, ThreadImage } from "./Image";

/** How much text is shown, so a long log doesn't stall the sheet. */
const MOST = 256 << 10;

type Read = { text: string; cut: boolean } | { uri: string } | { error: string } | null;

/** The sheet of sent or attached file `id` of `owner`'s (the open thread's session, or this phone's own unsent one). */
export function AttachmentSheet({ owner, file, onClose }: { owner: string; file: { id: string; name: string; mime: string }; onClose: () => void }) {
  const [read, setRead] = useState<Read>(null);
  const [tries, setTries] = useState(0);
  // A picture shows in the sheet itself; one a tab opened comes by its name alone, read as the thread reads one.
  const picture = IMAGE_FILE.test(file.name) || (file.mime.startsWith("image/") && !file.mime.includes("svg"));
  const mime = file.mime || (picture ? "image/png" : "application/octet-stream");
  useEffect(() => {
    let live = true;
    setRead(null);
    void (async (): Promise<Read> => {
      const uri = await imageUri(owner, file.id, mime);
      if (!uri) return { error: "Couldn't read this file from your computer." };
      if (mime === "application/pdf" || mime.startsWith("image/")) return { uri };
      let text = "";
      // Bytes that aren't text (a video, an archive) can't be read as text: QuickLook shows them.
      const binary = await asFile(uri, async (f) => void (text = await f.text()), `read-${Date.now()}`).then(() => false, () => true);
      // A NUL among its first bytes: not text.
      return binary || text.slice(0, 8192).includes("\u0000") ? { uri } : { text: text.slice(0, MOST), cut: text.length > MOST };
    })()
      .catch((e: any) => ({ error: String(e?.message ?? e) }))
      .then((next) => live && setRead(next));
    return () => void (live = false);
  }, [owner, file.id, tries]);
  const name = baseName(file.name);
  // Its copy on the phone lasts only while QuickLook shows it.
  const preview = (uri: string) => asFile(uri, (f) => Link.preview!(f.uri), name).catch(() => undefined);
  const shown = useRef(false);
  useEffect(() => {
    if (!read || !("uri" in read) || !Link.preview || mime.startsWith("image/") || shown.current) return;
    shown.current = true;
    void preview(read.uri);
  }, [read]);
  return (
    <Sheet title={name} description={kindOf(file.name, file.mime)} onClose={onClose}>
      {read === null ? (
        <><ActivityIndicator color={color.mutedForeground} /><Text style={st.note}>Loading this file from your computer…</Text></>
      ) : "error" in read ? (
        <><Text accessibilityRole="alert" style={st.error}>{read.error}</Text><DialogButton title="Try again" onPress={() => setTries((n) => n + 1)} /></>
      ) : "text" in read ? (
        <>
          <FileText code={read.text} path={name} cut={read.cut} keep={`attachment:${owner}:${file.id}`} />
          {read.cut ? <Text style={st.note}>Showing its first 256 KB.</Text> : null}
        </>
      ) : (
        <>
          {picture ? <ThreadImage owner={owner} attachment={file.id} mime={mime} label={name} style={st.image} fit whole /> : null}
          {Link.preview ? <DialogButton title="Open" onPress={() => void preview(read.uri)} /> : null}
          <DialogButton title="Share…" variant="secondary" onPress={() => void asFile(read.uri, (f) => Share.share({ url: f.uri }), name).catch(() => undefined)} />
        </>
      )}
    </Sheet>
  );
}

const st = StyleSheet.create({
  error: { fontSize: 15, color: color.destructive },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: radius.thread },
  note: { fontSize: 13, color: color.mutedForeground, paddingTop: space(2) },
});
