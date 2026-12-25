// A picture as PNG, packed off the main thread: every key the user types passes through it, and `toPNG` holds it for over
// a second on a long page.
import path from "node:path";
import { Worker } from "node:worker_threads";

import type { NativeImage } from "electron";

export async function pngOf(image: NativeImage): Promise<Buffer> {
  const scaleFactor = image.getScaleFactors()[0] ?? 1;
  const { width, height } = image.getSize(scaleFactor);
  const bitmap = image.toBitmap({ scaleFactor });
  const packed = bitmap.length !== width * height * 4 ? null : await new Promise<Uint8Array | null>((resolve) => {
    const worker = new Worker(path.join(__dirname, "pngWorker.js"), { workerData: { bitmap, width, height } });
    worker.once("message", resolve);
    worker.once("error", () => resolve(null));
    worker.once("exit", () => resolve(null));
  });
  // One with see-through parts, or that couldn't be packed there, goes the slow way.
  return packed ? Buffer.from(packed.buffer, packed.byteOffset, packed.byteLength) : image.toPNG();
}
