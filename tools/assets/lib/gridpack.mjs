/**
 * Uniform-cell atlas packer.
 *
 * Why not a MaxRects/skyline packer for the bulk of the frames: MaxRects sorts
 * by area, so adding ONE sprite reshuffles the whole sheet and every subsequent
 * `git diff` on the atlas PNG is a full binary rewrite. Worse, it breaks the
 * `--check` idempotency contract for anyone who regenerates on a slightly
 * different input set.
 *
 * Here placement is a pure function of (sorted frame-name list, cell size):
 *
 *   index  = position of the name in the ASCII-sorted name list
 *   cell   = (index % cols, floor(index / cols))
 *
 * So editing a sprite's PIXELS moves nothing, and adding a frame shifts only
 * the alphabetically-later frames. `cols = ceil(sqrt(n))` rounded up to a
 * multiple of 4 keeps the sheet near-square and the row stride GPU-friendly.
 */

import { blit, createImage, trimBounds } from './png.mjs';

const roundUpTo = (n, m) => Math.ceil(n / m) * m;

/**
 * @param {{name: string, img: {w:number,h:number,data:Uint8Array}}[]} inputs
 *   `img` is the frame at its LOGICAL size (already padded by the loader), so
 *   `img.w`/`img.h` become `sourceSize` and the trim is measured against them.
 * @returns {{ image: {w:number,h:number,data:Uint8Array}, frames: Record<string, object>, cell: {w:number,h:number}, cols: number, rows: number }}
 */
export function gridPack(inputs) {
  if (inputs.length === 0) throw new Error('gridPack: no frames');

  const sorted = [...inputs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i].name === sorted[i - 1].name) {
      throw new Error(`gridPack: duplicate frame name ${sorted[i].name}`);
    }
  }

  // Trim first: the cell only has to hold the largest *visible* content, which
  // is usually a couple of pixels smaller than the logical box.
  const prepared = sorted.map((f) => {
    const t = trimBounds(f.img);
    return { name: f.name, img: f.img, trim: t };
  });

  const cellW = prepared.reduce((m, f) => Math.max(m, f.trim.w), 1);
  const cellH = prepared.reduce((m, f) => Math.max(m, f.trim.h), 1);

  const cols = roundUpTo(Math.ceil(Math.sqrt(prepared.length)), 4);
  const rows = Math.ceil(prepared.length / cols);

  const image = createImage(cols * cellW, rows * cellH);
  /** @type {Record<string, object>} */
  const frames = {};

  prepared.forEach((f, i) => {
    const cx = (i % cols) * cellW;
    const cy = Math.floor(i / cols) * cellH;
    // Centre the trimmed content in its cell. Purely cosmetic for correctness
    // (the frame rect is exact) but it makes the sheet readable by eye, which
    // is how you spot a sheared sprite in five seconds instead of at playtest.
    const ox = (cellW - f.trim.w) >> 1;
    const oy = (cellH - f.trim.h) >> 1;
    blit(image, f.img, cx + ox, cy + oy, f.trim.x, f.trim.y, f.trim.w, f.trim.h);

    frames[f.name] = {
      frame: { x: cx + ox, y: cy + oy, w: f.trim.w, h: f.trim.h },
      rotated: false,
      trimmed: f.trim.w !== f.img.w || f.trim.h !== f.img.h,
      spriteSourceSize: { x: f.trim.x, y: f.trim.y, w: f.trim.w, h: f.trim.h },
      sourceSize: { w: f.img.w, h: f.img.h },
    };
  });

  return { image, frames, cell: { w: cellW, h: cellH }, cols, rows };
}
