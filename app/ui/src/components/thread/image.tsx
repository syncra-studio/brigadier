import { createContext, useContext, useEffect, useState } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { daemonRun } from "../../session/composer";
import { urlOf } from "../../session/files";
import type { Item } from "../../thread/item";
import { imageWidthBucket, linkPath } from "../../../../shared/markdown";
import { FileRef } from "../../thread/refs";
import { cx } from "../cx";
import { ImageContextMenu, ImagePreview } from "../image-viewer";
import { showToast } from "../toast";
import { A2UI_WORDS } from "../../../../shared/words";
import { pathOf } from "../../../../shared/markdown";
import { fileManager } from "../../../../shared/files";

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

/** A generated widget can preview a sent image from its own session. */
export function SentWidgetImage({ owner, attachment, description }: {
  owner?: string; attachment?: string; description: string;
}) {
  const [size, setSize] = useState<Size | null>(null);
  const [broken, setBroken] = useState(false);
  if (!owner || !attachment || broken) {
    return <p className="text-sm text-muted-foreground">{A2UI_WORDS.unavailableImage(description)}</p>;
  }
  const url = `/a2ui-image/${encodeURIComponent(owner)}/${attachment}`;
  const name = description || "Attachment";
  return (
    <ImagePreview url={url} name={name}>
      <button type="button" aria-label={`Open image: ${name}`} className={cx("block w-full cursor-zoom-in overflow-hidden rounded-image focus-visible:focus-ring", widthOf(size))}>
        <img src={url} alt={name} onError={() => setBroken(true)}
          onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} className="block h-auto w-full" />
      </button>
    </ImagePreview>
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

/** A video a reply names by its path (a device's recording): played from this Mac's own copy (`attach peek`), read once a place. */
const videos = new Map<string, Promise<{ url: string; at?: string }>>();

/**
 * A thread's video by its path, sized as its image would be, with the platform's own controls. Nothing while it's
 * read; one that can't be read or played (gone, still written) is its words, read once more when its reply ends.
 */
export function ReplyVideo({ src, alt, owner, keep }: { src: string; alt?: string; owner: string; keep: string }) {
  const key = `${owner}\n${keep}\n${src}`;
  const streaming = useContext(Streaming);
  const [video, setVideo] = useState<{ url: string; at?: string } | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    let read = videos.get(key);
    if (!read) {
      read = daemonRun(["attach", owner, "peek", pathOf(src)]).then(
        (reply) => ({ url: reply.ok ? `${urlOf(owner, reply.id)}?${++reads}` : "", at: reply.at ?? undefined }),
        () => ({ url: "" }),
      );
      videos.set(key, read);
    }
    let live = true;
    void read.then((got) => {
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
        onLoadedMetadata={(event) => setSize({ width: event.currentTarget.videoWidth, height: event.currentTarget.videoHeight })}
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
  const drawn = <img src={url} alt={alt || name} title={title} width={size.width} height={size.height} onError={() => setBroken(true)} className="block h-auto max-w-full" />;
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
