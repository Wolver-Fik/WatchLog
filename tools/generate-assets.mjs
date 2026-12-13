#!/usr/bin/env node
/**
 * WatchLog asset generator — pure Node, no external dependencies.
 * Generates the PWA PNG icons, favicon, cinematic demo posters and SVG badges.
 */
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(ROOT, "icons"), { recursive: true });
mkdirSync(join(ROOT, "assets", "posters"), { recursive: true });
mkdirSync(join(ROOT, "assets"), { recursive: true });

/* ------------------------------------------------------------------ */
/* PNG encoder                                                         */
/* ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, crc]);
}

function encodePNG(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ */
/* Tiny software rasterizer with 4x supersampling                      */
/* ------------------------------------------------------------------ */
function hexToRgb(hex) {
  const value = hex.replace("#", "");
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

function makeCanvas(size, scale = 4) {
  const w = size * scale;
  const h = size * scale;
  const pixels = new Uint8ClampedArray(w * h * 4);
  const set = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return;
    const i = (y * w + x) * 4;
    if (a >= 255) {
      pixels[i] = r;
      pixels[i + 1] = g;
      pixels[i + 2] = b;
      pixels[i + 3] = 255;
      return;
    }
    const srcA = a / 255;
    const dstA = pixels[i + 3] / 255;
    const outA = srcA + dstA * (1 - srcA);
    if (outA === 0) return;
    pixels[i] = (r * srcA + pixels[i] * dstA * (1 - srcA)) / outA;
    pixels[i + 1] = (g * srcA + pixels[i + 1] * dstA * (1 - srcA)) / outA;
    pixels[i + 2] = (b * srcA + pixels[i + 2] * dstA * (1 - srcA)) / outA;
    pixels[i + 3] = outA * 255;
  };
  return { w, h, pixels, set, scale };
}

function paintBackground(canvas, size) {
  const { w, h, set } = canvas;
  const center = size / 2;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = (x / canvas.scale - center) / center;
      const dy = (y / canvas.scale - center) / center;
      const d = Math.min(1, Math.sqrt(dx * dx + dy * dy));
      const r = Math.round(21 - d * 14);
      const g = Math.round(27 - d * 18);
      const b = Math.round(41 - d * 27);
      set(x, y, r, g, b, 255);
    }
  }
}

function roundedRect(canvas, x, y, w, h, radius, color, alpha = 255) {
  const s = canvas.scale;
  const [r, g, b] = hexToRgb(color);
  const x0 = Math.floor(x * s);
  const y0 = Math.floor(y * s);
  const x1 = Math.ceil((x + w) * s);
  const y1 = Math.ceil((y + h) * s);
  const rad = radius * s;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const cx = Math.max(x0 + rad, Math.min(px, x1 - rad));
      const cy = Math.max(y0 + rad, Math.min(py, y1 - rad));
      const dx = px - cx;
      const dy = py - cy;
      if (dx * dx + dy * dy <= rad * rad) canvas.set(px, py, r, g, b, alpha);
    }
  }
}

function roundedRectGradient(canvas, x, y, w, h, radius, from, to, alpha = 255) {
  const s = canvas.scale;
  const [r1, g1, b1] = hexToRgb(from);
  const [r2, g2, b2] = hexToRgb(to);
  const x0 = Math.floor(x * s);
  const y0 = Math.floor(y * s);
  const x1 = Math.ceil((x + w) * s);
  const y1 = Math.ceil((y + h) * s);
  const rad = radius * s;
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const cx = Math.max(x0 + rad, Math.min(px, x1 - rad));
      const cy = Math.max(y0 + rad, Math.min(py, y1 - rad));
      const dx = px - cx;
      const dy = py - cy;
      if (dx * dx + dy * dy > rad * rad) continue;
      const t = Math.min(1, Math.max(0, ((px - x0) / (x1 - x0)) * 0.35 + ((py - y0) / (y1 - y0)) * 0.65));
      canvas.set(px, py, Math.round(r1 + (r2 - r1) * t), Math.round(g1 + (g2 - g1) * t), Math.round(b1 + (b2 - b1) * t), alpha);
    }
  }
}

function solidBackground(canvas, size, color) {
  const [r, g, b] = hexToRgb(color);
  const { w, h, set } = canvas;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) set(x, y, r, g, b, 255);
  }
}

function polygon(canvas, points, color, alpha = 255, clip = null) {
  const s = canvas.scale;
  const [r, g, b] = hexToRgb(color);
  const scaled = points.map(([x, y]) => [x * s, y * s]);
  const xs = scaled.map((p) => p[0]);
  const ys = scaled.map((p) => p[1]);
  const minX = Math.floor(Math.min(...xs));
  const maxX = Math.ceil(Math.max(...xs));
  const minY = Math.floor(Math.min(...ys));
  const maxY = Math.ceil(Math.max(...ys));
  const clipScaled = clip
    ? [clip[0] * s, clip[1] * s, (clip[0] + clip[2]) * s, (clip[1] + clip[3]) * s]
    : null;
  for (let y = minY; y < maxY; y++) {
    for (let x = minX; x < maxX; x++) {
      if (clipScaled) {
        if (x < clipScaled[0] || y < clipScaled[1] || x >= clipScaled[2] || y >= clipScaled[3]) continue;
      }
      let inside = false;
      for (let i = 0, j = scaled.length - 1; i < scaled.length; j = i++) {
        const xi = scaled[i][0];
        const yi = scaled[i][1];
        const xj = scaled[j][0];
        const yj = scaled[j][1];
        if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) canvas.set(x, y, r, g, b, alpha);
    }
  }
}

function downsample(canvas, size) {
  const { w, h, pixels, scale } = canvas;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const i = ((y * scale + sy) * w + (x * scale + sx)) * 4;
          r += pixels[i];
          g += pixels[i + 1];
          b += pixels[i + 2];
          a += pixels[i + 3];
          n++;
        }
      }
      const o = (y * size + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = Math.round(a / n);
    }
  }
  return out;
}

