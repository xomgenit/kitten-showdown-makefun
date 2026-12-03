// Cutest Kitten Picture Showdown — one deterministic kitten picture.
// Pure Node built-ins only: a small PNG writer over zlib plus a raster
// canvas drawn at double size and box-downsampled, so edges stay smooth
// and every run produces exactly the same bytes. No network, no clock,
// no unseeded randomness: fur strokes come from a fixed-seed generator.

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// ------------------------------------------------------------ PNG writer

const CRC_POLY = 0xedb88320;
const crcTable: number[] = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? CRC_POLY ^ (c >>> 1) : c >>> 1;
  crcTable.push(c >>> 0);
}

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(kind: string, payload: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(payload.length, 0);
  const tagged = Buffer.concat([Buffer.from(kind, "ascii"), payload]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(crc32(tagged), 0);
  return Buffer.concat([size, tagged, sum]);
}

function writePng(width: number, height: number, rgba: Uint8Array): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const stride = width * 4 + 1;
  const scan = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    scan[y * stride] = 0;
    scan.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * stride + 1);
  }
  const compressed = deflateSync(scan, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------- utilities

type Colour = [number, number, number];

function mix(a: Colour, b: Colour, t: number): Colour {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

// Fixed-seed generator (mulberry32) so fur detail is identical each run.
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- canvas

class Raster {
  readonly w: number;
  readonly h: number;
  readonly data: Uint8Array;

  constructor(w: number, h: number, fill: Colour) {
    this.w = w;
    this.h = h;
    this.data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      this.data[i * 4] = fill[0];
      this.data[i * 4 + 1] = fill[1];
      this.data[i * 4 + 2] = fill[2];
      this.data[i * 4 + 3] = 255;
    }
  }

  paint(x: number, y: number, c: Colour, alpha = 1): void {
    const xi = Math.round(x);
    const yi = Math.round(y);
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h) return;
    const at = (yi * this.w + xi) * 4;
    if (alpha >= 1) {
      this.data[at] = c[0];
      this.data[at + 1] = c[1];
      this.data[at + 2] = c[2];
    } else if (alpha > 0) {
      this.data[at] = Math.round(this.data[at] * (1 - alpha) + c[0] * alpha);
      this.data[at + 1] = Math.round(this.data[at + 1] * (1 - alpha) + c[1] * alpha);
      this.data[at + 2] = Math.round(this.data[at + 2] * (1 - alpha) + c[2] * alpha);
    }
    this.data[at + 3] = 255;
  }

  verticalWash(top: Colour, bottom: Colour): void {
    for (let y = 0; y < this.h; y++) {
      const c = mix(top, bottom, y / Math.max(1, this.h - 1));
      for (let x = 0; x < this.w; x++) this.paint(x, y, c);
    }
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, c: Colour, alpha = 1): void {
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        if (dx * dx + dy * dy <= 1) this.paint(x, y, c, alpha);
      }
    }
  }

  disc(cx: number, cy: number, r: number, c: Colour, alpha = 1): void {
    this.ellipse(cx, cy, r, r, c, alpha);
  }

  roundedBox(x0: number, y0: number, x1: number, y1: number, r: number, c: Colour, alpha = 1): void {
    for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) {
      for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
        const qx = Math.max(x0 + r, Math.min(x, x1 - r));
        const qy = Math.max(y0 + r, Math.min(y, y1 - r));
        const dx = x - qx;
        const dy = y - qy;
        if (dx * dx + dy * dy <= r * r) this.paint(x, y, c, alpha);
      }
    }
  }

  polygon(points: Array<[number, number]>, c: Colour, alpha = 1): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(this.h - 1, Math.ceil(maxY));
    for (let y = yStart; y <= yEnd; y++) {
      const crossings: number[] = [];
      for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        if ((a[1] <= y && b[1] > y) || (b[1] <= y && a[1] > y)) {
          crossings.push(a[0] + ((y - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
        }
      }
      crossings.sort((p, q) => p - q);
      for (let i = 0; i + 1 < crossings.length; i += 2) {
        const from = Math.max(0, Math.round(crossings[i]));
        const to = Math.min(this.w - 1, Math.round(crossings[i + 1]));
        for (let x = from; x <= to; x++) this.paint(x, y, c, alpha);
      }
    }
  }

  stroke(x0: number, y0: number, x1: number, y1: number, width: number, c: Colour, alpha = 1): void {
    const steps = Math.max(2, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
    const r = Math.max(0.6, width / 2);
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.disc(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, r, c, alpha);
    }
  }

  curve(points: Array<[number, number]>, width: number, c: Colour, alpha = 1): void {
    for (let i = 0; i + 1 < points.length; i++) {
      this.stroke(points[i][0], points[i][1], points[i + 1][0], points[i + 1][1], width, c, alpha);
    }
  }

  downsample(factor: number): Raster {
    const ow = Math.floor(this.w / factor);
    const oh = Math.floor(this.h / factor);
    const out = new Raster(ow, oh, [0, 0, 0]);
    const area = factor * factor;
    for (let y = 0; y < oh; y++) {
      for (let x = 0; x < ow; x++) {
        let r = 0;
        let g = 0;
        let b = 0;
        for (let dy = 0; dy < factor; dy++) {
          for (let dx = 0; dx < factor; dx++) {
            const at = ((y * factor + dy) * this.w + (x * factor + dx)) * 4;
            r += this.data[at];
            g += this.data[at + 1];
            b += this.data[at + 2];
          }
        }
        const at = (y * ow + x) * 4;
        out.data[at] = Math.round(r / area);
        out.data[at + 1] = Math.round(g / area);
        out.data[at + 2] = Math.round(b / area);
        out.data[at + 3] = 255;
      }
    }
    return out;
  }
}

