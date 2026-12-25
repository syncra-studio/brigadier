import { Fragment, type ReactNode, useContext, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { SessionOfThread } from "../../accounts/limit";
import { daemonRun } from "../../session/composer";
import { urlOf } from "../../session/files";
import { sendMessage } from "../../session/sent";
import type { Picture } from "../../../../shared/lines";
import type { Named } from "../../../../shared/picture-rows";
import { IMAGE_WORDS } from "../../../../shared/words";
import { Button } from "../button";
import { cx } from "../cx";
import { ImageContextMenu, ImagePreview } from "../image-viewer";
import { pictureSize } from "../../../../shared/markdown";
import { ImageWords, revealIn, sizes, useReplyPictures, widthOf } from "./image";

const TILE = "relative aspect-square w-full overflow-hidden rounded-surface";
const LARGE = "relative aspect-square w-full max-w-80 overflow-hidden rounded-image";
const OPENS = "block cursor-zoom-in focus-visible:focus-ring";
/** Narrower than this, the grid is three across. */
const NARROW = 400;

/** A picture's place while it's made: its square, breathing, so the finished one lands in it [D299]. */
const Making = ({ alone }: { alone: boolean }) => (
  <div role="img" aria-label={IMAGE_WORDS.making} className={cx(alone ? LARGE : TILE, "bg-fill")}>
    <div className="size-full image-making" />
    <span className={cx("absolute inset-0 flex items-center justify-center", alone ? "text-sm" : "text-xs")}>
      <span className="rounded-sm bg-code-card px-1"><span className="shimmer">{IMAGE_WORDS.making}</span></span>
    </span>
  </div>
);

/** One that couldn't be made, or whose file is gone; Try again asks the agent for it, but not past a usage limit. */
function Failed({ picture, alone, retry }: { picture: Picture; alone: boolean; retry: boolean }) {
  const session = useContext(SessionOfThread);
  const [asked, setAsked] = useState(false);
  const limit = picture.error === "usageLimitExceeded";
  const failed = picture.progress === "failed";
  return (
    <div className={cx(alone ? LARGE : TILE, "flex flex-col items-center justify-center gap-1.5 p-2 text-center", failed ? "bg-destructive-wash" : "bg-fill")}>
      <span role={failed ? "alert" : undefined} className={cx("text-xs", failed ? "text-destructive" : "text-muted-foreground")}>
        {!failed ? IMAGE_WORDS.missing : limit ? IMAGE_WORDS.limit : IMAGE_WORDS.failed}
      </span>
      {retry && failed && !limit && session && (
        <Button
          variant="link-blue"
          size="inline"
          disabled={asked || session.offline}
          onClick={() => {
            setAsked(true);
            void sendMessage(daemonRun, session.id, IMAGE_WORDS.again(picture.prompt));
          }}
        >
          Try again
        </Button>
      )}
    </div>
  );
}

/** Four across, three where the column is narrow. */
function useColumns() {
  const ref = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(4);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    // After layout and before paint, so a narrow one is never painted at four.
    const measure = () => flushSync(() => setColumns(box.clientWidth < NARROW ? 3 : 4));
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, columns] as const;
}

type Shown = { name: string; url: string; reveal?: () => void };

/** One picture's button: it opens the viewer at it, which steps through `images`; its right-click has Copy, Download and Show in Finder. */
const Opens = ({ image, images, label, className, children }: { image: Shown; images: readonly Shown[]; label: string; className: string; children: ReactNode }) => (
  <ImagePreview {...image} gallery={{ images: [...images], index: images.indexOf(image) }}>
    <ImageContextMenu image={image}>
      <button type="button" aria-label={label} className={cx(OPENS, className)}>
        {children}
      </button>
    </ImageContextMenu>
  </ImagePreview>
);

