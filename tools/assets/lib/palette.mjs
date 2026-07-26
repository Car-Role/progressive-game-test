/**
 * Palette.png -> hue ramps -> biome recolour LUTs.
 *
 * MEASURED FACT (re-verified by `parsePalette`, which asserts it): the pack's
 * Palette.png is **10x9 PIXELS**, one pixel per colour, NOT a grid of 16x16
 * swatches. Padding cells are fully transparent (alpha 0), not #000000 — R8's
 * first entry is 141b1b, a near-black that a "black means padding" rule would
 * silently eat. 53 non-transparent colours, one hue ramp per row, dark -> light,
 * ramp lengths 3..10.
 *
 * Recolouring works in ramp space, never in colour space:
 *
 *   snap(pixel) -> (ramp i, position p)
 *   remap       -> (ramp j, position round(p / (len_i - 1) * (len_j - 1)) + shift)
 *
 * The position is NORMALISED because ramps differ in length: R3 (red/pink) has
 * 3 entries and R0 (sand/skin) has 10, so a raw index copy would collapse a
 * 10-step gradient into its first three steps and posterise every skin tone.
 */

import fs from 'node:fs';
import { readPng } from './png.mjs';
import { hexToRgb, nearestLab, rgbToHex, srgbToOklab } from './oklab.mjs';

/** Ramp lengths we expect from the shipped Palette.png. Guards a silent swap. */
export const EXPECTED_RAMP_LENGTHS = [10, 8, 4, 3, 8, 4, 5, 4, 7];
export const EXPECTED_COLOR_COUNT = 53;

/**
 * @returns {{
 *   ramps: {hex: string, rgb: number[], lab: number[], ramp: number, pos: number}[][],
 *   colors: {hex: string, rgb: number[], lab: number[], ramp: number, pos: number}[],
 *   labs: number[][],
 *   byHex: Map<string, {ramp: number, pos: number}>,
 * }}
 */
export function parsePalette(file) {
  const img = readPng(file);
  if (img.w !== 10 || img.h !== 9) {
    throw new Error(
      `palette: expected the 10x9 pixel Palette.png, got ${img.w}x${img.h}. ` +
        'If upstream changed the layout, update EXPECTED_* and re-review every biome LUT.',
    );
  }

  /** @type {any[][]} */
  const ramps = [];
  /** @type {any[]} */
  const colors = [];
  for (let y = 0; y < img.h; y++) {
    /** @type {any[]} */
    const ramp = [];
    for (let x = 0; x < img.w; x++) {
      const i = (y * img.w + x) * 4;
      if (img.data[i + 3] === 0) continue; // padding is transparent, not black
      const rgb = [img.data[i], img.data[i + 1], img.data[i + 2]];
      const entry = {
        hex: rgbToHex(rgb[0], rgb[1], rgb[2]),
        rgb,
        lab: srgbToOklab(rgb[0], rgb[1], rgb[2]),
        ramp: y,
        pos: ramp.length,
      };
      ramp.push(entry);
      colors.push(entry);
    }
    ramps.push(ramp);
  }

  const lens = ramps.map((r) => r.length);
  if (lens.join(',') !== EXPECTED_RAMP_LENGTHS.join(',')) {
    throw new Error(`palette: ramp lengths ${lens.join(',')} != expected ${EXPECTED_RAMP_LENGTHS.join(',')}`);
  }
  if (colors.length !== EXPECTED_COLOR_COUNT) {
    throw new Error(`palette: ${colors.length} colours, expected ${EXPECTED_COLOR_COUNT}`);
  }

  const byHex = new Map();
  for (const c of colors) if (!byHex.has(c.hex)) byHex.set(c.hex, { ramp: c.ramp, pos: c.pos });

  return { ramps, colors, labs: colors.map((c) => c.lab), byHex };
}

/** Exact hit if the colour is in-palette, else nearest in OKLab. */
export function snap(pal, r, g, b) {
  const hex = rgbToHex(r, g, b);
  const exact = pal.byHex.get(hex);
  if (exact) return exact;
  const c = pal.colors[nearestLab(srgbToOklab(r, g, b), pal.labs)];
  return { ramp: c.ramp, pos: c.pos };
}

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

/** Normalised position remap. The single formula every recolour goes through. */
export function remapPos(pal, fromRamp, pos, toRamp, shift) {
  const fromLen = pal.ramps[fromRamp].length;
  const toLen = pal.ramps[toRamp].length;
  const norm = fromLen <= 1 ? 0 : pos / (fromLen - 1);
  return clamp(Math.round(norm * (toLen - 1)) + shift, 0, toLen - 1);
}

