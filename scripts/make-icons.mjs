// Draws the app icon (three ascending bars on ink violet, the last in saffron) as PNGs, with no
// image libraries: raw RGBA pixels -> zlib -> PNG chunks.
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const BG = [0x4a, 0x2f, 0xbd];
const FG = [0xff, 0xff, 0xff];
const SAFFRON = [0xf0, 0xb4, 0x3c];

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function icon(size) {
  const px = Buffer.alloc(size * size * 4);
  // Bars sit inside the central 60% so the maskable safe zone keeps them.
  const bars = [
    { x: 0.27, h: 0.22 },
    { x: 0.44, h: 0.36 },
    { x: 0.61, h: 0.5, c: SAFFRON },
  ];
  const w = 0.12, base = 0.74, r = 0.03;
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size, v = (y + 0.5) / size;
      let on = false;
      let fg = FG;
      for (const b of bars) {
        const top = base - b.h;
        if (u >= b.x && u <= b.x + w && v <= base && v >= top) {
          // round the top corners
          const cx = u < b.x + r ? b.x + r : u > b.x + w - r ? b.x + w - r : u;
          const cy = v < top + r ? top + r : v;
          on = (u - cx) ** 2 + (v - cy) ** 2 <= r * r || (cx === u || cy === v);
          if (on) fg = b.c ?? FG;
        }
      }
      const c = on ? fg : BG;
      const i = (y * size + x) * 4;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

for (const s of [192, 512]) writeFileSync(new URL(`../public/icon-${s}.png`, import.meta.url), icon(s));
console.log("icons written");
