// Draws the app icon and writes resources/icon.icns (committed). Node builtins only.
// Run it after changing the drawing: node apps/desktop/scripts/make-icon.mjs [preview.png]

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

// All coordinates are on a 1024 canvas; macOS icons keep a 100px margin around the rounded square.
const SQUARE = { half: 412, radius: 186, top: [14, 116, 170], bottom: [8, 47, 73] };
const HUB = { x: 512, y: 520, r: 92, color: [255, 255, 255] };
const NODES = [
  { x: 300, y: 330, r: 62, color: [125, 211, 252] },
  { x: 716, y: 292, r: 54, color: [167, 243, 208] },
  { x: 760, y: 610, r: 64, color: [125, 211, 252] },
  { x: 330, y: 734, r: 56, color: [253, 224, 151] },
];
const EDGES = [
  [HUB, NODES[0]],
  [HUB, NODES[1]],
  [HUB, NODES[2]],
  [HUB, NODES[3]],
  [NODES[1], NODES[2]],
];
const EDGE = { half: 11, color: [186, 230, 253], alpha: 0.75 };

/** Signed distances: negative inside the shape. */
const roundedSquare = (x, y) => {
  const qx = Math.abs(x - 512) - SQUARE.half + SQUARE.radius;
  const qy = Math.abs(y - 512) - SQUARE.half + SQUARE.radius;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - SQUARE.radius;
};
const segment = (x, y, a, b) => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - a.x - t * dx, y - a.y - t * dy) - EDGE.half;
};

function draw(size) {
  const px = 1024 / size;
  // Coverage of a shape at one pixel: a one-pixel ramp across its border.
  const cover = (d) => Math.min(1, Math.max(0, 0.5 - d / px));
  const out = Buffer.alloc(size * size * 4);
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const [x, y] = [(i + 0.5) * px, (j + 0.5) * px];
      const alpha = cover(roundedSquare(x, y));
      if (alpha === 0) continue;
      const t = Math.min(1, Math.max(0, (y - 100) / 824));
      let c = SQUARE.top.map((v, k) => v + (SQUARE.bottom[k] - v) * t);
      const paint = (color, a) => (c = c.map((v, k) => v + (color[k] - v) * a));
      const edge = Math.max(...EDGES.map(([a, b]) => cover(segment(x, y, a, b))));
      if (edge > 0) paint(EDGE.color, edge * EDGE.alpha);
      for (const n of [HUB, ...NODES]) {
        const a = cover(Math.hypot(x - n.x, y - n.y) - n.r);
        if (a > 0) paint(n.color, a);
      }
      out.set([...c.map(Math.round), Math.round(alpha * 255)], (j * size + i) * 4);
    }
  }
  return out;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const u32 = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};

function png(size) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    return Buffer.concat([u32(data.length), body, u32(crc32(body))]);
  };
  const pixels = draw(size);
  const rows = Buffer.alloc(size * (size * 4 + 1)); // each row starts with filter byte 0
  for (let j = 0; j < size; j++) pixels.copy(rows, j * (size * 4 + 1) + 1, j * size * 4, (j + 1) * size * 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.concat([u32(size), u32(size), Buffer.from([8, 6, 0, 0, 0])])),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// icns: a list of PNGs, each under the type code of its size (ic11-ic14 are the @2x variants).
const TYPES = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
const images = new Map([...new Set(Object.values(TYPES))].map((s) => [s, png(s)]));
const entries = Object.entries(TYPES).map(([type, size]) => {
  const data = images.get(size);
  return Buffer.concat([Buffer.from(type, "latin1"), u32(data.length + 8), data]);
});
const body = Buffer.concat(entries);
const file = join(dirname(fileURLToPath(import.meta.url)), "../resources/icon.icns");
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, Buffer.concat([Buffer.from("icns", "latin1"), u32(body.length + 8), body]));
if (process.argv[2]) writeFileSync(process.argv[2], images.get(512));
console.log(`wrote ${file}`);
