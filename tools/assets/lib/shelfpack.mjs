/**
 * Non-uniform shelf ("skyline-lite") packer for frames whose sizes are wildly
 * different: boss idle strips (62x52 .. 82x82), nine-patch bits (8x8 .. 16x16),
 * dialog boxes (300x58), 32x32 trees. A uniform grid would waste 90%+ of the
 * sheet on those.
 *
 * Determinism: the sort key is (height desc, width desc, NAME asc). The name is
 * the final tiebreaker specifically so two frames with identical dimensions can
 * never swap places between runs — which is exactly the class of nondeterminism
 * that makes `--check` flap.
 *
 * 1px transparent gutter between everything, so linear filtering / half-pixel
 * camera offsets cannot bleed a neighbour's pixels into a sprite's edge.
 */

import { blit, createImage, trimBounds } from './png.mjs';

const GUTTER = 1;
const roundUpTo = (n, m) => Math.ceil(n / m) * m;

/**
 * @param {{name: string, img: {w:number,h:number,data:Uint8Array}}[]} inputs
 * @returns {{ image: object, frames: Record<string, object> }}
 */
export function shelfPack(inputs) {
  if (inputs.length === 0) throw new Error('shelfPack: no frames');

  const prepared = inputs.map((f) => ({ name: f.name, img: f.img, trim: trimBounds(f.img) }));
  for (const f of prepared) {
    if (f.trim.w <= 0 || f.trim.h <= 0) throw new Error(`shelfPack: empty frame ${f.name}`);
  }

  prepared.sort((a, b) => {
    if (b.trim.h !== a.trim.h) return b.trim.h - a.trim.h;
    if (b.trim.w !== a.trim.w) return b.trim.w - a.trim.w;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  for (let i = 1; i < prepared.length; i++) {
    if (prepared[i].name === prepared[i - 1].name) {
      throw new Error(`shelfPack: duplicate frame name ${prepared[i].name}`);
    }
  }

  // Sheet width: enough for the widest frame, otherwise ~sqrt of the padded
  // area with slack for shelf waste. Pure function of the input dimensions.
  const area = prepared.reduce((s, f) => s + (f.trim.w + GUTTER) * (f.trim.h + GUTTER), 0);
  const widest = prepared[0].trim.w;
  const maxW = prepared.reduce((m, f) => Math.max(m, f.trim.w), widest);
  const width = roundUpTo(Math.max(maxW + GUTTER * 2, Math.ceil(Math.sqrt(area) * 1.15)), 4);

  let shelfY = GUTTER;
  let shelfH = 0;
  let x = GUTTER;
  /** @type {Record<string, object>} */
  const frames = {};
  /** @type {{f: object, x: number, y: number}[]} */
  const placed = [];

  for (const f of prepared) {
    if (x + f.trim.w + GUTTER > width) {
      shelfY += shelfH + GUTTER;
      shelfH = 0;
      x = GUTTER;
    }
    placed.push({ f, x, y: shelfY });
    x += f.trim.w + GUTTER;
    if (f.trim.h > shelfH) shelfH = f.trim.h;
  }
  const height = roundUpTo(shelfY + shelfH + GUTTER, 4);

  const image = createImage(width, height);
  for (const { f, x: px, y: py } of placed) {
    blit(image, f.img, px, py, f.trim.x, f.trim.y, f.trim.w, f.trim.h);
    frames[f.name] = {
      frame: { x: px, y: py, w: f.trim.w, h: f.trim.h },
      rotated: false,
      trimmed: f.trim.w !== f.img.w || f.trim.h !== f.img.h,
      spriteSourceSize: { x: f.trim.x, y: f.trim.y, w: f.trim.w, h: f.trim.h },
      sourceSize: { w: f.img.w, h: f.img.h },
    };
  }

  return { image, frames };
}
