import { createContext, useContext, useEffect, useState } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { daemonRun } from "../../session/composer";
import { urlOf } from "../../session/files";
import type { Item } from "../../thread/item";
import { imageWidthBucket, linkPath, pictureSize } from "../../../../shared/markdown";
import { FileRef } from "../../thread/refs";
import { cx } from "../cx";
import { ImageContextMenu, ImagePreview } from "../image-viewer";
import { showToast } from "../toast";
import { pathOf } from "../../../../shared/markdown";
import { fileManager } from "../../../../shared/files";
import type { ToolStep } from "../../../../shared/live-work";
import { fileName, useSeenWords } from "../../../../shared/thread-rows";
import { IMAGE_WORDS } from "../../../../shared/words";
import { Images } from "../../icons/browser";
import { useKept } from "../../thread/kept";
import { Chevron, ROW, StepIcon, TOGGLE, Words } from "./activity-row";

export type Size = { width: number; height: number };

/** Its width class by its shape [D289]. */
export const widthOf = (size: Size | null) => ({ full: "max-w-full", wide: "max-w-120", narrow: "max-w-100" })[imageWidthBucket(size && size.width / size.height)];

export const revealIn = (owner: string, file: string) =>
  void daemonRun(["attach", owner, "reveal", file]).then((reply) => !reply.ok && showToast(String(reply.error ?? `Couldn't show the image in ${fileManager(window.brigadier?.platform)}`), { tone: "error" }));

/** What the agent that used a night's result saw: up to three in a row, each with its line, the viewer stepping through them all. */
export function SeenImages({ pictures }: { pictures: NonNullable<Extract<Item, { moment: "report" }>["pictures"]> }) {
  const owner = useContext(SessionOfThread)?.id;
  if (!owner || pictures.length === 0) return null;
  const images = pictures.map(({ attachment, name }) => ({ name, url: urlOf(owner, attachment), reveal: () => revealIn(owner, attachment) }));
  return (
    <div className="flex gap-3">
      {pictures.slice(0, 3).map(({ attachment, caption, width, height }, index) => (
        <figure key={attachment} className="flex max-w-120 min-w-0 flex-1 flex-col gap-1.5">
          <ImagePreview {...images[index]!} gallery={{ images, index }}>
            <ImageContextMenu image={images[index]!}>
              <button type="button" aria-label={`Open image: ${caption}`} className="block aspect-16/10 w-full cursor-zoom-in overflow-hidden rounded-row border border-divider bg-background focus-visible:focus-ring">
                <img src={images[index]!.url} alt={caption} className={cx("size-full", height > width ? "object-contain" : "object-cover object-top")} />
              </button>
            </ImageContextMenu>
          </ImagePreview>
          <figcaption className="line-clamp-2 text-xs text-muted-foreground">{caption}</figcaption>
        </figure>
      ))}
    </div>
  );
}

/** `small`: what the strip draws. */
type Looked = { name: string; url: string; small: string; size: Size; reveal?: () => void };
/** Each picture the agent looked at once it can be drawn, null when it's gone; kept while the app runs, so a row scrolled back stands still. */
const looked = new Map<string, Looked | null>();
async function lookAt(owner: string, step: ToolStep): Promise<Looked | null> {
  const path = step.input.trim();
  const url = step.picture ? urlOf(owner, step.picture) : "";
  const size = url ? await drawable(url) : null;
  if (size) return { name: fileName(path), url, small: await smallOf(url, size), size, reveal: path.startsWith("/") ? () => revealIn(owner, path) : undefined };
  // Read before copies were kept, or by a path in its checkout.
  const found = await pictureOf(`${owner}\n${step.id}\n${path}`, owner, path, false).read;
  return found.size && { name: found.name, url: found.url, small: await smallOf(found.url, found.size), size: found.size, reveal: found.at ? () => revealIn(owner, found.at!) : undefined };
}
/** A picture's small copy for the strip, the whole file where one can't be made: drawn from the file, a screenshot is decoded in full again each time its tab is shown. */
async function smallOf(url: string, size: Size): Promise<string> {
  const height = 80 * Math.max(2, Math.ceil(devicePixelRatio));
  if (size.height <= height) return url;
  try {
    // The file as a blob is decoded off the main thread, an <img> on it; the app's scheme has no fetch.
    const file = await new Promise<Blob>((done, failed) => {
      const request = new XMLHttpRequest();
      request.open("GET", url);
      request.responseType = "blob";
      request.onload = () => done(request.response);
      request.onerror = failed;
      request.send();
    });
    const bitmap = await createImageBitmap(file, { resizeHeight: height, resizeQuality: "medium" });
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    canvas.getContext("bitmaprenderer")!.transferFromImageBitmap(bitmap);
    return URL.createObjectURL(await canvas.convertToBlob());
  } catch {
    return url;
  }
}