// ------------------------------------------------------------ kitten art

const SS = 2;
const SIZE = 1024;
const S = (v: number): number => v * SS;

const CREAM_BG_TOP: Colour = [255, 243, 224];
const CREAM_BG_BOT: Colour = [255, 214, 176];
const FUR: Colour = [242, 166, 90];
const FUR_LIGHT: Colour = [250, 205, 150];
const FUR_CREAM: Colour = [255, 246, 232];
const FUR_STRIPE: Colour = [217, 126, 54];
const FUR_SHADE: Colour = [201, 111, 46];
const PINK_EAR: Colour = [247, 168, 184];
const PINK_NOSE: Colour = [232, 106, 122];
const PINK_PAD: Colour = [242, 140, 160];
const INK: Colour = [43, 32, 28];
const IRIS_DARK: Colour = [24, 74, 102];
const IRIS_MID: Colour = [46, 130, 166];
const IRIS_LIGHT: Colour = [140, 205, 235];
const BLANKET: Colour = [95, 168, 160];
const BLANKET_DARK: Colour = [74, 140, 134];
const BLANKET_CREAM: Colour = [255, 240, 214];
const WHITE: Colour = [255, 255, 255];

function softShadow(cv: Raster, cx: number, cy: number, rx: number, ry: number, alpha: number): void {
  cv.ellipse(S(cx), S(cy), S(rx), S(ry), [120, 70, 40], alpha);
}

function furStrokes(cv: Raster, cx: number, cy: number, rx: number, ry: number, count: number, seed: number, base: Colour): void {
  const rnd = seeded(seed);
  for (let i = 0; i < count; i++) {
    const ang = rnd() * Math.PI * 2;
    const rad = Math.sqrt(rnd());
    const x = cx + Math.cos(ang) * rx * rad;
    const y = cy + Math.sin(ang) * ry * rad;
    const len = 8 + rnd() * 13;
    const tilt = (rnd() - 0.5) * 0.9 + Math.PI / 2;
    const shade = rnd() > 0.5 ? mix(base, WHITE, 0.3) : mix(base, FUR_SHADE, 0.3);
    cv.stroke(S(x), S(y), S(x + Math.cos(tilt) * len), S(y + Math.sin(tilt) * len), S(2), shade, 0.16);
  }
}

function drawEar(cv: Raster, tipX: number, tipY: number, baseLeft: number, baseRight: number, baseY: number, flip: boolean): void {
  const outer: Array<[number, number]> = [
    [S(baseLeft), S(baseY)],
    [S(tipX), S(tipY)],
    [S(baseRight), S(baseY)],
  ];
  cv.polygon(outer, FUR);
  cv.ellipse(S((baseLeft + baseRight) / 2), S(baseY - 6), S(Math.abs(baseRight - baseLeft) / 2), S(26), FUR);
  const midX = (baseLeft + baseRight) / 2;
  // Inner ear sits high, in the part of the ear that clears the head.
  const inner: Array<[number, number]> = [
    [S(midX - 38), S(tipY + 96)],
    [S(tipX + (flip ? -6 : 6)), S(tipY + 34)],
    [S(midX + 38), S(tipY + 96)],
  ];
  cv.polygon(inner, PINK_EAR);
  cv.ellipse(S(midX), S(tipY + 94), S(38), S(14), PINK_EAR);
  // Soft inner-ear shade so the pink reads as depth, not a flat sticker.
  cv.ellipse(S(midX), S(tipY + 72), S(22), S(24), [240, 140, 160], 0.55);
}

