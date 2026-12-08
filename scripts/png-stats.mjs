// Dev helper: decode a screenshot PNG and report region statistics.
//
// Usage:
//   node scripts/png-stats.mjs shot.png [x y w h]
//
// With no region it prints whole-image stats plus a coarse 6x4 grid of mean colours.
// PNG must be 8-bit RGB/RGBA, non-interlaced (what Page.captureScreenshot emits).

import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

function decodePng(buffer) {
  if (buffer.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];

  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
      if (data[12] !== 0) throw new Error("interlaced PNG unsupported");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset += 12 + length;
  }

  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!channels) throw new Error(`unsupported colour type ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(height * stride);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;

    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? out[x - channels] : 0;
      const up = prev ? prev[x] : 0;
      const upLeft = prev && x >= channels ? prev[x - channels] : 0;
      let value = line[x];
      switch (filter) {
        case 1:
          value += left;
          break;
        case 2:
          value += up;
          break;
        case 3:
          value += (left + up) >> 1;
          break;
        case 4: {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
          break;
        }
        case 0:
          break;
        default:
          throw new Error(`bad filter ${filter} on row ${y}`);
      }
      out[x] = value & 0xff;
    }
  }

  return { width, height, channels, pixels };
}

function regionStats(image, x0, y0, w, h) {
  const { width, height, channels, pixels } = image;
  const x1 = Math.min(width, x0 + w);
  const y1 = Math.min(height, y0 + h);
  let r = 0;
  let g = 0;
  let b = 0;
  let min = 255;
  let max = 0;
  let lime = 0;
  let count = 0;

  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const i = (y * width + x) * channels;
      const pr = pixels[i];
      const pg = pixels[i + 1];
      const pb = pixels[i + 2];
      r += pr;
      g += pg;
      b += pb;
      const luma = 0.2126 * pr + 0.7152 * pg + 0.0722 * pb;
      min = Math.min(min, luma);
      max = Math.max(max, luma);
      if (pg > 190 && pr > 150 && pb < 130 && pg - pb > 60) lime += 1;
      count += 1;
    }
  }

  if (!count) return null;
  return {
    mean: [Math.round(r / count), Math.round(g / count), Math.round(b / count)],
    luma: [Math.round(min), Math.round(max)],
    accentPct: +((lime / count) * 100).toFixed(2),
    pixels: count,
  };
}

const [file, ...rest] = process.argv.slice(2);
if (!file) {
  console.error("usage: node scripts/png-stats.mjs shot.png [x y w h]");
  process.exit(2);
}

const image = decodePng(readFileSync(file));
console.log(`image ${image.width}x${image.height} ch=${image.channels}`);

if (rest.length === 4) {
  const [x, y, w, h] = rest.map(Number);
  console.log(JSON.stringify({ region: [x, y, w, h], ...regionStats(image, x, y, w, h) }, null, 2));
} else {
  const rows = 4;
  const cols = 6;
  for (let row = 0; row < rows; row += 1) {
    const cells = [];
    for (let col = 0; col < cols; col += 1) {
      const stats = regionStats(
        image,
        Math.floor((col * image.width) / cols),
        Math.floor((row * image.height) / rows),
        Math.ceil(image.width / cols),
        Math.ceil(image.height / rows),
      );
      cells.push(stats.mean.map((v) => String(v).padStart(3)).join(","));
    }
    console.log(`row ${row}: ${cells.join(" | ")}`);
  }
}
