// Lossless PNG recompressor for make.fun png-squeeze-01-run-20261127.
// Reads 1280x720 RGBA screenshots from MAKEFUN_INPUT_DIR/<id>/image.png and
// writes the smallest valid lossless PNG it can to MAKEFUN_OUTPUT_DIR/<id>/.
// Node standard library only. Deterministic: fixed trial order, no clock,
// no randomness, no environment-dependent branching in the output bytes.
import { mkdirSync, readdirSync, readFileSync, writeFileSync, copyFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync, constants } from 'node:zlib';

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// ---------- CRC-32 (PNG, ISO 3309) ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(bytes, start, end) {
  let c = -1;
  for (let i = start; i < end; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

// ---------- PNG writer ----------
function pngOf(chunks) {
  let size = 8;
  for (const [, data] of chunks) size += 12 + data.length;
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  out.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  let at = 8;
  for (const [type, data] of chunks) {
    view.setUint32(at, data.length);
    for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
    out.set(data, at + 8);
    view.setUint32(at + 8 + data.length, crc32(out, at + 4, at + 8 + data.length));
    at += 12 + data.length;
  }
  return out;
}

function ihdrOf(width, height, colourType) {
  const d = new Uint8Array(13);
  const v = new DataView(d.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  d[8] = 8;
  d[9] = colourType;
  return d;
}

// ---------- PNG decoder (to RGBA) ----------
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = p > a ? p - a : a - p;
  const pb = p > b ? p - b : b - p;
  const pc = p > c ? p - c : c - p;
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

function decodePng(bytes) {
  if (bytes.length < 8) throw new Error('short file');
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) if (bytes[i] !== sig[i]) throw new Error('bad signature');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 8;
  let header = null;
  let palette = null;
  let trns = null;
  const idatParts = [];
  let ended = false;
  while (at < bytes.length) {
    if (ended) throw new Error('bytes after IEND');
    const len = view.getUint32(at);
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]);
    if (crc32(bytes, at + 4, at + 8 + len) !== view.getUint32(at + 8 + len)) throw new Error('bad CRC in ' + type);
    const data = bytes.subarray(at + 8, at + 8 + len);
    at += 12 + len;
    if (type === 'IHDR') {
      const dv = new DataView(data.buffer, data.byteOffset, 13);
      header = { width: dv.getUint32(0), height: dv.getUint32(4), depth: data[8], colourType: data[9], interlace: data[12] };
      if (header.depth !== 8 || header.interlace !== 0) throw new Error('unsupported IHDR');
    } else if (type === 'PLTE') {
      palette = data;
    } else if (type === 'tRNS') {
      trns = data;
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      ended = true;
    } else {
      throw new Error('unexpected chunk ' + type);
    }
  }
  if (!header || idatParts.length === 0 || !ended) throw new Error('incomplete PNG');
  const { width, height, colourType } = header;
  const bpp = CHANNELS[colourType];
  if (bpp === undefined) throw new Error('bad colour type');
  const stride = width * bpp;
  const expected = height * (stride + 1);
  const idat = idatParts.length === 1 ? idatParts[0] : Buffer.concat(idatParts);
  const raw = inflateSync(idat, { maxOutputLength: expected + 1 });
  if (raw.length !== expected) throw new Error('bad inflated length');
  const samples = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    if (ft > 4) throw new Error('bad filter type');
    const src = y * (stride + 1) + 1;
    const o = y * stride;
    const p = o - stride;
    if (ft === 0) {
      samples.set(raw.subarray(src, src + stride), o);
    } else if (ft === 1) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (i >= bpp ? samples[o + i - bpp] : 0);
    } else if (ft === 2) {
      for (let i = 0; i < stride; i++) samples[o + i] = raw[src + i] + (y > 0 ? samples[p + i] : 0);
    } else if (ft === 3) {
      for (let i = 0; i < stride; i++) {
        samples[o + i] = raw[src + i] + (((i >= bpp ? samples[o + i - bpp] : 0) + (y > 0 ? samples[p + i] : 0)) >> 1);
      }
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? samples[o + i - bpp] : 0;
        const b = y > 0 ? samples[p + i] : 0;
        const c = y > 0 && i >= bpp ? samples[p + i - bpp] : 0;
        samples[o + i] = raw[src + i] + paeth(a, b, c);
      }
    }
  }
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  if (colourType === 6) {
    rgba.set(samples);
  } else if (colourType === 2) {
    const key = trns === null ? -1 : (trns[1] << 16) | (trns[3] << 8) | trns[5];
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 3, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s + 1];
      rgba[d + 2] = samples[s + 2];
      rgba[d + 3] = ((samples[s] << 16) | (samples[s + 1] << 8) | samples[s + 2]) === key ? 0 : 255;
    }
  } else if (colourType === 0) {
    const key = trns === null ? -1 : trns[1];
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const g = samples[i];
      rgba[d] = g;
      rgba[d + 1] = g;
      rgba[d + 2] = g;
      rgba[d + 3] = g === key ? 0 : 255;
    }
  } else if (colourType === 4) {
    for (let i = 0, s = 0, d = 0; i < n; i++, s += 2, d += 4) {
      rgba[d] = samples[s];
      rgba[d + 1] = samples[s];
      rgba[d + 2] = samples[s];
      rgba[d + 3] = samples[s + 1];
    }
  } else {
    const entries = palette.length / 3;
    for (let i = 0, d = 0; i < n; i++, d += 4) {
      const e = samples[i];
      if (e >= entries) throw new Error('palette index out of range');
      rgba[d] = palette[e * 3];
      rgba[d + 1] = palette[e * 3 + 1];
      rgba[d + 2] = palette[e * 3 + 2];
      rgba[d + 3] = trns !== null && e < trns.length ? trns[e] : 255;
    }
  }
  return { rgba, width, height };
}