function drawEye(cv: Raster, cx: number, cy: number): void {
  // Sclera rim, then layered iris so the eye reads deep, not flat.
  cv.ellipse(S(cx), S(cy), S(66), S(76), WHITE);
  cv.ellipse(S(cx), S(cy), S(60), S(70), IRIS_DARK);
  cv.ellipse(S(cx), S(cy + 4), S(52), S(62), IRIS_MID);
  cv.ellipse(S(cx), S(cy + 10), S(40), S(50), IRIS_LIGHT, 0.55);
  cv.ellipse(S(cx), S(cy + 2), S(30), S(44), INK);
  // Catchlights: one large, one small — the melt factor.
  cv.disc(S(cx - 16), S(cy - 20), S(15), WHITE);
  cv.disc(S(cx + 14), S(cy + 16), S(7), WHITE, 0.95);
  // Upper lid line.
  const lid: Array<[number, number]> = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12;
    const ang = Math.PI * (0.08 + 0.84 * t);
    lid.push([S(cx - Math.cos(ang) * 64), S(cy - Math.sin(ang) * 74)]);
  }
  cv.curve(lid, S(6), FUR_SHADE, 0.85);
}

function drawHead(cv: Raster, cx: number, cy: number): void {
  // Ears behind the head, tips clear of the head ellipse so the pink shows.
  drawEar(cv, cx - 238, cy - 262, cx - 285, cx - 110, cy - 110, false);
  drawEar(cv, cx + 248, cy - 252, cx + 120, cx + 295, cy - 105, true);
  // Head with a gentle light falloff: base, then one faint wide highlight.
  cv.ellipse(S(cx), S(cy), S(300), S(262), FUR);
  cv.ellipse(S(cx - 40), S(cy - 60), S(255), S(205), FUR_LIGHT, 0.2);
  cv.ellipse(S(cx - 185), S(cy + 95), S(125), S(98), FUR_LIGHT, 0.18);
  cv.ellipse(S(cx + 185), S(cy + 95), S(125), S(98), FUR_LIGHT, 0.18);
  // Cream muzzle and chin.
  cv.ellipse(S(cx), S(cy + 118), S(165), S(105), FUR_CREAM);
  cv.ellipse(S(cx), S(cy + 165), S(105), S(62), FUR_CREAM);
  // Forehead tabby stripes.
  const stripeXs = [-95, -48, 0, 48, 95];
  stripeXs.forEach((dx, i) => {
    const topY = cy - 215 + Math.abs(dx) * 0.28;
    const len = i === 2 ? 78 : 62;
    cv.stroke(S(cx + dx), S(topY), S(cx + dx * 0.92), S(topY + len), S(11), FUR_STRIPE, 0.75);
  });
  // Cheek stripes.
  cv.stroke(S(cx - 270), S(cy + 30), S(cx - 205), S(cy + 42), S(9), FUR_STRIPE, 0.6);
  cv.stroke(S(cx - 262), S(cy + 68), S(cx - 200), S(cy + 74), S(9), FUR_STRIPE, 0.6);
  cv.stroke(S(cx + 270), S(cy + 30), S(cx + 205), S(cy + 42), S(9), FUR_STRIPE, 0.6);
  cv.stroke(S(cx + 262), S(cy + 68), S(cx + 200), S(cy + 74), S(9), FUR_STRIPE, 0.6);
  // Fur detail on forehead and cheeks only — the cream muzzle stays clean.
  furStrokes(cv, cx, cy - 120, 230, 105, 80, 7101, FUR);
  furStrokes(cv, cx - 200, cy + 40, 85, 95, 36, 7102, FUR);
  furStrokes(cv, cx + 200, cy + 40, 85, 95, 36, 7103, FUR);
  // Soft blush.
  cv.ellipse(S(cx - 185), S(cy + 108), S(52), S(30), [250, 160, 150], 0.35);
  cv.ellipse(S(cx + 185), S(cy + 108), S(52), S(30), [250, 160, 150], 0.35);
  // Eyes, nose, mouth.
  drawEye(cv, cx - 118, cy - 5);
  drawEye(cv, cx + 118, cy - 5);
  cv.polygon(
    [
      [S(cx - 26), S(cy + 92)],
      [S(cx + 26), S(cy + 92)],
      [S(cx), S(cy + 118)],
    ],
    PINK_NOSE,
  );
  cv.ellipse(S(cx), S(cy + 94), S(26), S(10), PINK_NOSE);
  cv.stroke(S(cx), S(cy + 118), S(cx), S(cy + 130), S(5), [150, 90, 80], 0.9);
  const mouthL: Array<[number, number]> = [
    [S(cx), S(cy + 130)],
    [S(cx - 18), S(cy + 142)],
    [S(cx - 38), S(cy + 140)],
    [S(cx - 50), S(cy + 130)],
  ];
  const mouthR: Array<[number, number]> = [
    [S(cx), S(cy + 130)],
    [S(cx + 18), S(cy + 142)],
    [S(cx + 38), S(cy + 140)],
    [S(cx + 50), S(cy + 130)],
  ];
  cv.curve(mouthL, S(5), [150, 90, 80], 0.9);
  cv.curve(mouthR, S(5), [150, 90, 80], 0.9);
  // Whiskers: three a side, slight droop, white over a faint shadow pass.
  const whiskerSets: Array<[number, number, number, number]> = [
    [-120, 105, -300, 88],
    [-122, 122, -305, 122],
    [-118, 138, -295, 158],
    [120, 105, 300, 88],
    [122, 122, 305, 122],
    [118, 138, 295, 158],
  ];
  for (const w of whiskerSets) {
    cv.stroke(S(cx + w[0]), S(cy + w[1] + 2), S(cx + w[2]), S(cy + w[3] + 2), S(4), [160, 110, 80], 0.35);
    cv.stroke(S(cx + w[0]), S(cy + w[1]), S(cx + w[2]), S(cy + w[3]), S(3.4), WHITE, 0.95);
  }
}

