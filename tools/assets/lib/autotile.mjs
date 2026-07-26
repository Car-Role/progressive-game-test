/**
 * RPG-Maker-A2 autotile -> all 256 neighbour masks, baked.
 *
 * THE IMPORTANT MODULE. The usual approach is a runtime "mask reduction" table
 * that folds 256 neighbour configurations down to the 47 or 48 distinct blob
 * tiles, and that table is historically the single buggiest piece of any
 * autotiler: the diagonal rules are subtle, the off-by-ones are invisible until
 * a player walks past one specific corner, and the bug reproduces only on the
 * map that shipped.
 *
 * So: bake every mask. A 256x256 RGBA sheet is ~4 KB on disk and the runtime
 * lookup becomes `tileIndex = mask`, with no table and nothing to get wrong.
 *
 * MEASURED LAYOUT of a TilesetField block (5x3 tiles, 13 used):
 *
 *      col 0     col 1     col 2   | col 3      col 4
 *   ┌─────────┬─────────┬─────────┼──────────┬──────────┐
 * 0 │ outer TL│  top    │ outer TR│ inner TL │ inner TR │
 *   ├─────────┼─────────┼─────────┼──────────┼──────────┤
 * 1 │  left   │  FILL   │  right  │ inner BL │ inner BR │
 *   ├─────────┼─────────┼─────────┼──────────┴──────────┘
 * 2 │ outer BL│ bottom  │ outer BR│   (unused, transparent)
 *   └─────────┴─────────┴─────────┘
 *
 * Verified by quadrant-diffing each tile against the FILL tile on block 2
 * (grass): (3,0) differs only in its top-left quadrant, (4,0) only top-right,
 * (4,1) only bottom-right — i.e. the 2x2 group at cols 3-4 really is the four
 * concave corners, in reading order.
 *
 * Per-corner rule: a corner is decided by the 3 neighbours that touch it — its
 * two adjacent cardinals and the diagonal between them. The diagonal only counts
 * when BOTH adjacent cardinals match, because a diagonal neighbour you cannot
 * reach around is visually irrelevant.
 */

import { blit, createImage, cropImage } from './png.mjs';

/** Neighbour bits. Tile index in the baked sheet IS this mask. */
export const N = 1;
export const NE = 2;
export const E = 4;
export const SE = 8;
export const S = 16;
export const SW = 32;
export const W = 64;
export const NW = 128;

const TILE = 16;
const HALF = 8;

/** Which block tile supplies each corner quadrant, per 3-neighbour case. */
const CORNERS = [
  // name, quadrant (qx,qy), cardinal A bit, cardinal B bit, diagonal bit,
  // tile for [neither, only-A, only-B, both-without-diag, both-with-diag]
  { q: [0, 0], a: N, b: W, d: NW, tiles: [[0, 0], [0, 1], [1, 0], [3, 0], [1, 1]] },
  { q: [1, 0], a: N, b: E, d: NE, tiles: [[2, 0], [2, 1], [1, 0], [4, 0], [1, 1]] },
  { q: [0, 1], a: S, b: W, d: SW, tiles: [[0, 2], [0, 1], [1, 2], [3, 1], [1, 1]] },
  { q: [1, 1], a: S, b: E, d: SE, tiles: [[2, 2], [2, 1], [1, 2], [4, 1], [1, 1]] },
];

/**
 * Slice one 5x3 A2 block out of a tileset into 8x8 quadrants.
 *
 * @param {{w:number,h:number,data:Uint8Array}} sheet
 * @param {number} blockIndex vertical block index (blocks are stacked)
 * @returns {(img: number[]) => any} quad accessor
 */
function sliceQuads(sheet, blockIndex) {
  const oy = blockIndex * 3 * TILE;
  if (oy + 3 * TILE > sheet.h) {
    throw new Error(`autotile: block ${blockIndex} is past the end of a ${sheet.w}x${sheet.h} sheet`);
  }
  /** @type {Map<string, any>} */
  const cache = new Map();
  return (tx, ty, qx, qy) => {
    const k = `${tx},${ty},${qx},${qy}`;
    let q = cache.get(k);
    if (!q) {
      q = cropImage(sheet, tx * TILE + qx * HALF, oy + ty * TILE + qy * HALF, HALF, HALF);
      cache.set(k, q);
    }
    return q;
  };
}

/**
 * Bake all 256 masks into a 256x256 sheet (16x16 grid of 16x16 tiles) where
 * `tileIndex === mask`.
 *
 * @param {{w:number,h:number,data:Uint8Array}} sheet a 16-aligned tileset
 * @param {number} blockIndex which stacked 5x3 A2 block to use
 * @returns {{w:number,h:number,data:Uint8Array}} exactly 256x256
 */
export function bakeAutotile(sheet, blockIndex) {
  if (sheet.w % TILE !== 0 || sheet.h % TILE !== 0) {
    throw new Error(`autotile: source ${sheet.w}x${sheet.h} is not 16-aligned`);
  }
  if (sheet.w < 5 * TILE) {
    throw new Error(`autotile: source is only ${sheet.w}px wide, need 80 for a 5x3 block`);
  }

  const quad = sliceQuads(sheet, blockIndex);
  const out = createImage(16 * TILE, 16 * TILE);

  for (let mask = 0; mask < 256; mask++) {
    const tx = (mask % 16) * TILE;
    const ty = Math.floor(mask / 16) * TILE;

    for (const corner of CORNERS) {
      const a = (mask & corner.a) !== 0;
      const b = (mask & corner.b) !== 0;
      // A diagonal only counts when you can actually reach around to it.
      const d = a && b && (mask & corner.d) !== 0;

      const which = !a && !b ? 0 : a && !b ? 1 : !a && b ? 2 : d ? 4 : 3;
      const [stx, sty] = corner.tiles[which];
      const [qx, qy] = corner.q;
      blit(out, quad(stx, sty, qx, qy), tx + qx * HALF, ty + qy * HALF);
    }
  }

  if (out.w !== 256 || out.h !== 256) throw new Error('autotile: baked sheet is not 256x256');
  return out;
}

/**
 * The mask a runtime would compute for a cell, given a same-terrain predicate.
 * Exported so a test can round-trip the convention rather than restating it.
 */
export function neighbourMask(same) {
  return (
    (same(0, -1) ? N : 0) |
    (same(1, -1) ? NE : 0) |
    (same(1, 0) ? E : 0) |
    (same(1, 1) ? SE : 0) |
    (same(0, 1) ? S : 0) |
    (same(-1, 1) ? SW : 0) |
    (same(-1, 0) ? W : 0) |
    (same(-1, -1) ? NW : 0)
  );
}