/** Several pictures as equal tiles, two rows at most, the last saying how many more. `pictures`: null for one that can't be drawn (yet), whose tile is `other`'s. */
function Grid({ pictures, label, other, onBroken, className }: { pictures: readonly (Shown | null)[]; label: (at: number) => string | null | undefined; other: (at: number) => ReactNode; onBroken?: (at: number) => void; className?: string }) {
  const [ref, columns] = useColumns();
  const images = pictures.filter((each) => each !== null);
  const room = columns * 2;
  const more = pictures.length > room ? pictures.length - room + 1 : 0;
  return (
    <div ref={ref} role="group" aria-label={`${pictures.length} pictures`} className={cx("grid w-full max-w-120 gap-2", columns === 3 ? "grid-cols-3" : "grid-cols-4", className)}>
      {pictures.slice(0, room).map((own, at) => {
        const rest = more > 0 && at === room - 1;
        // With its own picture missing, the next there is stands for the rest, so they still open.
        const image = own ?? (rest ? pictures.slice(at).find(Boolean) : null);
        if (!image) return <Fragment key={at}>{other(at)}</Fragment>;
        return (
          <Opens key={at} image={image} images={images} label={rest ? `Open ${more} more images` : `Open image: ${label(at) || image.name}`} className={cx(TILE, rest && "group bg-fill")}>
            <img src={image.url} alt="" onError={onBroken && (() => onBroken(pictures.indexOf(image)))} className={cx("size-full animate-fade-in object-cover", rest && "opacity-picker-dim")} />
            {rest && <span className="absolute inset-0 flex items-center justify-center text-sm font-medium text-chat-foreground">+{more} more</span>}
          </Opens>
        );
      })}
    </div>
  );
}

/**
 * Every picture a turn made, in one place right above its reply: one alone large, at its own shape [D289]; several as
 * the grid. `retry`: a failed one can be asked for again here.
 */
export function Pictures({ pictures, retry = false }: { pictures: readonly Picture[]; retry?: boolean }) {
  const owner = useContext(SessionOfThread)?.id;
  const [, setLoaded] = useState(false);
  const [broken, setBroken] = useState<string>();
  const shown = pictures.map(({ progress, attachment, name }) => (owner && progress === "done" && attachment && name ? { name, url: urlOf(owner, attachment), reveal: () => revealIn(owner, attachment) } : null));
  const alone = pictures.length === 1;
  const other = (at: number) => {
    const picture = pictures[at]!;
    return picture.progress === "running" || picture.progress === "pending" ? <Making alone={alone} /> : <Failed key={picture.id} picture={picture} alone={alone} retry={retry} />;
  };
  if (!alone) return <Grid pictures={shown} label={(at) => pictures[at]!.prompt} other={other} />;
  const image = shown[0];
  if (!image || broken === image.url) return other(0);
  // Its square, as while it was made, till its size is known.
  const size = sizes.get(image.url) ?? null;
  return (
    <Opens image={image} images={[image]} label={`Open image: ${pictures[0]!.prompt ?? image.name}`} className={cx("w-fit overflow-hidden rounded-image", widthOf(size))}>
      <img
        src={image.url}
        alt=""
        {...(size && pictureSize(size))}
        onLoad={(event) => {
          sizes.set(image.url, { width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight });
          setLoaded(true);
        }}
        onError={() => setBroken(image.url)}
        className={cx("block max-w-full animate-fade-in", size ? "h-auto" : "aspect-square w-80")}
      />
    </Opens>
  );
}

/** Pictures that follow each other in a reply, by their paths, as the same grid: each its square from the start, one that can't be drawn its words in it. */
export function ReplyPictures({ pictures, owner, keep }: { pictures: readonly Named[]; owner: string; keep: string }) {
  const read = useReplyPictures(owner, keep, pictures.map(({ src }) => src));
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set());
  const revealOf = (at: string | undefined) => (at ? () => revealIn(owner, at) : undefined);
  const shown = read.map((each) => (each?.size && !broken.has(each.url) ? { name: each.name, url: each.url, reveal: revealOf(each.at) } : null));
  return (
    <div data-slot="reply-image" className="my-3 first:mt-0 last:mb-0">
      <Grid
        pictures={shown}
        label={(at) => pictures[at]!.alt}
        onBroken={(at) => setBroken((was) => new Set(was).add(shown[at]!.url))}
        other={(at) => (
          <div className={cx(TILE, "flex items-center justify-center bg-fill p-2 text-center text-xs wrap-anywhere")}>
            {read[at] && <ImageWords {...pictures[at]!} onOpen={revealOf(read[at]!.at)} />}
          </div>
        )}
      />
    </div>
  );
}