function drawButterfly(cv: Raster, cx: number, cy: number): void {
  const wingA: Colour = [255, 150, 90];
  const wingB: Colour = [120, 170, 235];
  cv.ellipse(S(cx - 27), S(cy - 13), S(29), S(18), wingA);
  cv.ellipse(S(cx + 27), S(cy - 13), S(29), S(18), wingB);
  cv.ellipse(S(cx - 21), S(cy + 13), S(21), S(14), wingB);
  cv.ellipse(S(cx + 21), S(cy + 13), S(21), S(14), wingA);
  cv.ellipse(S(cx), S(cy), S(7), S(23), INK);
  cv.disc(S(cx), S(cy - 23), S(7), INK);
  cv.stroke(S(cx - 3), S(cy - 28), S(cx - 18), S(cy - 44), S(3), INK);
  cv.stroke(S(cx + 3), S(cy - 28), S(cx + 18), S(cy - 44), S(3), INK);
  cv.disc(S(cx - 27), S(cy - 15), S(5), WHITE, 0.8);
  cv.disc(S(cx + 27), S(cy - 15), S(5), WHITE, 0.8);
}

function drawBlanketScene(): Raster {
  const cv = new Raster(S(SIZE), S(SIZE), CREAM_BG_TOP);
  cv.verticalWash(CREAM_BG_TOP, CREAM_BG_BOT);
  // Warm window glow, top left, feathered in rings so no edge shows.
  cv.ellipse(S(240), S(180), S(380), S(275), [255, 230, 190], 0.16);
  cv.ellipse(S(240), S(180), S(320), S(230), [255, 230, 190], 0.16);
  cv.ellipse(S(240), S(180), S(255), S(185), [255, 235, 200], 0.18);
  cv.ellipse(S(240), S(180), S(185), S(135), [255, 242, 215], 0.2);
  cv.ellipse(S(240), S(180), S(115), S(85), [255, 246, 225], 0.2);
  // Narrow chest fluff tucked under the chin, hidden by the blanket below.
  cv.ellipse(S(512), S(695), S(150), S(105), FUR_CREAM);
  cv.ellipse(S(512), S(680), S(120), S(82), FUR_LIGHT, 0.5);
  drawHead(cv, 512, 462);
  drawButterfly(cv, 758, 188);
  // Blanket across the lower third with knit bands.
  cv.roundedBox(S(-20), S(724), S(1044), S(1044), S(28), BLANKET);
  cv.roundedBox(S(-20), S(724), S(1044), S(770), S(20), BLANKET_CREAM);
  cv.roundedBox(S(-20), S(812), S(1044), S(838), S(12), BLANKET_CREAM, 0.85);
  cv.roundedBox(S(-20), S(918), S(1044), S(944), S(12), BLANKET_CREAM, 0.85);
  // Knit stitch dots, fixed grid.
  for (let row = 0; row < 5; row++) {
    for (let col = 0; col < 16; col++) {
      const x = 40 + col * 62 + (row % 2) * 30;
      const y = 790 + row * 52;
      cv.disc(S(x), S(y), S(5), BLANKET_DARK, 0.45);
    }
  }
  softShadow(cv, 512, 748, 310, 24, 0.12);
  // Left paw resting flat over the edge, plain with a soft top light.
  cv.ellipse(S(352), S(746), S(92), S(52), FUR);
  cv.ellipse(S(352), S(734), S(74), S(36), FUR_LIGHT, 0.65);
  // Right paw lifted toward the viewer, pads showing.
  cv.ellipse(S(688), S(762), S(98), S(88), FUR);
  cv.ellipse(S(688), S(752), S(84), S(74), FUR_LIGHT, 0.65);
  cv.ellipse(S(688), S(786), S(34), S(26), PINK_PAD);
  cv.disc(S(646), S(736), S(14), PINK_PAD);
  cv.disc(S(676), S(724), S(15), PINK_PAD);
  cv.disc(S(706), S(724), S(15), PINK_PAD);
  cv.disc(S(734), S(738), S(14), PINK_PAD);
  furStrokes(cv, 688, 760, 80, 70, 36, 3307, FUR);
  return cv.downsample(SS);
}

