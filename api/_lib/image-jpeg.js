/**
 * api/_lib/image-jpeg.js — turn a PNG into a JPEG, with no dependencies.
 *
 * Instagram (and TikTok photo posts) only accept JPEG, while Nancy's images
 * are PNG. This decodes 8-bit PNGs (grey, RGB, palette, with or without
 * alpha; not interlaced) and writes a baseline JPEG (4:4:4, standard Huffman
 * tables). Transparent areas are flattened onto white.
 *
 *   pngToJpeg(buffer, { quality }) → Buffer
 *   decodePng(buffer)  → { width, height, rgba: Uint8Array }
 *   encodeJpeg({ width, height, rgba }, quality) → Buffer
 *
 * Throws an error with .kind 'unsupported' for PNGs it can't read (16-bit,
 * interlaced), so the caller can say so instead of posting something broken.
 */

'use strict';

const zlib = require('zlib');

function unsupported(msg) { const e = new Error(msg); e.kind = 'unsupported'; return e; }

/* ── PNG ── */
function decodePng(buf) {
  const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!Buffer.isBuffer(buf) || buf.length < 33 || SIG.some((b, i) => buf[i] !== b)) throw unsupported('Not a PNG image.');
  let pos = 8, width = 0, height = 0, depth = 0, ctype = 0, interlace = 0, palette = null, trns = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos); const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; interlace = data[12]; }
    else if (type === 'PLTE') palette = data;
    else if (type === 'tRNS') trns = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!width || !height) throw unsupported('The PNG has no size.');
  if (depth !== 8) throw unsupported(`${depth}-bit PNGs can't be converted.`);
  if (interlace) throw unsupported('Interlaced PNGs can\'t be converted.');
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
  if (!channels) throw unsupported('Unknown PNG colour type.');
  if (width * height > 40e6) throw unsupported('The image is too large to convert.');
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(stride * height);
  let prev = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const out = px.subarray(y * stride, (y + 1) * stride);
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? out[x - channels] : 0, b = prev[x], c = x >= channels ? prev[x - channels] : 0;
      let v = line[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c); }
      out[x] = v & 255;
    }
    prev = out;
  }
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    let r, g, b, al = 255;
    if (ctype === 0) { r = g = b = px[j]; if (trns && trns.length >= 2 && px[j] === trns.readUInt16BE(0)) al = 0; }
    else if (ctype === 2) { r = px[j]; g = px[j + 1]; b = px[j + 2]; }
    else if (ctype === 3) { const k = px[j] * 3; r = palette[k]; g = palette[k + 1]; b = palette[k + 2]; if (trns && px[j] < trns.length) al = trns[px[j]]; }
    else if (ctype === 4) { r = g = b = px[j]; al = px[j + 1]; }
    else { r = px[j]; g = px[j + 1]; b = px[j + 2]; al = px[j + 3]; }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = al;
  }
  return { width, height, rgba };
}

/* ── JPEG (baseline, 4:4:4) ── */
const ZZ = [0, 1, 5, 6, 14, 15, 27, 28, 2, 4, 7, 13, 16, 26, 29, 42, 3, 8, 12, 17, 25, 30, 41, 43, 9, 11, 18, 24, 31, 40, 44, 53, 10, 19, 23, 32, 39, 45, 52, 54, 20, 22, 33, 38, 46, 51, 55, 60, 21, 34, 37, 47, 50, 56, 59, 61, 35, 36, 48, 49, 57, 58, 62, 63];
const YQ = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const CQ = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
const DC_L_N = [0, 0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], DC_L_V = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const DC_C_N = [0, 0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], DC_C_V = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const AC_L_N = [0, 0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d];
const AC_L_V = [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];
const AC_C_N = [0, 0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77];
const AC_C_V = [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18, 0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa];

/** Huffman code table: symbol → [code, length]. */
function huffTable(counts, values) {
  const t = {}; let code = 0, k = 0;
  for (let len = 1; len <= 16; len++) { for (let i = 0; i < counts[len]; i++) { t[values[k++]] = [code, len]; code++; } code <<= 1; }
  return t;
}
const HT = { dcL: huffTable(DC_L_N, DC_L_V), dcC: huffTable(DC_C_N, DC_C_V), acL: huffTable(AC_L_N, AC_L_V), acC: huffTable(AC_C_N, AC_C_V) };

