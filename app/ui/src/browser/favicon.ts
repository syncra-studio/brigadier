import { useEffect, useState } from "react";

// A tab's favicon. The page says which icon it has; the icon comes from outside the page, as in a browser
// (main's browser/guestFavicon.ts: no credentials, the guest's own session), since most sites' icons carry no CORS header
// and a page can't read them itself. It's decoded here, in the sandboxed app page, which also reads .ico: main's
// nativeImage doesn't. The app's page may show only data: images (index.html's policy), hence a small PNG.

/** What may be shown: the canvas's own output, within what a 32px icon takes. */
const fits = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 16 * 1024 && value.startsWith("data:image/png;base64,iVBORw0KGgo");

const toPng = (source: string) => new Promise<string | null>((done) => {
  const image = new Image();
  image.addEventListener("error", () => done(null));
  image.addEventListener("load", () => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 32;
      canvas.getContext("2d")?.drawImage(image, 0, 0, 32, 32);
      done(canvas.toDataURL("image/png"));
    } catch { done(null); }
  });
  image.src = source;
});

/** The document's own icon, or the site's default: what a page with no icon link still gets. */
const ICON_HREF = `document.querySelector('link[rel~="icon"]')?.href || new URL("/favicon.ico", location.href).href`;

export async function readFavicon(run: (code: string) => Promise<unknown>, fetchIcon: (href: string) => Promise<string | null>): Promise<string | null> {
  const href = await run(ICON_HREF).catch(() => null);
  if (typeof href !== "string") return null;
  const source = /^https?:/i.test(href) ? await fetchIcon(href).catch(() => null) : /^data:image\//i.test(href) ? href : null;
  if (!source) return null;
  const value = await toPng(source);
  return fits(value) ? value : null;
}

/** Icons already read for dark ink, by source. */
const inkRead = new Map<string, boolean>();

/** Dark ink on a clear ground (GitHub's mark): unseen on the app's dark ground unless it sits on a light chip. */
function darkInk(image: HTMLImageElement): boolean {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 16;
  const context = canvas.getContext("2d");
  if (!context) return false;
  context.drawImage(image, 0, 0, 16, 16);
  let data: Uint8ClampedArray;
  try { data = context.getImageData(0, 0, 16, 16).data; } catch { return false; }
  let ink = 0, clear = 0, light = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 32) clear++;
    else if (data[i + 3] > 128) {
      ink++;
      light += (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255;
    }
  }
  return ink > 0 && clear > 256 * 0.2 && light / ink < 0.35;
}

/** Whether icon `src` is dark ink on a clear ground. */
export function useDarkInk(src: string | null | undefined): boolean {
  const [dark, setDark] = useState(() => (src ? (inkRead.get(src) ?? false) : false));
  useEffect(() => {
    if (!src) return setDark(false);
    const known = inkRead.get(src);
    if (known !== undefined) return setDark(known);
    let live = true;
    const image = new Image();
    image.addEventListener("load", () => {
      const value = darkInk(image);
      inkRead.set(src, value);
      if (live) setDark(value);
    });
    image.src = src;
    return () => {
      live = false;
    };
  }, [src]);
  return dark;
}