/**
 * Build a hex->hex LUT covering all 53 palette colours.
 *
 * @param {object} pal
 * @param {{map?: Record<string, string>, lightnessBias?: number, force?: Record<string,string>}} recipe
 *   `map` keys are `R<n>`, values `R<m>` with an optional signed shift:
 *   `"R5": "R4+3"` = "every green becomes a blue three steps lighter".
 *   `force` is applied last and wins outright.
 * @returns {Record<string, string>}
 */
export function buildLut(pal, recipe) {
  /** @type {Record<string, {to: number, shift: number}>} */
  const rules = {};
  for (const [from, spec] of Object.entries(recipe.map ?? {})) {
    const mf = /^R([0-8])$/.exec(from);
    const ms = /^R([0-8])([+-]\d+)?$/.exec(spec);
    if (!mf || !ms) throw new Error(`biome recipe: bad rule ${from} -> ${spec}`);
    rules[mf[1]] = { to: Number(ms[1]), shift: ms[2] ? Number(ms[2]) : 0 };
  }
  const bias = recipe.lightnessBias ?? 0;

  /** @type {Record<string, string>} */
  const lut = {};
  for (const c of pal.colors) {
    const rule = rules[String(c.ramp)];
    const toRamp = rule ? rule.to : c.ramp;
    const shift = (rule ? rule.shift : 0) + bias;
    const pos = remapPos(pal, c.ramp, c.pos, toRamp, shift);
    lut[c.hex] = pal.ramps[toRamp][pos].hex;
  }
  for (const [from, to] of Object.entries(recipe.force ?? {})) {
    lut[from.replace('#', '').toLowerCase()] = to.replace('#', '').toLowerCase();
  }
  return lut;
}

/**
 * A "tint" LUT: collapse everything onto the ramp that owns `targetHex`,
 * keeping normalised position, with the target sitting at the ramp's midpoint.
 *
 * This is how one pickaxe silhouette becomes ten tool tiers without ten hand-
 * drawn sprites, and because it lands on real palette entries the result still
 * belongs to the pack's colour world instead of looking like a Photoshop
 * hue/saturation slider was dragged over it.
 */
export function buildTintLut(pal, targetHex) {
  const [r, g, b] = hexToRgb(targetHex);
  const t = snap(pal, r, g, b);
  const toLen = pal.ramps[t.ramp].length;
  const shift = t.pos - Math.round((toLen - 1) / 2);

  /** @type {Record<string, string>} */
  const lut = {};
  for (const c of pal.colors) {
    const pos = remapPos(pal, c.ramp, c.pos, t.ramp, shift);
    lut[c.hex] = pal.ramps[t.ramp][pos].hex;
  }
  return lut;
}

/**
 * Apply a hex->hex LUT to an image.
 *
 * Out-of-palette pixels are SNAPPED first (TilesetNature alone carries ~35
 * off-palette colours), so a recolour never leaves stray original-hue pixels
 * behind. Fully transparent pixels are left alone; partial alpha is preserved.
 * Returns a new image and the set of colours it had to snap, which
 * `<biome>.overrides.json5` exists to correct by hand.
 */
export function applyLut(pal, img, lut) {
  const out = { w: img.w, h: img.h, data: new Uint8Array(img.data) };
  /** @type {Map<string, number>} */
  const snapped = new Map();
  /** @type {Map<string, string>} */
  const memo = new Map();

  for (let i = 0; i < out.data.length; i += 4) {
    if (out.data[i + 3] === 0) continue;
    const hex = rgbToHex(out.data[i], out.data[i + 1], out.data[i + 2]);
    let dst = memo.get(hex);
    if (dst === undefined) {
      if (Object.hasOwn(lut, hex)) {
        dst = lut[hex];
      } else {
        const s = snap(pal, out.data[i], out.data[i + 1], out.data[i + 2]);
        const nearestHex = pal.ramps[s.ramp][s.pos].hex;
        dst = Object.hasOwn(lut, nearestHex) ? lut[nearestHex] : nearestHex;
        snapped.set(hex, (snapped.get(hex) ?? 0) + 1);
      }
      memo.set(hex, dst);
    }
    out.data[i] = parseInt(dst.slice(0, 2), 16);
    out.data[i + 1] = parseInt(dst.slice(2, 4), 16);
    out.data[i + 2] = parseInt(dst.slice(4, 6), 16);
  }
  return { image: out, snapped };
}