// ---------- Analysis ----------
function analyse(rgba) {
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  let opaque = true;
  let grey = true;
  const counts = new Map();
  let many = false;
  for (let i = 0, d = 0; i < n; i++, d += 4) {
    if (rgba[d + 3] !== 255) opaque = false;
    if (rgba[d] !== rgba[d + 1] || rgba[d] !== rgba[d + 2]) grey = false;
    if (!many) {
      const c = u32[i];
      const k = counts.get(c);
      if (k === undefined) {
        if (counts.size === 256) many = true;
        else counts.set(c, 1);
      } else counts.set(c, k + 1);
    }
  }
  let colours = null;
  if (!many) {
    colours = [...counts.entries()].map(([word, count]) => {
      const b = new Uint8Array(Uint32Array.of(word).buffer);
      return { rgba: [b[0], b[1], b[2], b[3]], word, count };
    });
  }
  return { opaque, grey, colours };
}

// Single fully-transparent value usable as a tRNS key, or null.
function transparentKey(rgba, grey) {
  let key = -1;
  for (let d = 0; d < rgba.length; d += 4) {
    const a = rgba[d + 3];
    if (a === 255) continue;
    if (a !== 0) return null;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (key === -1) key = v;
    else if (key !== v) return null;
  }
  if (key === -1) return null;
  for (let d = 0; d < rgba.length; d += 4) {
    if (rgba[d + 3] !== 255) continue;
    const v = grey ? rgba[d] : (rgba[d] << 16) | (rgba[d + 1] << 8) | rgba[d + 2];
    if (v === key) return null;
  }
  return key;
}

function samplesOf(rgba, ct) {
  const n = rgba.length >>> 2;
  if (ct === 6) return rgba;
  const ch = ct === 0 ? 1 : ct === 4 ? 2 : 3;
  const out = new Uint8Array(n * ch);
  for (let i = 0, d = 0, s = 0; i < n; i++, d += 4, s += ch) {
    if (ct === 0) out[s] = rgba[d];
    else if (ct === 4) {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 3];
    } else {
      out[s] = rgba[d];
      out[s + 1] = rgba[d + 1];
      out[s + 2] = rgba[d + 2];
    }
  }
  return out;
}

function paletteForm(rgba, colours, order) {
  const lum = (c) => 299 * c.rgba[0] + 587 * c.rgba[1] + 114 * c.rgba[2];
  const entries = [...colours].sort((x, y) => {
    const ta = x.rgba[3] === 255 ? 1 : 0;
    const tb = y.rgba[3] === 255 ? 1 : 0;
    if (ta !== tb) return ta - tb;
    if (ta === 0 && x.rgba[3] !== y.rgba[3]) return x.rgba[3] - y.rgba[3];
    if (order === 'luminance') return lum(x) - lum(y) || x.word - y.word;
    return y.count - x.count || x.word - y.word;
  });
  const index = new Map(entries.map((c, i) => [c.word, i]));
  const plte = new Uint8Array(entries.length * 3);
  let transparent = 0;
  entries.forEach((c, i) => {
    plte[i * 3] = c.rgba[0];
    plte[i * 3 + 1] = c.rgba[1];
    plte[i * 3 + 2] = c.rgba[2];
    if (c.rgba[3] !== 255) transparent = i + 1;
  });
  const trns = transparent === 0 ? null : Uint8Array.from(entries.slice(0, transparent), (c) => c.rgba[3]);
  const n = rgba.length >>> 2;
  const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, n);
  const indices = new Uint8Array(n);
  for (let i = 0; i < n; i++) indices[i] = index.get(u32[i]);
  return { colourType: 3, bpp: 1, samples: indices, plte, trns };
}

