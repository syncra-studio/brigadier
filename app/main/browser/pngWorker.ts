// Packs one opaque BGRA bitmap as an RGB PNG for png.ts, and answers null for one with see-through parts.
import { parentPort, workerData } from "node:worker_threads";
import { crc32, deflateSync } from "node:zlib";

const { bitmap, width, height } = workerData as { bitmap: Uint8Array; width: number; height: number };

function chunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length);
  out.write(type, 4, "latin1");
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

function pack(): Buffer | null {
  const stride = width * 3;
  const rows = Buffer.alloc((stride + 1) * height);
  let line = new Uint8Array(stride);
  let above = new Uint8Array(stride);
  for (let y = 0, from = 0, to = 0; y < height; y++) {
    for (let x = 0; x < stride; x += 3, from += 4) {
      if (bitmap[from + 3] !== 255) return null;
      line[x] = bitmap[from + 2]!;
      line[x + 1] = bitmap[from + 1]!;
      line[x + 2] = bitmap[from]!;
    }
    // Each row is kept as its difference from the one above or from the pixel before, whichever is smaller.
    let up = 0;
    let left = 0;
    for (let x = 0; x < stride; x++) {
      up += Math.abs(((line[x]! - above[x]!) << 24) >> 24);
      left += Math.abs(((line[x]! - (x > 2 ? line[x - 3]! : 0)) << 24) >> 24);
    }
    rows[to++] = up <= left ? 2 : 1;
    for (let x = 0; x < stride; x++) rows[to++] = line[x]! - (up <= left ? above[x]! : x > 2 ? line[x - 3]! : 0);
    [line, above] = [above, line];
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width);
  head.writeUInt32BE(height, 4);
  // 8 bits a channel, RGB.
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}

parentPort!.postMessage(pack());