function scaledQuant(base, quality) {
  const q = Math.max(1, Math.min(100, quality));
  const s = q < 50 ? Math.floor(5000 / q) : 200 - q * 2;
  return base.map(v => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
}

// Separable float DCT-II with orthonormal scaling.
const COS = []; for (let u = 0; u < 8; u++) { COS[u] = []; for (let x = 0; x < 8; x++) COS[u][x] = Math.cos(((2 * x + 1) * u * Math.PI) / 16) * (u === 0 ? Math.SQRT1_2 : 1) / 2; }
function fdct(block) {
  const tmp = new Float64Array(64), out = new Float64Array(64);
  for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) { let s = 0; for (let x = 0; x < 8; x++) s += COS[u][x] * block[y * 8 + x]; tmp[y * 8 + u] = s; }
  for (let u = 0; u < 8; u++) for (let v = 0; v < 8; v++) { let s = 0; for (let y = 0; y < 8; y++) s += COS[v][y] * tmp[y * 8 + u]; out[v * 8 + u] = s; }
  return out;
}

class BitWriter {
  constructor() { this.bytes = []; this.acc = 0; this.n = 0; }
  write(code, len) {
    for (let i = len - 1; i >= 0; i--) {
      this.acc = (this.acc << 1) | ((code >> i) & 1); this.n++;
      if (this.n === 8) { this.bytes.push(this.acc); if (this.acc === 0xff) this.bytes.push(0); this.acc = 0; this.n = 0; }
    }
  }
  flush() { if (this.n) this.write((1 << (8 - this.n)) - 1, 8 - this.n); }
}
const magnitude = (v) => { let a = Math.abs(v), n = 0; while (a) { n++; a >>= 1; } return n; };
const bitsOf = (v, n) => (v < 0 ? v + (1 << n) - 1 : v);

function encodeJpeg({ width, height, rgba }, quality = 88) {
  const qY = scaledQuant(YQ, quality), qC = scaledQuant(CQ, quality);
  const bw = new BitWriter();
  const pred = [0, 0, 0];
  const blk = [new Float64Array(64), new Float64Array(64), new Float64Array(64)];
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const px = Math.min(bx + x, width - 1), py = Math.min(by + y, height - 1), o = (py * width + px) * 4;
        const a = rgba[o + 3] / 255;   // flatten transparency onto white
        const r = rgba[o] * a + 255 * (1 - a), g = rgba[o + 1] * a + 255 * (1 - a), b = rgba[o + 2] * a + 255 * (1 - a);
        blk[0][y * 8 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
        blk[1][y * 8 + x] = -0.168736 * r - 0.331264 * g + 0.5 * b;
        blk[2][y * 8 + x] = 0.5 * r - 0.418688 * g - 0.081312 * b;
      }
      for (let c = 0; c < 3; c++) {
        const d = fdct(blk[c]), q = c ? qC : qY, dc = c ? HT.dcC : HT.dcL, ac = c ? HT.acC : HT.acL;
        const z = new Int32Array(64);
        for (let i = 0; i < 64; i++) z[ZZ[i]] = Math.round(d[i] / q[i]);
        const diff = z[0] - pred[c]; pred[c] = z[0];
        const m = magnitude(diff); bw.write(dc[m][0], dc[m][1]); if (m) bw.write(bitsOf(diff, m), m);
        let run = 0;
        for (let i = 1; i < 64; i++) {
          if (z[i] === 0) { run++; continue; }
          while (run > 15) { bw.write(ac[0xf0][0], ac[0xf0][1]); run -= 16; }
          const mm = magnitude(z[i]), sym = (run << 4) | mm;
          bw.write(ac[sym][0], ac[sym][1]); bw.write(bitsOf(z[i], mm), mm); run = 0;
        }
        if (run) bw.write(ac[0][0], ac[0][1]);
      }
    }
  }
  bw.flush();
  const seg = (marker, body) => Buffer.concat([Buffer.from([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255]), Buffer.from(body)]);
  const dqt = (id, q) => [id, ...ZZ.map((_, i) => q[ZZ.indexOf(i)])];
  const dht = (cls, id, counts, values) => [(cls << 4) | id, ...counts.slice(1), ...values];
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    seg(0xdb, [...dqt(0, qY), ...dqt(1, qC)]),
    seg(0xc0, [8, height >> 8, height & 255, width >> 8, width & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
    seg(0xc4, [...dht(0, 0, DC_L_N, DC_L_V), ...dht(1, 0, AC_L_N, AC_L_V), ...dht(0, 1, DC_C_N, DC_C_V), ...dht(1, 1, AC_C_N, AC_C_V)]),
    seg(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]),
    Buffer.from(bw.bytes),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function pngToJpeg(buf, { quality = 88 } = {}) { return encodeJpeg(decodePng(buf), quality); }

module.exports = { pngToJpeg, decodePng, encodeJpeg };