function drawYarnScene(): Raster {
  const cv = new Raster(S(SIZE), S(SIZE), CREAM_BG_TOP);
  cv.verticalWash([232, 246, 240], [198, 228, 214]);
  cv.ellipse(S(512), S(880), S(430), S(110), [170, 205, 188], 0.6);
  // Sitting body, tail curl, then the shared head a little higher.
  cv.ellipse(S(512), S(760), S(250), S(180), FUR);
  cv.ellipse(S(512), S(790), S(170), S(130), FUR_CREAM);
  cv.curve(
    [
      [S(730), S(850)],
      [S(820), S(830)],
      [S(860), S(770)],
      [S(835), S(710)],
    ],
    S(34),
    FUR,
  );
  cv.stroke(S(838), S(745), S(852), S(715), S(12), FUR_STRIPE, 0.8);
  drawHead(cv, 512, 420);
  // Front paws and a yarn ball with a loose strand.
  cv.ellipse(S(400), S(905), S(80), S(42), FUR);
  cv.ellipse(S(624), S(905), S(80), S(42), FUR);
  const yarn: Colour = [232, 106, 122];
  cv.disc(S(512), S(905), S(72), yarn);
  cv.curve(
    [
      [S(455), S(875)],
      [S(512), S(860)],
      [S(570), S(878)],
    ],
    S(7),
    [200, 80, 100],
    0.8,
  );
  cv.curve(
    [
      [S(450), S(905)],
      [S(512), S(895)],
      [S(575), S(908)],
    ],
    S(7),
    [200, 80, 100],
    0.8,
  );
  cv.curve(
    [
      [S(570), S(930)],
      [S(660), S(950)],
      [S(760), S(930)],
      [S(830), S(950)],
    ],
    S(6),
    yarn,
  );
  furStrokes(cv, 512, 760, 220, 150, 90, 5511, FUR);
  return cv.downsample(SS);
}

// ------------------------------------------------------------------- main

const outDir = process.env.MAKEFUN_OUTPUT_DIR || "out";
mkdirSync(outDir, { recursive: true });

const variant = process.env.KITTEN_VARIANT || "blanket";
const picture = variant === "yarn" ? drawYarnScene() : drawBlanketScene();

writeFileSync(join(outDir, "entry.png"), writePng(picture.w, picture.h, picture.data));