function formsOf(rgba, width, height) {
  const { opaque, grey, colours } = analyse(rgba);
  const forms = [];
  if (colours !== null) {
    forms.push(paletteForm(rgba, colours, 'count'));
    forms.push(paletteForm(rgba, colours, 'luminance'));
    if (!grey) return forms;
  }
  const key = opaque ? null : transparentKey(rgba, grey);
  let ct;
  let trns = null;
  if (grey) {
    ct = opaque || key !== null ? 0 : 4;
    if (key !== null) trns = Uint8Array.of(0, key);
  } else {
    ct = opaque || key !== null ? 2 : 6;
    if (key !== null) trns = Uint8Array.of(0, key >>> 16, 0, (key >>> 8) & 0xff, 0, key & 0xff);
  }
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ct];
  forms.push({ colourType: ct, bpp, samples: samplesOf(rgba, ct), plte: null, trns });
  return forms;
}

// ---------- Filtering ----------
// Per-row minimum signed-sum filter choice (PNG spec section 12.8 heuristic).
function filterMinsum(samples, width, height, bpp) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const t0 = new Uint8Array(stride);
  const t1 = new Uint8Array(stride);
  const t2 = new Uint8Array(stride);
  const t3 = new Uint8Array(stride);
  const t4 = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    let s0 = 0;
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    let s4 = 0;
    for (let i = 0; i < stride; i++) {
      const c = cur[i];
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev === null ? 0 : prev[i];
      const upLeft = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      let v = c;
      t0[i] = v;
      s0 += v < 128 ? v : 256 - v;
      v = (c - left) & 0xff;
      t1[i] = v;
      s1 += v < 128 ? v : 256 - v;
      v = (c - up) & 0xff;
      t2[i] = v;
      s2 += v < 128 ? v : 256 - v;
      v = (c - ((left + up) >> 1)) & 0xff;
      t3[i] = v;
      s3 += v < 128 ? v : 256 - v;
      const p = left + up - upLeft;
      const pa = p > left ? p - left : left - p;
      const pb = p > up ? p - up : up - p;
      const pc = p > upLeft ? p - upLeft : upLeft - p;
      const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      v = (c - pred) & 0xff;
      t4[i] = v;
      s4 += v < 128 ? v : 256 - v;
    }
    let type = 0;
    let best = s0;
    if (s1 < best) { best = s1; type = 1; }
    if (s2 < best) { best = s2; type = 2; }
    if (s3 < best) { best = s3; type = 3; }
    if (s4 < best) { best = s4; type = 4; }
    const at = y * (stride + 1);
    raw[at] = type;
    const src = type === 0 ? t0 : type === 1 ? t1 : type === 2 ? t2 : type === 3 ? t3 : t4;
    raw.set(src, at + 1);
  }
  return raw;
}

// Every row filtered with one fixed filter type.
function filterFixed(samples, width, height, bpp, type) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    const at = y * (stride + 1);
    raw[at] = type;
    const out = raw.subarray(at + 1, at + 1 + stride);
    if (type === 0) {
      out.set(cur);
    } else if (type === 1) {
      for (let i = 0; i < stride; i++) out[i] = cur[i] - (i >= bpp ? cur[i - bpp] : 0);
    } else if (type === 2) {
      for (let i = 0; i < stride; i++) out[i] = cur[i] - (prev === null ? 0 : prev[i]);
    } else if (type === 3) {
      for (let i = 0; i < stride; i++) out[i] = cur[i] - (((i >= bpp ? cur[i - bpp] : 0) + (prev === null ? 0 : prev[i])) >> 1);
    } else {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev === null ? 0 : prev[i];
        const c = prev !== null && i >= bpp ? prev[i - bpp] : 0;
        out[i] = cur[i] - paeth(a, b, c);
      }
    }
  }
  return raw;
}

