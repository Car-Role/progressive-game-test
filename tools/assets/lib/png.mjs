/**
 * Minimal, BYTE-STABLE PNG I/O over pngjs.
 *
 * Every write goes through `encodePng`, which pins `deflateLevel: 9`,
 * `deflateStrategy: 3` and `filterType: 0`. That matters more than it looks:
 * `build.mjs --check` compares output bytes against the committed tree, so any
 * encoder nondeterminism (different filter heuristics per run, different zlib
 * strategy) would make `--check` report drift forever on an unchanged repo —
 * a permanently red CI gate that everyone learns to ignore.
 *
 * Images are plain `{ w, h, data: Uint8Array }` in RGBA8, top-left origin.
 */

import fs from 'node:fs';
import path from 'node:path';
import { PNG } from 'pngjs';

/** @typedef {{ w: number, h: number, data: Uint8Array }} Image */

/** @returns {Image} */
export function readPng(file) {
  const png = PNG.sync.read(fs.readFileSync(file));
  // pngjs hands back a Buffer; copy into a detached Uint8Array so callers can
  // mutate freely without aliasing the file buffer.
  const data = new Uint8Array(png.width * png.height * 4);
  data.set(png.data.subarray(0, data.length));
  return { w: png.width, h: png.height, data };
}

/** @returns {Image} */
export function createImage(w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w <= 0 || h <= 0) {
    throw new Error(`createImage: bad size ${w}x${h}`);
  }
  return { w, h, data: new Uint8Array(w * h * 4) };
}

/** @param {Image} img @returns {Buffer} */
export function encodePng(img) {
  const png = new PNG({ width: img.w, height: img.h, colorType: 6, inputHasAlpha: true });
  png.data = Buffer.from(img.data.buffer, img.data.byteOffset, img.data.length);
  return PNG.sync.write(png, {
    colorType: 6,
    inputHasAlpha: true,
    deflateLevel: 9,
    deflateStrategy: 3,
    filterType: 0,
  });
}

/** @param {string} file @param {Image} img */
export function writePng(file, img) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng(img));
}

/** Copy a rectangle of `src` into `dst` at (dx,dy). Straight overwrite, no blending. */
export function blit(dst, src, dx, dy, sx = 0, sy = 0, sw = src.w, sh = src.h) {
  for (let y = 0; y < sh; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dst.h) continue;
    const srow = ((sy + y) * src.w + sx) * 4;
    const trow = (ty * dst.w + dx) * 4;
    for (let x = 0; x < sw; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dst.w) continue;
      const s = srow + x * 4;
      const t = trow + x * 4;
      dst.data[t] = src.data[s];
      dst.data[t + 1] = src.data[s + 1];
      dst.data[t + 2] = src.data[s + 2];
      dst.data[t + 3] = src.data[s + 3];
    }
  }
}

/** @returns {Image} */
export function cropImage(src, x, y, w, h) {
  const out = createImage(w, h);
  blit(out, src, 0, 0, x, y, w, h);
  return out;
}

/**
 * Centre `src` on a transparent canvas of at least `lw`x`lh`.
 *
 * This is what gives inventory icons a stable logical box: only 47 of ~140 item
 * PNGs in the pack are actually 16x16, and a 9x11 potion dropped straight into
 * an atlas makes the slot's contents jump when you swap items. Padding to a
 * common logical size, then recording the trim, keeps Phaser's
 * `spriteSourceSize` meaningful.
 *
 * @returns {Image}
 */
export function padCentered(src, lw, lh) {
  const w = Math.max(lw, src.w);
  const h = Math.max(lh, src.h);
  if (w === src.w && h === src.h) return src;
  const out = createImage(w, h);
  blit(out, src, (w - src.w) >> 1, (h - src.h) >> 1);
  return out;
}

/**
 * Tight bounding box of non-transparent pixels.
 * Fully-transparent input yields a 1x1 box at the origin rather than a zero
 * rect, because a zero-area atlas frame crashes Phaser's frame cutter.
 */
export function trimBounds(img) {
  let minX = img.w;
  let minY = img.h;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < img.h; y++) {
    for (let x = 0; x < img.w; x++) {
      if (img.data[(y * img.w + x) * 4 + 3] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return { x: 0, y: 0, w: 1, h: 1, empty: true };
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, empty: false };
}

/** Byte equality, used by the mirror-column check and by tests. */
export function imagesEqual(a, b) {
  if (a.w !== b.w || a.h !== b.h) return false;
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false;
  return true;
}

/** Horizontal mirror. Used to prove the actor `right` column is redundant. */
export function flipX(src) {
  const out = createImage(src.w, src.h);
  for (let y = 0; y < src.h; y++) {
    for (let x = 0; x < src.w; x++) {
      const s = (y * src.w + x) * 4;
      const t = (y * src.w + (src.w - 1 - x)) * 4;
      out.data[t] = src.data[s];
      out.data[t + 1] = src.data[s + 1];
      out.data[t + 2] = src.data[s + 2];
      out.data[t + 3] = src.data[s + 3];
    }
  }
  return out;
}

export function hexOf(data, i) {
  return (
    data[i].toString(16).padStart(2, '0') +
    data[i + 1].toString(16).padStart(2, '0') +
    data[i + 2].toString(16).padStart(2, '0')
  );
}
