import type { ViewerImage } from "./image-viewer";
import { showToast } from "./toast";

/** Copies an image as PNG, as the viewer's Copy; false when it couldn't, once a toast says so. */
export async function copyImage(url: string): Promise<boolean> {
  try {
    // Start the clipboard write during the user gesture; the PNG may finish later.
    const png = (async () => {
      const picture = new Image();
      picture.src = url;
      await picture.decode();
      const canvas = document.createElement("canvas");
      canvas.width = picture.naturalWidth;
      canvas.height = picture.naturalHeight;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Canvas unavailable");
      context.drawImage(picture, 0, 0);
      return await new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("PNG conversion failed"))), "image/png"));
    })();
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return true;
  } catch {
    showToast("Could not copy image", { tone: "error" });
    return false;
  }
}

/** Saves a copy of a sent image where the user picks, starting in Downloads, as the old viewer's Download. */
export async function downloadImage(image: ViewerImage): Promise<void> {
  // One drawn here (a diagram, a drawing's picture, a reply's code) is no sent file: the window's own download asks where, as Electron does by default.
  if (/^(blob|data):/.test(image.url)) return void Object.assign(document.createElement("a"), { href: image.url, download: image.name }).click();
  try {
    await window.brigadier?.saveAttachment(new URL(image.url, location.href).pathname, image.name || "image");
  } catch {
    showToast("Could not download image", { tone: "error" });
  }
}