// Per-row brute-force filter choice: each of the five filters is compressed
// on its own (zlib level 4, dictionary = the 32 KiB written before the row,
// as the scale compressor does) and the smallest is kept. This measures the
// real compressed cost per row instead of guessing it from a heuristic.
function filterBrute(samples, width, height, bpp) {
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  const trials = [];
  for (let t = 0; t < 5; t++) {
    const row = new Uint8Array(stride + 1);
    row[0] = t;
    trials.push(row);
  }
  for (let y = 0; y < height; y++) {
    const cur = samples.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? null : samples.subarray((y - 1) * stride, y * stride);
    for (let i = 0; i < stride; i++) {
      const c = cur[i];
      const left = i >= bpp ? cur[i - bpp] : 0;
      const up = prev === null ? 0 : prev[i];
      const upLeft = prev !== null && i >= bpp ? prev[i - bpp] : 0;
      trials[0][i + 1] = c;
      trials[1][i + 1] = (c - left) & 0xff;
      trials[2][i + 1] = (c - up) & 0xff;
      trials[3][i + 1] = (c - ((left + up) >> 1)) & 0xff;
      const p = left + up - upLeft;
      const pa = p > left ? p - left : left - p;
      const pb = p > up ? p - up : up - p;
      const pc = p > upLeft ? p - upLeft : upLeft - p;
      const pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      trials[4][i + 1] = (c - pred) & 0xff;
    }
    const at = y * (stride + 1);
    const before = raw.subarray(Math.max(0, at - 32768), at);
    const opts = before.length === 0
      ? { level: 4, memLevel: 9 }
      : { level: 4, memLevel: 9, dictionary: before };
    let type = 0;
    let best = Infinity;
    for (let t = 0; t < 5; t++) {
      const cost = deflateSync(trials[t], opts).length;
      if (cost < best) {
        best = cost;
        type = t;
      }
    }
    raw.set(trials[type], at);
  }
  return raw;
}

const chunkBytes = (form) =>
  (form.plte === null ? 0 : 12 + form.plte.length) + (form.trns === null ? 0 : 12 + form.trns.length);

// ---------- Per-image compression ----------
// Screen every form with several whole-image filter strategies (fixed
// None/Sub/Up/Paeth, per-row minimum-sum, per-row brute force). The
// minimum-sum heuristic alone loses to the fixed filters on these
// screenshots: Paeth breaks the exact repeated rows that LZ77 matches, so
// unfiltered data often compresses far smaller than filtered data. Screen
// at zlib level 6, then write the winner at level 9 (default and filtered
// strategies, smallest kept).
function compressImage(rgba, width, height) {
  const forms = formsOf(rgba, width, height);
  let best = null;
  for (const form of forms) {
    const overhead = chunkBytes(form);
    const candidates = [];
    for (const fixed of [0, 1, 2, 4]) {
      candidates.push(filterFixed(form.samples, width, height, form.bpp, fixed));
    }
    candidates.push(filterMinsum(form.samples, width, height, form.bpp));
    candidates.push(filterBrute(form.samples, width, height, form.bpp));
    for (const raw of candidates) {
      const zlib = deflateSync(raw, { level: 6, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY });
      const bytes = zlib.length + overhead;
      if (best === null || bytes < best.bytes) {
        best = { form, raw, bytes };
      }
    }
  }
  const { form, raw } = best;
  let bestZlib = null;
  for (const opts of [
    { level: 9, memLevel: 9, strategy: constants.Z_DEFAULT_STRATEGY },
    { level: 9, memLevel: 9, strategy: constants.Z_FILTERED },
    { level: 9, memLevel: 8, strategy: constants.Z_DEFAULT_STRATEGY },
    { level: 9, memLevel: 9, strategy: constants.Z_HUFFMAN_ONLY },
    { level: 9, memLevel: 9, strategy: constants.Z_RLE },
  ]) {
    const z = deflateSync(raw, opts);
    if (bestZlib === null || z.length < bestZlib.length) bestZlib = z;
  }
  const chunks = [['IHDR', ihdrOf(width, height, form.colourType)]];
  if (form.plte !== null) chunks.push(['PLTE', form.plte]);
  if (form.trns !== null) chunks.push(['tRNS', form.trns]);
  chunks.push(['IDAT', new Uint8Array(bestZlib.buffer, bestZlib.byteOffset, bestZlib.length)]);
  chunks.push(['IEND', new Uint8Array(0)]);
  return pngOf(chunks);
}

// ---------- Main ----------
for (const id of readdirSync(INPUT_DIR).sort()) {
  const inPath = join(INPUT_DIR, id, 'image.png');
  const outDir = join(OUTPUT_DIR, id);
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, 'image.png');
  try {
    if (statSync(inPath).isFile()) {
      const decoded = decodePng(new Uint8Array(readFileSync(inPath)));
      writeFileSync(outPath, compressImage(decoded.rgba, decoded.width, decoded.height));
      continue;
    }
  } catch {
    // Fall through to the verbatim copy: the input PNG is itself a valid,
    // exact answer, so an instance is never left unwritten.
  }
  try {
    copyFileSync(inPath, outPath);
  } catch {
    // No input file for this id: nothing to write.
  }
}