function buildIcon(size) {
  const scale = size >= 512 ? 3 : 5;
  const canvas = makeCanvas(size, scale);
  solidBackground(canvas, size, "#090B10");

  // Centered clapperboard emblem, ~58% of the canvas with a generous safe margin.
  const S = size;
  const bar = { x: S * 0.2, y: S * 0.215, w: S * 0.6, h: S * 0.115, r: S * 0.028 };
  const body = { x: S * 0.2, y: S * 0.315, w: S * 0.6, h: S * 0.45, r: S * 0.075 };

  // Clapper top bar with dark diagonal stripes.
  roundedRectGradient(canvas, bar.x, bar.y, bar.w, bar.h, bar.r, "#F43F5E", "#E11D48");
  const stripeClip = [bar.x, bar.y, bar.w, bar.h];
  for (let x = bar.x - bar.h; x < bar.x + bar.w + bar.h; x += S * 0.085) {
    polygon(
      canvas,
      [
        [x, bar.y],
        [x + S * 0.038, bar.y],
        [x + S * 0.038 - bar.h, bar.y + bar.h],
        [x - bar.h, bar.y + bar.h],
      ],
      "#0b0e14",
      235,
      stripeClip,
    );
  }

  // Main frame, dark inset panel and subtle top highlight.
  roundedRectGradient(canvas, body.x, body.y, body.w, body.h, body.r, "#F43F5E", "#BE123C");
  roundedRect(
    canvas,
    body.x + S * 0.035,
    body.y + S * 0.035,
    body.w - S * 0.07,
    body.h - S * 0.07,
    body.r * 0.68,
    "#0C1018",
  );
  roundedRect(
    canvas,
    body.x + S * 0.035,
    body.y + S * 0.012,
    body.w - S * 0.07,
    S * 0.014,
    S * 0.007,
    "#FFFFFF",
    54,
  );

  // Sharp center play triangle.
  polygon(
    canvas,
    [
      [S * 0.415, S * 0.4],
      [S * 0.415, S * 0.66],
      [S * 0.635, S * 0.53],
    ],
    "#F8FAFC",
  );

  // Film perforations along the bottom edge of the frame.
  for (let x = body.x + S * 0.06; x < body.x + body.w - S * 0.06; x += S * 0.07) {
    roundedRect(canvas, x, body.y + body.h - S * 0.045, S * 0.032, S * 0.022, S * 0.008, "#0C1018", 220);
  }
  return encodePNG(size, size, downsample(canvas, size));
}

/* ------------------------------------------------------------------ */
/* ICO encoder (PNG-compressed entries)                                */
/* ------------------------------------------------------------------ */
function buildICO(entries) {
  const count = entries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(count, 4);
  let offset = 6 + 16 * count;
  const directory = [];
  for (const { size, data } of entries) {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    directory.push(entry);
  }
  return Buffer.concat([header, ...directory, ...entries.map((entry) => entry.data)]);
}

for (const [name, size] of [
  ["icons/icon-512.png", 512],
  ["icons/icon-192.png", 192],
  ["icons/apple-touch-icon.png", 180],
]) {
  writeFileSync(join(ROOT, name), buildIcon(size));
}

writeFileSync(
  join(ROOT, "favicon.ico"),
  buildICO([
    { size: 16, data: buildIcon(16) },
    { size: 32, data: buildIcon(32) },
    { size: 48, data: buildIcon(48) },
  ]),
);

/* ------------------------------------------------------------------ */
/* Favicon SVG                                                         */
/* ------------------------------------------------------------------ */
const favicon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="WatchLog">
  <defs>
    <linearGradient id="ruby" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F43F5E"/>
      <stop offset="1" stop-color="#E11D48"/>
    </linearGradient>
    <linearGradient id="rubyDeep" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#F43F5E"/>
      <stop offset="1" stop-color="#BE123C"/>
    </linearGradient>
    <clipPath id="barClip">
      <rect x="12.8" y="13.76" width="38.4" height="7.36" rx="1.8"/>
    </clipPath>
  </defs>
  <rect width="64" height="64" rx="14" fill="#090B10"/>
  <rect x="12.8" y="13.76" width="38.4" height="7.36" rx="1.8" fill="url(#ruby)"/>
  <g clip-path="url(#barClip)" stroke="#0b0e14" stroke-width="2.7">
    <path d="M17 13.76l-2.7 7.36M22.4 13.76l-2.7 7.36M27.8 13.76l-2.7 7.36M33.2 13.76l-2.7 7.36M38.6 13.76l-2.7 7.36M44 13.76l-2.7 7.36M49.4 13.76l-2.7 7.36"/>
  </g>
  <rect x="12.8" y="20.16" width="38.4" height="28.8" rx="4.8" fill="url(#rubyDeep)"/>
  <rect x="15.04" y="22.4" width="33.92" height="24.32" rx="3.3" fill="#0C1018"/>
  <rect x="15.04" y="20.93" width="33.92" height="0.9" rx="0.45" fill="#ffffff" opacity="0.21"/>
  <path d="M26.56 25.6v16.64L40.64 33.92z" fill="#F8FAFC"/>
  <g fill="#0C1018" opacity="0.86">
    <rect x="16.64" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="21.12" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="25.6" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="30.08" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="34.56" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="39.04" y="44.48" width="2.05" height="1.41" rx="0.5"/>
    <rect x="43.52" y="44.48" width="2.05" height="1.41" rx="0.5"/>
  </g>
