import DOMPurify from "dompurify";
import { useEffect, useRef, useState } from "react";

import { COPY_PICTURE, copyWords, DOWNLOAD, DRAWING_DIAGRAM, languageName, sourceWords, undrawnWords } from "../../../shared/code";
import { DRAW_WORDS as D } from "../../../shared/draw";
import { fixedColors } from "../../../shared/markdown";
import { CopyButton } from "../components/copy-button";
import { cx } from "../components/cx";
import { ErrorLine } from "../components/error-line";
import { TooltipIconButton } from "../components/icon-button";
import { copyImage, downloadImage } from "../components/image-save";
import { viewImage } from "../components/image-viewer";
import { Code, DownloadSimple, Expand, ImageSquare, Nodes } from "../icons";
import { LOOKS, PRESSED } from "./code";
import { QUIET } from "./code-tools";
import { useKept } from "./kept";

type Drawn = { svg: string } | { error: string };
// Drawn once per block and source: a row scrolled back into view, or a thread opened again, shows its diagram at once.
// shortcut: never cleared, as kept.ts; bound it if threads ever hold thousands of diagrams.
const drawn = new Map<string, Drawn>();
// Each block's own SVG ids, so one diagram's accTitle never labels another's.
const idOf = (keep: string) => `pele-${keep.replace(/[^\w-]/g, "-")}`;
// The one enlarged diagram's image: freed when another is enlarged, as the viewer shows one at a time.
let enlarged: string | undefined;

// The SVG pele writes, with no links, images, foreign HTML or style sheets, as a diagram is the model's text [D53].
const clean = (svg: string) =>
  DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["a", "image", "foreignObject", "style"],
    FORBID_ATTR: ["href", "xlink:href", "src"],
  });

async function draw(code: string, keep: string, font: string): Promise<Drawn> {
  try {
    const { renderAsync } = await import("pele/lazy");
    return { svg: clean((await renderAsync(code, { links: false, images: false, fontFamily: font, idPrefix: idOf(keep) })).svg) };
  } catch (error) {
    return { error: undrawnWords(error instanceof Error ? error.message : String(error)) };
  }
}

/**
 * A Mermaid fence drawn small as its diagram, on the code card, a click on it opening the full view, with its code, copy
 * and a picture; one that can't be drawn says why over its code [D53]. Still being written (`live`), quiet words hold a
 * short one's room.
 */
export function Diagram({ code, keep, live: writing }: { code: string; keep: string; live: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useKept(`${keep}:source`);
  const at = `${keep}\n${code}`;
  const [done, setDone] = useState(() => drawn.get(at));
  useEffect(() => {
    if (writing) return;
    if (drawn.has(at)) return setDone(drawn.get(at));
    let live = true;
    void draw(code, keep, getComputedStyle(box.current!).getPropertyValue("--pele-font")).then((result) => {
      drawn.set(at, result);
      if (live) setDone(result);
    });
    return () => void (live = false);
  }, [at, writing]);
  const svg = !writing && done && "svg" in done ? done.svg : null;
  const error = !writing && done && "error" in done ? done.error : null;
  const source = !writing && (shown || !!error);
  // Outside the page its colours go in fixed, and it stands on the card's own ground; `scale`: sharp as a bitmap.
  const picture = (scale = 1) => {
    const root = box.current!.querySelector(".pele")!;
    const drawing = getComputedStyle(root);
    const own = root.cloneNode(true) as Element;
    for (const side of ["width", "height"]) own.setAttribute(side, String(Number(root.getAttribute(side)) * scale));
    own.setAttribute("style", `${root.getAttribute("style") ?? ""};background:var(--pele-bg)`);
    // As XML, with its namespace, which an image needs and the sanitizer's HTML drops.
    return fixedColors(new XMLSerializer().serializeToString(own), (name) => drawing.getPropertyValue(name).trim() || undefined);
  };
  const url = (scale?: number) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(picture(scale))}`;
  const enlarge = () => {
    if (!svg) return;
    if (enlarged) URL.revokeObjectURL(enlarged);
    enlarged = URL.createObjectURL(new Blob([picture()], { type: "image/svg+xml" }));
    viewImage([{ name: `${languageName("mermaid")}.svg`, url: enlarged }], 0);
  };
  const frame = LOOKS.code;
  return (
    <div ref={box} data-look="code" className={cx("diagram group/code relative overflow-clip", frame.border, frame.card)}>
      <div className={cx("flex items-center", frame.head)}>
        <Nodes className="size-icon-sm" />
        <span className="font-medium">{languageName("mermaid")}</span>
        {!writing && (
          <div className="ms-auto flex shrink-0 items-center">
            {svg && !shown && (
              <>
                <CopyButton text={code} write={() => copyImage(url(2))} icon={<ImageSquare />} tooltip={COPY_PICTURE} copiedTooltip={copyWords(true)} size={frame.button} className={QUIET} />
                <TooltipIconButton tooltip={DOWNLOAD} size={frame.button} className={QUIET} onClick={() => void downloadImage({ name: "diagram.svg", url: url() })}>
                  <DownloadSimple />
                </TooltipIconButton>
              </>
            )}
            {!error && (
              <TooltipIconButton tooltip={sourceWords(shown)} pressed={shown} size={frame.button} className={shown ? PRESSED : QUIET} onClick={() => setShown(!shown)}>
                <Code />
              </TooltipIconButton>
            )}
            <CopyButton text={code} tooltip={copyWords(false)} copiedTooltip={copyWords(true)} size={frame.button} className={cx(!source && QUIET)} />
            {svg && !shown && (
              <TooltipIconButton tooltip={D.large} size={frame.button} onClick={enlarge}>
                <Expand />
              </TooltipIconButton>
            )}
          </div>
        )}
      </div>
      <ErrorLine error={error} className="px-5 pb-2" />
      {source ? (
        <pre className={cx("overflow-x-auto font-mono", frame.pre)}>
          <code>{code}</code>
        </pre>
      ) : svg ? (
        <div className="diagram-room cursor-zoom-in" onClick={enlarge} dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="diagram-room">
          <span className="shimmer text-sm">{DRAWING_DIAGRAM}</span>
        </div>
      )}
    </div>
  );
}