/** Pictures the agent looked at, one after another: "Viewed 3 images" over a strip of them, whole and small, the viewer stepping through all. Folded, and none read, until it's opened; one that's gone is said after the rest. `opened`: by find or a jump, which `onFold` takes back. */
export function SeenRow({ keep, members, opened, onFold }: { keep: string; members: readonly Item[]; opened: boolean; onFold: () => void }) {
  const owner = useContext(SessionOfThread)?.id ?? "";
  const { words, live, seen } = useSeenWords(members);
  // A click's is its own: the list, which counts no match in an opened group's steps, still counts these by name.
  const [clicked, setClicked] = useKept(`${keep}:seen`);
  const open = opened || clicked;
  const toggle = () => {
    setClicked(!open);
    if (opened) onFold();
  };
  const [, drawn] = useState(0);
  const keyOf = (step: ToolStep) => `${owner}\n${step.id}`;
  useEffect(() => {
    if (!open) return;
    let on = true;
    for (const step of seen) {
      // One that was gone is looked for again: it may be back.
      if (looked.get(keyOf(step))) continue;
      void lookAt(owner, step).catch(() => null).then((picture) => {
        looked.set(keyOf(step), picture);
        if (on) drawn((n) => n + 1);
      });
    }
    return () => void (on = false);
  }, [open, owner, seen.map((step) => step.id).join("\n")]);
  const shown = seen.flatMap((step) => {
    const picture = looked.get(keyOf(step));
    return picture ? [{ id: step.id, ...picture }] : [];
  });
  const strip = live || seen.length > 0;
  return (
    <div className="flex min-w-0 flex-col">
      <button type="button" disabled={!strip} aria-expanded={strip ? open : undefined} onClick={toggle} className={cx(ROW, strip && TOGGLE)}>
        <StepIcon icon={Images} />
        <Words verb={words} live={live} />
        {strip && <Chevron />}
      </button>
      {strip && open && (
        <div className="ms-2 mt-2 flex h-20 min-w-0 items-start gap-1 overflow-x-auto border-s border-divider ps-3.75 *:shrink-0">
          {shown.map((image, index) => (
            <ImagePreview key={image.id} {...image} gallery={{ images: shown, index }}>
              <ImageContextMenu image={image}>
                <button type="button" data-step={image.id} aria-label={`Open image: ${image.name}`} className="block cursor-zoom-in overflow-hidden rounded-control focus-visible:focus-ring">
                  <img src={image.small} alt={image.name} width={image.size.width} height={image.size.height} className="max-h-20 w-auto max-w-none" />
                </button>
              </ImageContextMenu>
            </ImagePreview>
          ))}
          {seen.some((step) => looked.get(keyOf(step)) === null) && <span className="text-sm text-muted-foreground">{IMAGE_WORDS.missing}</span>}
        </div>
      )}
    </div>
  );
}

/** Its size once it can be drawn, so it never shows broken; null when it can't. */
export async function drawable(url: string): Promise<Size | null> {
  const picture = new Image();
  picture.src = url;
  return picture.decode().then(
    () => (picture.naturalWidth ? { width: picture.naturalWidth, height: picture.naturalHeight } : null),
    () => null,
  );
}

/** Its reply is still being written. */
export const Streaming = createContext(false);

/** Inside a link: a click there is the link's, so an image draws plain and its words are plain. */
export const InLink = createContext(false);