</svg>
`;
writeFileSync(join(ROOT, "favicon.svg"), favicon);

/* ------------------------------------------------------------------ */
/* Cinematic demo posters                                              */
/* ------------------------------------------------------------------ */
const posters = [
  { file: "naruto-shippuden.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Naruto Shippuden poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.3" y2="1"><stop offset="0" stop-color="#2a0a0d"/><stop offset=".45" stop-color="#7a1a1f"/><stop offset="1" stop-color="#0a0406"/></linearGradient>
    <radialGradient id="moon" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#ffb3a1"/><stop offset=".6" stop-color="#f04a3a"/><stop offset="1" stop-color="#a01020"/></radialGradient>
    <radialGradient id="glow" cx=".5" cy=".35" r=".6"><stop offset="0" stop-color="#ff6a4a" stop-opacity=".55"/><stop offset="1" stop-color="#ff6a4a" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".35" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".92"/></linearGradient>
    <pattern id="cloud" width="120" height="60" patternUnits="userSpaceOnUse">
      <path d="M10 35c8-18 28-18 38-6 10-16 34-14 42 4 10-2 20 8 14 20H6c-6-10 0-20 4-18z" fill="none" stroke="#f2b6aa" stroke-width="2.2" opacity=".35"/>
    </pattern>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <ellipse cx="430" cy="210" rx="170" ry="170" fill="url(#moon)" opacity=".95"/>
  <ellipse cx="430" cy="210" rx="210" ry="210" fill="url(#glow)"/>
  <circle cx="430" cy="210" r="118" fill="none" stroke="#ffd0c4" stroke-width="2" opacity=".35"/>
  <g opacity=".55" fill="none" stroke="#1a0608" stroke-width="2">
    <path d="M250 290c40-30 80-30 120 0 20-30 60-40 95-20 25-35 80-35 110 0" />
    <path d="M-20 360c60-35 120-35 170 0 30-35 90-40 140-10 40-40 110-35 150 10 50-30 110-20 150 15" />
    <path d="M-10 430c70-30 130-25 180 10 35-30 90-35 140-5 45-35 110-30 155 10 45-25 100-15 145 15" />
  </g>
  <rect x="0" y="260" width="${w}" height="260" fill="url(#cloud)" opacity=".25"/>
  <path d="M0 520 L70 430 L150 500 L240 400 L340 500 L430 420 L520 500 L600 445 L600 560 L0 560Z" fill="#2a0b10" opacity=".9"/>
  <path d="M0 560 L90 470 L180 540 L290 450 L390 540 L470 470 L600 540 L600 620 L0 620Z" fill="#190709"/>
  <g transform="translate(300 520)">
    <ellipse cx="0" cy="-210" rx="58" ry="62" fill="#0b0506"/>
    <path d="M-78 -205 L78 -205 L70 -185 L-70 -185 Z" fill="#1a0b0d"/>
    <rect x="-62" y="-208" width="124" height="14" rx="3" fill="#5a1a1e"/>
    <rect x="-10" y="-206" width="20" height="24" rx="2" fill="#b8bcc8"/>
    <path d="M-10 -200 L10 -200 L14 -188 L-14 -188 Z" fill="#7a808c"/>
    <path d="M72 -198 L150 -235 L155 -225 L78 -182 Z" fill="#2a1214"/>
    <path d="M72 -194 L160 -205 L158 -195 L76 -178 Z" fill="#3a1618"/>
    <path d="M-45 -150 C-70 -120 -95 -60 -110 40 L-70 60 L-40 10 L-10 70 L20 10 L55 70 L90 40 C70 -40 55 -110 40 -150 Z" fill="#100708"/>
    <path d="M-30 -120 L0 -40 L30 -120 Z" fill="#2a1014"/>
    <circle cx="0" cy="-60" r="26" fill="none" stroke="#f05a45" stroke-width="3" opacity=".9"/>
    <circle cx="0" cy="-60" r="10" fill="none" stroke="#f05a45" stroke-width="2" opacity=".9"/>
    <path d="M0 -86 C18 -86 26 -72 26 -60 C26 -44 10 -34 0 -20 C-10 -34 -26 -44 -26 -60 C-26 -72 -18 -86 0 -86 Z" fill="none" stroke="#f05a45" stroke-width="2.5"/>
    <path d="M-110 40 L-150 120 L-120 130 L-70 60 Z" fill="#100708"/>
    <path d="M90 40 L150 120 L120 130 L55 70 Z" fill="#100708"/>
  </g>
  <g fill="#c9ced8" opacity=".85"><path d="M120 640 L150 700 L120 715 L90 700 Z"/><rect x="114" y="715" width="12" height="38" rx="2" fill="#6a2a2e"/><circle cx="120" cy="760" r="8" fill="none" stroke="#c9ced8" stroke-width="2"/></g>
  <g fill="#c9ced8" opacity=".55" transform="translate(430 40) rotate(20)"><path d="M120 640 L150 700 L120 715 L90 700 Z"/><rect x="114" y="715" width="12" height="38" rx="2" fill="#6a2a2e"/><circle cx="120" cy="760" r="8" fill="none" stroke="#c9ced8" stroke-width="2"/></g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Georgia, 'Times New Roman', serif" fill="#f6edea">
    <text x="48" y="700" font-size="78" font-weight="700" letter-spacing="6">NARUTO</text>
    <text x="48" y="760" font-size="54" font-weight="700" letter-spacing="10" fill="#f06a55">SHIPPUDEN</text>
  </g>
  <g font-family="Arial, Helvetica, sans-serif" fill="#f2d6d0">
    <text x="48" y="802" font-size="18" letter-spacing="6" opacity=".85">STUDIO PIERROT  •  MASASHI KISHIMOTO</text>
    <text x="48" y="836" font-size="16" letter-spacing="5" opacity=".7">2007–2017  •  500 EPISODES  •  SHONEN</text>
  </g>
  <rect x="48" y="640" width="90" height="4" fill="#f06a55"/>
  <rect x="48" y="858" width="504" height="2" fill="#f06a55" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#f2d6d0" opacity=".7">WATCHLOG DEMO</text>
</svg>` },

  { file: "severance.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Severance poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dbe7ea"/><stop offset=".45" stop-color="#9fb3b8"/><stop offset="1" stop-color="#1a2a2f"/></linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b7c8cc"/><stop offset="1" stop-color="#6f878d"/></linearGradient>
    <linearGradient id="shade" x1="0" y1=".4" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <g stroke="#2a3a3f" stroke-width="2" fill="none">
    ${[0,1,2,3,4,5,6].map(i=>`<rect x="${120+i*8}" y="${120+i*28}" width="${360-i*16}" height="${70-i*4}" rx="2" fill="${i%2?"#c8d6da":"#d7e3e6"}" stroke="#8fa3a8"/>`).join("")}
  </g>
  <path d="M0 120 L250 430 L250 700 L0 900 Z" fill="#8ea3a8" opacity=".55"/>
  <path d="M600 120 L350 430 L350 700 L600 900 Z" fill="#7f959a" opacity=".55"/>
  <path d="M250 430 L350 430 L430 900 L170 900 Z" fill="url(#floor)"/>
  <rect x="270" y="360" width="60" height="140" fill="#1f3a40" stroke="#0f2024" stroke-width="3"/>
  <rect x="276" y="368" width="48" height="124" fill="none" stroke="#8fd0c8" stroke-width="1" opacity=".6"/>
  <circle cx="322" cy="432" r="2.5" fill="#cfe7e2"/>
  <g fill="#2a454b" stroke="#163035" stroke-width="2">
    <rect x="120" y="470" width="70" height="150"/><rect x="410" y="470" width="70" height="150"/>
    <rect x="40" y="545" width="70" height="170" opacity=".8"/><rect x="490" y="545" width="70" height="170" opacity=".8"/>
  </g>
  <g fill="#eef8fa" opacity=".9">
    ${[0,1,2,3,4].map(i=>`<rect x="${260-i*10}" y="${150+i*40}" width="${80+i*20}" height="8" rx="2"/>`).join("")}
  </g>
  <g transform="translate(300 640)">
    <ellipse cx="0" cy="-92" rx="18" ry="20" fill="#111a1d"/>
    <path d="M-22 -72 C-30 -40 -34 0 -28 60 L28 60 C34 0 30 -40 22 -72 Z" fill="#111a1d"/>
    <path d="M-22 -60 L-55 -10 L-45 0 L-18 -35 Z" fill="#111a1d"/>
    <path d="M22 -60 L55 -15 L45 -5 L18 -35 Z" fill="#111a1d"/>
    <rect x="-18" y="58" width="14" height="55" fill="#111a1d"/>
    <rect x="4" y="58" width="14" height="55" fill="#111a1d"/>
    <rect x="28" y="-28" width="18" height="26" rx="2" fill="#9fdad0" opacity=".9"/>
    <rect x="30" y="-26" width="14" height="20" rx="1" fill="#163a3a"/>
  </g>
  <g stroke="#d7e7ea" stroke-width="2" opacity=".35">
    <line x1="300" y1="500" x2="170" y2="900"/><line x1="300" y1="500" x2="430" y2="900"/><line x1="300" y1="500" x2="300" y2="900"/>
  </g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Arial Black, Arial, Helvetica, sans-serif" fill="#eef6f7">
    <text x="300" y="120" text-anchor="middle" font-size="72" font-weight="900" letter-spacing="10">SEVERANCE</text>
  </g>
  <text x="300" y="155" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="16" letter-spacing="10" fill="#bfe3df">A LUMON INDUSTRIES SERIES</text>
  <g font-family="Arial, Helvetica, sans-serif" fill="#d7eaec">
    <text x="48" y="808" font-size="17" letter-spacing="5" opacity=".9">APPLE TV+  •  DAN ERICKSON</text>
    <text x="48" y="838" font-size="15" letter-spacing="4" opacity=".72">2022–  •  2 SEASONS  •  PSYCHO THRILLER</text>
  </g>
  <rect x="48" y="858" width="504" height="2" fill="#8fd0c8" opacity=".45"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#d7eaec" opacity=".6">WATCHLOG DEMO</text>
</svg>` },

  { file: "dune-part-two.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Dune Part Two poster">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7a3a12"/><stop offset=".35" stop-color="#d0883a"/><stop offset=".6" stop-color="#e8b46a"/><stop offset="1" stop-color="#8a4a1a"/></linearGradient>
    <radialGradient id="sun" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#fff2c8"/><stop offset=".4" stop-color="#ffc96a"/><stop offset="1" stop-color="#ff8a2a" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".45" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  <ellipse cx="360" cy="300" rx="150" ry="150" fill="url(#sun)"/>
  <circle cx="335" cy="300" r="70" fill="#e6a04a" opacity=".95"/>
  <circle cx="390" cy="285" r="52" fill="#c86a28" opacity=".55"/>
  <path d="M0 420 L40 340 L90 420 L140 320 L210 430 L260 360 L320 430 L0 430Z" fill="#7a3f1a" opacity=".5"/>
  <path d="M600 430 L540 330 L480 430 L430 350 L360 430 L600 430Z" fill="#6a3516" opacity=".45"/>
  <path d="M0 520 C80 470 150 470 240 520 C320 565 390 565 470 520 C520 495 560 495 600 510 L600 700 L0 700 Z" fill="#d89a52"/>
  <path d="M0 600 C90 540 170 545 260 600 C340 650 420 650 520 590 C560 565 585 565 600 575 L600 760 L0 760 Z" fill="#c07a3a"/>
  <path d="M0 700 C100 640 190 650 290 700 C380 745 470 740 600 680 L600 900 L0 900 Z" fill="#8a4a22"/>
  <path d="M0 520 C80 470 150 470 240 520 C320 565 390 565 470 520 C520 495 560 495 600 510" fill="none" stroke="#f2cf8a" stroke-width="2" opacity=".6"/>
  <path d="M420 640 C450 630 470 620 500 600 C520 585 545 585 570 595" fill="none" stroke="#5a2d14" stroke-width="5" opacity=".5"/>
  <path d="M430 650 C455 642 475 632 505 612 C525 598 548 598 575 608" fill="none" stroke="#f0c27a" stroke-width="1.5" opacity=".35"/>
  ${Array.from({length:40},(_,i)=>`<circle cx="${30+(i*97)%540}" cy="${470+(i*53)%180}" r="${1+(i%3)*0.6}" fill="#ffcf7a" opacity="${0.2+(i%5)*0.08}"/>`).join("")}
  <g transform="translate(250 500)">
    <ellipse cx="0" cy="-58" rx="10" ry="12" fill="#1a0d08"/>
    <path d="M-14 -46 C-30 -20 -38 10 -28 55 L28 55 C38 10 30 -20 14 -46 Z" fill="#1a0d08"/>
    <path d="M-14 -35 L-55 -10 L-52 0 L-12 -18 Z" fill="#1a0d08"/>
    <path d="M14 -35 L60 -5 L55 5 L12 -18 Z" fill="#1a0d08"/>
    <path d="M-28 55 L-40 110 L-24 112 L-10 60 Z" fill="#1a0d08"/>
    <path d="M28 55 L40 110 L24 112 L10 60 Z" fill="#1a0d08"/>
    <path d="M-60 -20 L-90 110" stroke="#1a0d08" stroke-width="3"/>
    <path d="M-95 95 L-85 125 L-75 95 Z" fill="#1a0d08"/>
    <path d="M55 -5 C80 -20 110 -30 140 -28" fill="none" stroke="#1a0d08" stroke-width="2"/>
  </g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Georgia, 'Times New Roman', serif" fill="#f7e7c8">
    <text x="48" y="700" font-size="96" font-weight="700" letter-spacing="8">DUNE</text>
    <text x="48" y="752" font-size="40" font-weight="400" letter-spacing="14" fill="#f0c06a">PART TWO</text>
  </g>
  <g font-family="Arial, Helvetica, sans-serif" fill="#f4ddb8">
    <text x="48" y="802" font-size="17" letter-spacing="5" opacity=".9">LEGENDARY  •  DENIS VILLENEUVE</text>
    <text x="48" y="834" font-size="15" letter-spacing="4" opacity=".72">2024  •  166 MIN  •  SCI-FI EPIC</text>
  </g>
  <rect x="48" y="646" width="90" height="4" fill="#f0c06a"/>
  <rect x="48" y="858" width="504" height="2" fill="#f0c06a" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#f4ddb8" opacity=".6">WATCHLOG DEMO</text>
</svg>` },

  { file: "the-bear.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="The Bear poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2=".2" y2="1"><stop offset="0" stop-color="#1b2638"/><stop offset=".45" stop-color="#203a63"/><stop offset="1" stop-color="#0a1018"/></linearGradient>
    <linearGradient id="steel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8a96a8"/><stop offset=".5" stop-color="#5a6678"/><stop offset="1" stop-color="#2a3442"/></linearGradient>
    <radialGradient id="heat" cx=".5" cy=".7" r=".6"><stop offset="0" stop-color="#ff7a3a" stop-opacity=".7"/><stop offset="1" stop-color="#ff3a1a" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".4" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".88"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <g stroke="#9fb0c8" stroke-width="1" opacity=".08">
    ${Array.from({length:16},(_,i)=>`<line x1="0" y1="${i*60}" x2="600" y2="${i*60}"/>`).join("")}
    ${Array.from({length:11},(_,i)=>`<line x1="${i*60}" y1="0" x2="${i*60}" y2="900"/>`).join("")}
  </g>
  <rect x="0" y="470" width="600" height="22" fill="url(#steel)" opacity=".8"/>
  <rect x="0" y="492" width="600" height="90" fill="#3a4554" opacity=".7"/>
  <g stroke="#c8d4e2" stroke-width="1" opacity=".25">
    <line x1="40" y1="492" x2="40" y2="582"/><line x1="560" y1="492" x2="560" y2="582"/><line x1="300" y1="492" x2="300" y2="582"/>
  </g>
  <g fill="none" stroke="#8fa0b8" stroke-width="2" opacity=".35">
    <line x1="120" y1="80" x2="120" y2="180"/><ellipse cx="120" cy="200" rx="48" ry="14"/><path d="M72 200 L72 215 Q120 235 168 215 L168 200"/>
    <line x1="480" y1="80" x2="480" y2="160"/><ellipse cx="480" cy="178" rx="38" ry="12"/><path d="M442 178 L442 190 Q480 206 518 190 L518 178"/>
    <line x1="220" y1="80" x2="220" y2="140"/><ellipse cx="220" cy="155" rx="30" ry="10"/>
  </g>
  <ellipse cx="330" cy="430" rx="140" ry="80" fill="url(#heat)"/>
  <g transform="translate(330 420)">
    <path d="M0 -90 C30 -60 55 -30 50 10 C45 55 20 80 0 90 C-20 80 -45 55 -50 10 C-55 -30 -30 -60 0 -90 Z" fill="#2b6fd6" opacity=".9"/>
    <path d="M0 -60 C20 -40 36 -18 34 10 C32 40 15 58 0 66 C-15 58 -32 40 -34 10 C-36 -18 -20 -40 0 -60 Z" fill="#5aa0ff" opacity=".9"/>
    <path d="M0 -30 C10 -18 18 -6 16 10 C14 28 8 38 0 44 C-8 38 -14 28 -16 10 C-18 -6 -10 -18 0 -30 Z" fill="#d7eeff" opacity=".95"/>
  </g>
  <g transform="translate(310 520) rotate(-18)">
    <rect x="-10" y="-10" width="26" height="150" rx="4" fill="#1a1416"/>
    <rect x="-12" y="120" width="30" height="18" rx="2" fill="#6a4a42"/>
    <path d="M-10 -10 L-10 -220 C-10 -260 10 -290 40 -310 L40 -10 Z" fill="#d8dde6" stroke="#aab4c4" stroke-width="1.5"/>
    <path d="M0 -20 L0 -250 C5 -270 18 -290 34 -302" fill="none" stroke="#f4f7fb" stroke-width="2" opacity=".7"/>
  </g>
  <g transform="translate(430 250) rotate(6)">
    <rect x="0" y="0" width="120" height="70" rx="2" fill="#f4efe6"/>
    <text x="60" y="32" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-size="16" fill="#1a1a1a" letter-spacing="2">YES</text>
    <text x="60" y="58" text-anchor="middle" font-family="Arial Black, Arial, sans-serif" font-size="20" fill="#1a6ad8" letter-spacing="2">CHEF!</text>
  </g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Arial Black, Arial, Helvetica, sans-serif" fill="#f2f5f8">
    <text x="48" y="700" font-size="84" font-weight="900" letter-spacing="2">THE BEAR</text>
  </g>
  <text x="48" y="740" font-family="Arial, Helvetica, sans-serif" font-size="18" letter-spacing="8" fill="#7fc0ff">ORIGINAL SERIES</text>
  <g font-family="Arial, Helvetica, sans-serif" fill="#d7e4f2">
    <text x="48" y="802" font-size="17" letter-spacing="5" opacity=".9">FX / HULU  •  CHRISTOPHER STORER</text>
    <text x="48" y="834" font-size="15" letter-spacing="4" opacity=".72">2022–  •  4 SEASONS  •  DRAMA</text>
  </g>
  <rect x="48" y="646" width="90" height="4" fill="#4aa3ff"/>
  <rect x="48" y="858" width="504" height="2" fill="#4aa3ff" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#d7e4f2" opacity=".6">WATCHLOG DEMO</text>
</svg>` },
];

posters.push(
  { file: "arcane.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Arcane poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2a1a3a"/><stop offset=".45" stop-color="#4a2450"/><stop offset="1" stop-color="#0a1620"/></linearGradient>
    <linearGradient id="piltover" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f2c46a"/><stop offset="1" stop-color="#8a4a1a"/></linearGradient>
    <radialGradient id="hex" cx=".5" cy=".5" r=".5"><stop offset="0" stop-color="#a8f0ff" stop-opacity=".9"/><stop offset="1" stop-color="#40b0ff" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".45" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".88"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <path d="M0 0 L340 0 L260 900 L0 900 Z" fill="#7a3a2a" opacity=".25"/>
  <path d="M340 0 L600 0 L600 900 L260 900 Z" fill="#103a4a" opacity=".35"/>
  <g fill="url(#piltover)" opacity=".85">
    <rect x="40" y="260" width="50" height="340"/><polygon points="65,180 40,260 90,260"/>
    <rect x="110" y="200" width="70" height="400"/><polygon points="145,110 110,200 180,200"/>
    <rect x="130" y="140" width="30" height="60"/><polygon points="145,100 130,140 160,140"/>
    <rect x="200" y="300" width="55" height="300"/><polygon points="227,240 200,300 255,300"/>
    <rect x="0" y="380" width="35" height="220" opacity=".7"/>
  </g>
  <g fill="#183848" opacity=".95">
    <rect x="360" y="340" width="60" height="260"/><rect x="440" y="260" width="80" height="340"/>
    <rect x="530" y="320" width="70" height="280"/><rect x="330" y="420" width="30" height="180" opacity=".8"/>
  </g>
  <g stroke="#4ad0d8" stroke-width="3" fill="none" opacity=".7">
    <path d="M360 380 L360 320 L420 320 L420 280"/><path d="M480 260 L480 220 L560 220 L560 320"/>
    <path d="M330 450 L300 450 L300 520 L340 520"/><path d="M520 360 L560 360 L560 420 L590 420"/>
  </g>
  <g fill="#6af0ff" opacity=".8">
    <circle cx="420" cy="280" r="5"/><circle cx="480" cy="220" r="5"/><circle cx="560" cy="320" r="4"/>
    <circle cx="300" cy="520" r="4"/><circle cx="360" cy="380" r="4"/><circle cx="590" cy="420" r="4"/>
  </g>
  <g transform="translate(300 430)">
    <ellipse cx="0" cy="0" rx="70" ry="70" fill="url(#hex)"/>
    <polygon points="0,-55 48,-28 48,28 0,55 -48,28 -48,-28" fill="none" stroke="#a8f0ff" stroke-width="2.5"/>
    <polygon points="0,-32 28,-16 28,16 0,32 -28,16 -28,-16" fill="#7ae8ff" opacity=".25" stroke="#d0f8ff" stroke-width="1.5"/>
    <circle cx="0" cy="0" r="6" fill="#e8ffff"/>
  </g>
  <g fill="#ffb060" opacity=".35">${Array.from({length:18},(_,i)=>`<circle cx="${40+(i*37)%220}" cy="${180+(i*29)%260}" r="${1.5+(i%4)}"/>`).join("")}</g>
  <ellipse cx="500" cy="620" rx="160" ry="80" fill="#40d8a0" opacity=".08"/>
  <path d="M285 0 L270 200 L295 350 L265 500 L290 650 L260 900" fill="none" stroke="#f0d0ff" stroke-width="1.5" opacity=".25"/>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Arial Black, Arial, Helvetica, sans-serif" fill="#f3ece6"><text x="48" y="700" font-size="92" font-weight="900" letter-spacing="6">ARCANE</text></g>
  <text x="48" y="738" font-family="Arial, Helvetica, sans-serif" font-size="16" letter-spacing="6" fill="#d8b8ff">LEAGUE OF LEGENDS</text>
  <g font-family="Arial, Helvetica, sans-serif" fill="#eadcf2">
    <text x="48" y="802" font-size="17" letter-spacing="5" opacity=".9">RIOT / FORTICHE  •  NETFLIX</text>
    <text x="48" y="834" font-size="15" letter-spacing="4" opacity=".72">2021–2024  •  2 SEASONS  •  ANIMATION</text>
  </g>
  <rect x="48" y="646" width="90" height="4" fill="#c070d8"/>
  <rect x="48" y="858" width="504" height="2" fill="#c070d8" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#eadcf2" opacity=".6">WATCHLOG DEMO</text>
</svg>` },

  { file: "parasite.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Parasite poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d8d6c8"/><stop offset=".45" stop-color="#a8b09a"/><stop offset="1" stop-color="#1a1e16"/></linearGradient>
    <linearGradient id="shade" x1="0" y1=".45" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".9"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <g transform="translate(70 140)">
    <rect x="0" y="80" width="460" height="200" fill="#eef0e8" stroke="#9aa090" stroke-width="2"/>
    <rect x="0" y="60" width="460" height="24" fill="#d8ddd0"/>
    <rect x="30" y="110" width="180" height="130" fill="#b8d0c8" stroke="#7a8a80" stroke-width="3"/>
    <line x1="120" y1="110" x2="120" y2="240" stroke="#7a8a80" stroke-width="3"/>
    <line x1="30" y1="175" x2="210" y2="175" stroke="#7a8a80" stroke-width="3"/>
    <rect x="33" y="113" width="84" height="59" fill="#f2e8b8" opacity=".35"/>
    <rect x="260" y="140" width="60" height="140" fill="#6a7a68" stroke="#4a5a48" stroke-width="2"/>
    <circle cx="310" cy="215" r="3" fill="#d8d0a0"/>
    <rect x="360" y="120" width="70" height="80" fill="#c8ddd8" stroke="#7a8a80" stroke-width="2"/>
    <line x1="395" y1="120" x2="395" y2="200" stroke="#7a8a80" stroke-width="2"/>
    <rect x="0" y="276" width="460" height="8" fill="#8a9080"/>
    <rect x="420" y="230" width="10" height="50" fill="#5a5a40"/>
    <ellipse cx="425" cy="215" rx="28" ry="35" fill="#5a6a40"/>
  </g>
  <rect x="50" y="428" width="500" height="30" fill="#6a7a50" opacity=".7"/>
  <g fill="none" stroke="#3a3a30" stroke-width="2" opacity=".7">
    ${[0,1,2,3,4,5,6].map(i=>`<g><line x1="${130+i*20}" y1="${458+i*28}" x2="${470-i*20}" y2="${458+i*28}"/><line x1="${130+i*20}" y1="${458+i*28}" x2="${150+(i+1)*20-20}" y2="${486+i*28}"/><line x1="${470-i*20}" y1="${458+i*28}" x2="${450-(i+1)*20+20}" y2="${486+i*28}"/></g>`).join("")}
  </g>
  <g transform="translate(120 640)">
    <rect x="0" y="0" width="360" height="120" fill="#3a3c34" stroke="#2a2c24" stroke-width="2"/>
    <rect x="20" y="20" width="90" height="60" fill="#7a8a5a" stroke="#5a6a3a" stroke-width="2" opacity=".8"/>
    <line x1="65" y1="20" x2="65" y2="80" stroke="#5a6a3a" stroke-width="2"/>
    <line x1="20" y1="50" x2="110" y2="50" stroke="#5a6a3a" stroke-width="2"/>
    <rect x="22" y="22" width="41" height="26" fill="#a8c070" opacity=".25"/>
    <rect x="150" y="30" width="50" height="90" fill="#2a2c24" stroke="#1a1c14" stroke-width="2"/>
    <circle cx="192" cy="78" r="2.5" fill="#8a8a70"/>
    <line x1="280" y1="0" x2="280" y2="35" stroke="#8a8a70" stroke-width="1.5"/>
    <ellipse cx="280" cy="42" rx="10" ry="12" fill="#d8c870" opacity=".7"/>
    <ellipse cx="280" cy="42" rx="20" ry="22" fill="#d8c870" opacity=".1"/>
  </g>
  <g stroke="#c8d8d0" stroke-width="1" opacity=".25">${Array.from({length:35},(_,i)=>`<line x1="${(i*47)%600}" y1="${(i*31)%300}" x2="${((i*47)%600)-20}" y2="${((i*31)%300)+40}"/>`).join("")}</g>
  <g fill="#2a2a24" opacity=".35" font-family="monospace" font-size="10"><text x="70" y="110" letter-spacing="4">— · — —  · · —  · — ·  · ·</text></g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Arial Black, Arial, Helvetica, sans-serif" fill="#f0efe6"><text x="48" y="700" font-size="82" font-weight="900" letter-spacing="4">PARASITE</text></g>
  <text x="48" y="736" font-family="Georgia, serif" font-size="20" letter-spacing="3" fill="#c8d8a0" font-style="italic">Act like you own the place.</text>
  <g font-family="Arial, Helvetica, sans-serif" fill="#e0e4d4">
    <text x="48" y="802" font-size="17" letter-spacing="5" opacity=".9">BARUNSON E&amp;A  •  BONG JOON HO</text>
    <text x="48" y="834" font-size="15" letter-spacing="4" opacity=".72">2019  •  132 MIN  •  THRILLER</text>
  </g>
  <rect x="48" y="646" width="90" height="4" fill="#a8c060"/>
  <rect x="48" y="858" width="504" height="2" fill="#a8c060" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#e0e4d4" opacity=".6">WATCHLOG DEMO</text>
</svg>` },

  { file: "frieren.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Frieren poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1028"/><stop offset=".4" stop-color="#2a2868"/><stop offset=".7" stop-color="#5a4a88"/><stop offset="1" stop-color="#1a1838"/></linearGradient>
    <radialGradient id="aurora" cx=".5" cy=".3" r=".7"><stop offset="0" stop-color="#a8d8ff" stop-opacity=".25"/><stop offset=".5" stop-color="#88a0ff" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".45" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".82"/></linearGradient>
    <filter id="glow"><feGaussianBlur stdDeviation="2" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <ellipse cx="300" cy="260" rx="320" ry="180" fill="url(#aurora)"/>
  <g fill="#f4f4ff">${Array.from({length:70},(_,i)=>{const x=(i*83+17)%590+5; const y=(i*59+23)%520+10; const r=(i%5===0)?2.2:(i%3===0)?1.4:0.8; const o=0.4+(i%7)*0.08; return `<circle cx="${x}" cy="${y}" r="${r}" opacity="${o.toFixed(2)}"/>`;}).join("")}</g>
  <g stroke-linecap="round" filter="url(#glow)">
    ${[[420,80,300,200],[500,140,410,240],[160,60,90,150],[540,260,470,340],[80,220,30,290],[350,40,290,130]].map(([x1,y1,x2,y2],i)=>`<g opacity="${0.9-i*0.08}"><line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#c8e8ff" stroke-width="2"/><line x1="${x1}" y1="${y1}" x2="${(x1+x2)/2}" y2="${(y1+y2)/2}" stroke="#eefaff" stroke-width="3"/><circle cx="${x1}" cy="${y1}" r="3" fill="#ffffff"/></g>`).join("")}
  </g>
  <path d="M0 560 C80 530 160 545 260 520 C360 495 440 510 520 540 C560 555 585 555 600 550 L600 680 L0 680 Z" fill="#1a2848" opacity=".9"/>
  <path d="M0 620 C100 590 180 605 280 585 C380 565 460 580 540 605 C570 615 590 615 600 610 L600 760 L0 760 Z" fill="#141e38"/>
  <g stroke="#3a5a58" stroke-width="1.5" opacity=".5">${Array.from({length:30},(_,i)=>`<line x1="${20+i*20}" y1="700" x2="${15+i*20+(i%3)*5}" y2="${665-(i%4)*10}"/>`).join("")}</g>
  <g>${[[120,660],[200,675],[380,655],[480,670],[540,650],[320,685],[70,690]].map(([x,y],i)=>`<g><line x1="${x}" y1="${y}" x2="${x}" y2="${y+30}" stroke="#4a6a58" stroke-width="1.5"/><circle cx="${x}" cy="${y}" r="4" fill="${i%2?"#d8c8ff":"#a8e8ff"}" opacity=".85"/><circle cx="${x}" cy="${y}" r="1.8" fill="#fff8d0"/></g>`).join("")}</g>
  <g transform="translate(300 560)">
    <line x1="42" y1="-140" x2="52" y2="90" stroke="#c8b8a0" stroke-width="3"/>
    <circle cx="42" cy="-145" r="6" fill="none" stroke="#d8d0ff" stroke-width="2"/>
    <circle cx="42" cy="-145" r="10" fill="none" stroke="#b8a8ff" stroke-width="1" opacity=".7"/>
    <path d="M-18 -120 C-35 -100 -40 -60 -35 10 L-20 10 C-20 -40 -15 -80 0 -100 Z" fill="#e8eef8"/>
    <path d="M18 -120 C35 -100 42 -60 40 20 L22 20 C22 -40 18 -80 5 -100 Z" fill="#d8e4f4"/>
    <ellipse cx="0" cy="-125" rx="20" ry="24" fill="#f2e6da"/>
    <path d="M-18 -130 L-38 -150 L-20 -120 Z" fill="#f2e6da"/><path d="M18 -130 L38 -150 L20 -120 Z" fill="#f2e6da"/>
    <path d="M-20 -140 C-20 -158 20 -158 20 -140 C20 -130 10 -122 0 -122 C-10 -122 -20 -130 -20 -140 Z" fill="#eef2fa"/>
    <path d="M-22 -100 C-38 -70 -45 -20 -50 80 L50 80 C45 -20 38 -70 22 -100 Z" fill="#f0f2f8"/>
    <path d="M-22 -100 L0 -70 L22 -100 Z" fill="#e0e4f0"/>
    <path d="M-10 0 L-15 80 M10 0 L15 80" stroke="#c8cedd" stroke-width="1.5"/>
    <path d="M-30 10 L30 10" stroke="#c8a870" stroke-width="2"/>
    <path d="M-22 -90 L-50 -40 L-40 -30 L-18 -70 Z" fill="#e8ecf4"/>
    <path d="M22 -90 L48 -45 L38 -35 L18 -70 Z" fill="#e8ecf4"/>
  </g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Georgia, 'Times New Roman', serif" fill="#f0eef8">
    <text x="48" y="692" font-size="84" font-weight="700" letter-spacing="4">FRIEREN</text>
    <text x="48" y="738" font-size="28" font-weight="400" letter-spacing="3" fill="#c8d0f0" font-style="italic">Beyond Journey's End</text>
  </g>
  <g font-family="Arial, Helvetica, sans-serif" fill="#dcd8f0">
    <text x="48" y="802" font-size="17" letter-spacing="5" opacity=".9">MADHOUSE  •  KANEHITO YAMADA</text>
    <text x="48" y="834" font-size="15" letter-spacing="4" opacity=".72">2023–  •  28 EPISODES  •  FANTASY</text>
  </g>
  <rect x="48" y="638" width="90" height="4" fill="#b8a8f0"/>
  <rect x="48" y="858" width="504" height="2" fill="#b8a8f0" opacity=".35"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#dcd8f0" opacity=".6">WATCHLOG DEMO</text>
</svg>` },

  { file: "dark.svg", svg: (w=600,h=900)=>`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="Dark poster">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#0a1410"/><stop offset=".4" stop-color="#142420"/><stop offset=".7" stop-color="#0c1814"/><stop offset="1" stop-color="#040808"/></linearGradient>
    <radialGradient id="caveglow" cx=".5" cy=".55" r=".35"><stop offset="0" stop-color="#d8f0a0" stop-opacity=".35"/><stop offset=".5" stop-color="#a8c060" stop-opacity=".12"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient>
    <linearGradient id="shade" x1="0" y1=".5" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".88"/></linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <ellipse cx="300" cy="520" rx="340" ry="80" fill="#8aa888" opacity=".06"/>
  <ellipse cx="250" cy="580" rx="280" ry="60" fill="#9ab898" opacity=".05"/>
  <g fill="#0a1410">
    <path d="M0 600 L0 200 L30 320 L50 180 L80 340 L110 160 L140 320 L170 220 L200 360 L230 280 L260 420 L260 600 Z"/>
    <path d="M0 600 L0 350 L20 400 L45 300 L75 420 L100 320 L130 400 L160 340 L190 440 L220 380 L250 460 L280 420 L280 600 Z" fill="#0e1c16"/>
  </g>
  <g fill="#0a1410" transform="translate(600,0) scale(-1,1)">
    <path d="M0 600 L0 200 L30 320 L50 180 L80 340 L110 160 L140 320 L170 220 L200 360 L230 280 L260 420 L260 600 Z"/>
    <path d="M0 600 L0 350 L20 400 L45 300 L75 420 L100 320 L130 400 L160 340 L190 440 L220 380 L250 460 L280 420 L280 600 Z" fill="#0e1c16"/>
  </g>
  <ellipse cx="300" cy="470" rx="130" ry="150" fill="#050a08"/>
  <ellipse cx="300" cy="470" rx="110" ry="130" fill="#020504"/>
  <ellipse cx="300" cy="470" rx="145" ry="165" fill="none" stroke="#2a3a2a" stroke-width="18"/>
  <ellipse cx="300" cy="470" rx="155" ry="175" fill="none" stroke="#1a2a1e" stroke-width="12"/>
  <path d="M150 620 C170 560 200 520 230 480 C250 450 270 430 300 420 C330 430 350 450 370 480 C400 520 430 560 450 620 Z" fill="none" stroke="#3a4a38" stroke-width="3" opacity=".5"/>
  <ellipse cx="300" cy="480" rx="90" ry="100" fill="url(#caveglow)"/>
  <g transform="translate(300 475)" fill="none" stroke="#d8e8a0" stroke-width="2.5" opacity=".85">
    <circle cx="0" cy="-28" r="38"/><circle cx="-24" cy="14" r="38"/><circle cx="24" cy="14" r="38"/>
    <circle cx="0" cy="0" r="58" stroke-width="1.5" opacity=".6"/>
    <line x1="0" y1="-70" x2="0" y2="70" stroke-width="1" opacity=".35"/>
    <line x1="-70" y1="0" x2="70" y2="0" stroke-width="1" opacity=".35"/>
  </g>
  <g font-family="Georgia, 'Times New Roman', serif" fill="#a8c090" opacity=".18" text-anchor="middle">
    <text x="300" y="250" font-size="22" letter-spacing="12">33  1953  1986  2019</text>
  </g>
  <path d="M220 900 L270 620 L330 620 L380 900 Z" fill="#0e1814"/>
  <path d="M240 900 L280 640 L320 640 L360 900 Z" fill="#121e18"/>
  <ellipse cx="300" cy="760" rx="120" ry="30" fill="#a8c890" opacity=".04"/>
  <g transform="translate(500 360) rotate(3)">
    <rect x="0" y="0" width="40" height="55" fill="#d8d4c8" opacity=".18"/>
    <rect x="5" y="6" width="30" height="20" fill="#888" opacity=".15"/>
    <line x1="6" y1="34" x2="34" y2="34" stroke="#aaa" stroke-width="1" opacity=".2"/>
    <line x1="6" y1="40" x2="28" y2="40" stroke="#aaa" stroke-width="1" opacity=".2"/>
  </g>
  <rect width="${w}" height="${h}" fill="url(#shade)"/>
  <g font-family="Arial Black, Arial, Helvetica, sans-serif" fill="#e6efe0">
    <text x="300" y="720" text-anchor="middle" font-size="110" font-weight="900" letter-spacing="18">DARK</text>
  </g>
  <text x="300" y="758" text-anchor="middle" font-family="Georgia, serif" font-size="18" letter-spacing="6" fill="#b8d090" font-style="italic">The question is not where. But when.</text>
  <g font-family="Arial, Helvetica, sans-serif" fill="#d0dcc8">
    <text x="48" y="820" font-size="16" letter-spacing="5" opacity=".9">NETFLIX  •  BARAN BO ODAR / JANTJE FRIESE</text>
    <text x="48" y="848" font-size="15" letter-spacing="4" opacity=".72">2017–2020  •  3 SEASONS  •  SCI-FI MYSTERY</text>
  </g>
  <rect x="255" y="860" width="90" height="2" fill="#b8d090" opacity=".4"/>
  <text x="552" y="66" text-anchor="end" font-family="Arial, Helvetica, sans-serif" font-size="14" letter-spacing="4" fill="#d0dcc8" opacity=".6">WATCHLOG DEMO</text>
</svg>` }
);

for (const p of posters) {
  writeFileSync(join(ROOT, "assets", "posters", p.file), p.svg(600, 900), "utf8");
}

/* ------------------------------------------------------------------ */
/* SVG badges                                                          */
/* ------------------------------------------------------------------ */
const badgeLicense = `<svg xmlns="http://www.w3.org/2000/svg" width="272" height="32" viewBox="0 0 272 32" role="img" aria-label="License: PolyForm Noncommercial 1.0.0">
  <rect width="272" height="32" rx="6" fill="#0c1018"/>
  <rect x="1" y="1" width="270" height="30" rx="5" fill="none" stroke="#262d3d"/>
  <rect width="66" height="32" rx="6" fill="#e11d48"/>
  <text x="33" y="21" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="11" font-weight="700" letter-spacing="1" fill="#ffffff">LICENSE</text>
  <text x="80" y="21" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="600" fill="#eef1f7">PolyForm Noncommercial 1.0.0</text>
</svg>
`;
const badgePages = `<svg xmlns="http://www.w3.org/2000/svg" width="226" height="32" viewBox="0 0 226 32" role="img" aria-label="Live demo: GitHub Pages">
  <rect width="226" height="32" rx="6" fill="#0c1018"/>
  <rect x="1" y="1" width="224" height="30" rx="5" fill="none" stroke="#262d3d"/>
  <rect width="72" height="32" rx="6" fill="#10b981"/>
  <text x="36" y="21" text-anchor="middle" font-family="Segoe UI, Arial, sans-serif" font-size="11" font-weight="700" letter-spacing="1" fill="#04120c">LIVE DEMO</text>
  <circle cx="91" cy="16" r="4" fill="#10b981"/>
  <text x="104" y="21" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="600" fill="#eef1f7">GitHub Pages</text>
</svg>
`;
writeFileSync(join(ROOT, "assets", "badge-license.svg"), badgeLicense);
writeFileSync(join(ROOT, "assets", "badge-pages.svg"), badgePages);

console.log("WatchLog assets generated: icons, favicon, posters, badges.");
