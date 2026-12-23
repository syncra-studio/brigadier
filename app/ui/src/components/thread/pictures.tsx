import { useContext, useLayoutEffect, useRef, useState } from "react";

import { SessionOfThread } from "../../accounts/limit";
import { daemonRun } from "../../session/composer";
import { urlOf } from "../../session/files";
import { sendMessage } from "../../session/sent";
import type { Picture } from "../../../../shared/lines";
import { IMAGE_WORDS } from "../../../../shared/words";
import { Button } from "../button";
import { cx } from "../cx";
import { ImageContextMenu, ImagePreview } from "../image-viewer";
import { revealIn, type Size, widthOf } from "./image";

const TILE = "relative aspect-square w-full overflow-hidden rounded-surface";
const LARGE = "relative aspect-square w-full max-w-100 overflow-hidden rounded-image";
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
    const measure = () => setColumns(box.clientWidth < NARROW ? 3 : 4);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return [ref, columns] as const;
}

/**
 * Every picture a turn made, in one place right above its reply: one alone large, at its own shape [D289]; several as
 * equal tiles, two rows at most, the last saying how many more. Each opens the viewer, which steps through them all;
 * its right-click has Copy, Download and Show in Finder. `retry`: a failed one can be asked for again here.
 */
export function Pictures({ pictures, retry = false }: { pictures: readonly Picture[]; retry?: boolean }) {
  const owner = useContext(SessionOfThread)?.id;
  const [ref, columns] = useColumns();
  const [size, setSize] = useState<Size | null>(null);
  const ready = pictures.filter((each) => owner && each.progress === "done" && each.attachment && each.name);
  const images = ready.map(({ name, attachment }) => ({ name: name!, url: urlOf(owner!, attachment!), reveal: () => revealIn(owner!, attachment!) }));
  const alone = pictures.length === 1;
  const room = columns * 2;
  const more = pictures.length > room ? pictures.length - room + 1 : 0;
  const drawn = pictures.slice(0, room).map((picture, at) => {
    const index = ready.indexOf(picture);
    if (index < 0) return picture.progress === "running" || picture.progress === "pending" ? <Making key={picture.id} alone={alone} /> : <Failed key={picture.id} picture={picture} alone={alone} retry={retry} />;
    const image = images[index]!;
    const rest = more > 0 && at === room - 1;
    return (
      <ImagePreview key={picture.id} {...image} gallery={{ images, index }}>
        <ImageContextMenu image={image}>
          <button
            type="button"
            aria-label={rest ? `Open ${more} more images` : `Open image: ${picture.prompt ?? image.name}`}
            className={alone ? cx(OPENS, "w-full overflow-hidden rounded-image", widthOf(size)) : cx(TILE, OPENS, rest && "group bg-fill")}
          >
            <img
              src={image.url}
              alt=""
              onLoad={alone ? (event) => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }) : undefined}
              className={cx("animate-fade-in", alone ? "block h-auto w-full" : "size-full object-cover", rest && "opacity-picker-dim")}
            />
            {rest && <span className="absolute inset-0 flex items-center justify-center text-sm font-medium text-chat-foreground">+{more} more</span>}
          </button>
        </ImageContextMenu>
      </ImagePreview>
    );
  });
  if (alone) return drawn[0];
  return (
    <div ref={ref} role="group" aria-label={`${pictures.length} pictures`} className={cx("grid w-full max-w-120 gap-2", columns === 3 ? "grid-cols-3" : "grid-cols-4")}>
      {drawn}
    </div>
  );
}