/** An image that can't be drawn, as its alt text or file name: a link where it can be opened, a web image's in the browser, a file's by `onOpen`. */
export function ImageWords({ src, alt, onOpen }: { src?: string; alt?: string; onOpen?: () => void }) {
  const inLink = useContext(InLink);
  const web = /^(https?:|\/\/)/i.test(src ?? "");
  const words = alt || linkPath(web ? src!.replace(/[?#].*/, "") : (src ?? "")).split("/").findLast(Boolean) || "Image";
  const link = web ? <a href={src!.replace(/^\/\//, "https://")} target="_blank" rel="noreferrer">{words}</a> : onOpen && <FileRef word={words} open={onOpen} />;
  return <span data-slot="image-words">{(!inLink && link) || words}</span>;
}

/** `early`: read while its reply was still being written. */
type Picture = { name: string; url: string; size: Size | null; at?: string; early: boolean };
/** Read once for each place it's in, kept while the app runs: a row scrolled back, or drawn again as its text streams, has it at once. */
const pictures = new Map<string, { picture?: Picture; read: Promise<Picture> }>();
let reads = 0;
/** One that couldn't be drawn while its reply was written is read once more when that ends: it may be there by then. */
const again = (picture: Picture, streaming: boolean) => !picture.size && picture.early && !streaming;
function pictureOf(key: string, owner: string, src: string, streaming: boolean) {
  const had = pictures.get(key);
  if (had && !(had.picture && again(had.picture, streaming))) return had;
  const path = pathOf(src);
  const read = daemonRun(["attach", owner, "view", path]).then(async (reply): Promise<Picture> => {
    // The same copy's address may hold a newer picture: each read asks for it anew.
    const url = reply.ok ? `${urlOf(owner, reply.id)}?${++reads}` : "";
    const picture = { name: path.split("/").pop()!, url, size: url ? await drawable(url) : null, at: reply.at ?? undefined, early: streaming };
    entry.picture = picture;
    // One that can't be drawn yet may be by the next time its row is.
    if (!picture.size) setTimeout(() => pictures.get(key) === entry && pictures.delete(key), 10_000);
    return picture;
  });
  const entry: { picture?: Picture; read: Promise<Picture> } = { read };
  pictures.set(key, entry);
  return entry;
}

type Video = { url: string; at?: string };
/** A video a reply names by its path (a device's recording): played from this Mac's own copy (`attach peek`), read once a place. */
const videos = new Map<string, { got?: Video; read: Promise<Video> }>();
/** The size of each picture and video that has loaded, by its URL, so its row scrolled back holds its room. */
export const sizes = new Map<string, Size>();

/**
 * A thread's video by its path, sized as its image would be, with the platform's own controls. Nothing while it's
 * read; one that can't be read or played (gone, still written) is its words, read once more when its reply ends.
 */
export function ReplyVideo({ src, alt, owner, keep }: { src: string; alt?: string; owner: string; keep: string }) {
  const key = `${owner}\n${keep}\n${src}`;
  const streaming = useContext(Streaming);
  const [video, setVideo] = useState<Video | null>(() => videos.get(key)?.got ?? null);
  const [size, setSize] = useState<Size | null>(() => (video && sizes.get(video.url)) ?? null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let kept = videos.get(key);
    if (!kept) {
      const read = daemonRun(["attach", owner, "peek", pathOf(src)]).then(
        (reply) => ({ url: reply.ok ? `${urlOf(owner, reply.id)}?${++reads}` : "", at: reply.at ?? undefined }),
        () => ({ url: "" }),
      );
      videos.set(key, (kept = { read }));
    }
    const entry = kept;
    let live = true;
    void entry.read.then((got) => {
      entry.got = got;
      if (!got.url) videos.delete(key);
      if (live) {
        setVideo(got);
        setBroken(false);
      }
    });
    return () => void (live = false);
  }, [key, streaming]);
  if (!video) return null;
  const reveal = video.at ? () => revealIn(owner, video.at!) : undefined;
  if (!video.url || broken) return <ImageWords src={src} alt={alt} onOpen={reveal} />;
  return (
    <span data-slot="reply-video" className={cx("my-3 block w-fit overflow-hidden rounded-image", widthOf(size))}>
      <video
        src={video.url}
        controls
        playsInline
        preload="metadata"
        aria-label={alt || "Video"}
        {...(size && pictureSize(size))}
        onLoadedMetadata={(event) => {
          const got = { width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight };
          sizes.set(video.url, got);
          setSize(got);
        }}
        onError={() => setBroken(true)}
        className="block h-auto max-w-full"
      />
    </span>
  );
}

/** A reply's pictures by their paths, each once it's read: undefined until then. */
export function useReplyPictures(owner: string, keep: string, srcs: readonly string[]): (Picture | undefined)[] {
  const streaming = useContext(Streaming);
  const keys = srcs.map((src) => `${owner}\n${keep}\n${src}`);
  const [read, setRead] = useState<Readonly<Record<string, Picture | undefined>>>(() => Object.fromEntries(keys.map((key) => [key, pictures.get(key)?.picture])));
  const got = keys.map((key) => read[key]);
  useEffect(() => {
    let live = true;
    keys.forEach((key, at) => {
      const picture = got[at];
      if (picture && !again(picture, streaming)) return;
      void pictureOf(key, owner, srcs[at]!, streaming).read.then((picture) => live && setRead((was) => ({ ...was, [key]: picture })));
    });
    return () => void (live = false);
    // `got` changes only as `read` does.
  }, [keys.join("\n"), streaming, read]);
  return got;
}

/** A thread's image by a path on disk or in its checkout, from the session's own copy, drawn as one the agent makes; nothing until it can be. */
export function ReplyImage({ src, alt, title, owner, keep }: { src: string; alt?: string; title?: string; owner: string; keep: string }) {
  const inLink = useContext(InLink);
  const [picture] = useReplyPictures(owner, keep, [src]);
  const [broken, setBroken] = useState(false);
  if (!picture) return null;
  const { name, url, size, at } = picture;
  const reveal = at ? () => revealIn(owner, at) : undefined;
  if (!size || broken) return <ImageWords src={src} alt={alt} onOpen={reveal} />;
  const drawn = <img src={url} alt={alt || name} title={title} {...pictureSize(size)} onError={() => setBroken(true)} className="block h-auto max-w-full" />;
  const look = cx("my-3 block w-fit overflow-hidden rounded-image", widthOf(size));
  if (inLink) return <span data-slot="reply-image" className={look}>{drawn}</span>;
  return (
    <ImagePreview url={url} name={name} reveal={reveal}>
      <ImageContextMenu image={{ name, url, reveal }}>
        <button type="button" aria-label={alt ? `Open image: ${alt}` : "Open image"} data-slot="reply-image" className={cx(look, "cursor-zoom-in focus-visible:focus-ring")}>
          {drawn}
        </button>
      </ImageContextMenu>
    </ImagePreview>
  );
}
