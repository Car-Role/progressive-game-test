/**
 * sRGB <-> OKLab, plus nearest-colour search.
 *
 * OKLab and not HSL, for two concrete reasons that bit this pack specifically:
 *
 *  1. HSL distance is meaningless near grey. The pack's grey ramp
 *     (141b1b .. b3957f) has almost no saturation, so hue is numerically
 *     unstable and two visually distant greys can sit closer in HSL than a grey
 *     and a brown. Snapping shadow pixels with HSL mis-assigns them constantly.
 *
 *  2. HSL *rotation* would destroy the ramps. Row 4 deliberately drifts hue as
 *     it lightens — 4a5270 slate -> 71ddee cyan -> f2eaf1 near-white. Rotating
 *     hue by a fixed delta flattens that into a boring monochrome gradient.
 *     Remapping by ramp POSITION instead inherits the artist's intentional hue
 *     drift for free, which is the whole trick behind the biome recolours.
 *
 * Reference: Björn Ottosson's OKLab (2020). Perceptual uniformity is what makes
 * plain Euclidean distance in this space a sane "nearest colour" metric.
 */

/** Linearise one sRGB channel (0..255 -> 0..1 linear). */
function srgbToLinear(c) {
  const x = c / 255;
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** @returns {[number, number, number]} L, a, b */
export function srgbToOklab(r, g, b) {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);

  const l = 0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb;
  const m = 0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb;
  const s = 0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return [
    0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  ];
}

/** Squared OKLab distance. Squared because we only ever compare, never report. */
export function oklabDist2(a, b) {
  const dl = a[0] - b[0];
  const da = a[1] - b[1];
  const db = a[2] - b[2];
  return dl * dl + da * da + db * db;
}

/**
 * Index of the nearest entry in `labs`.
 * Ties break toward the LOWER index so the result never depends on array
 * iteration luck — two identical palette entries must always snap the same way.
 */
export function nearestLab(lab, labs) {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < labs.length; i++) {
    const d = oklabDist2(lab, labs[i]);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export const rgbToHex = (r, g, b) =>
  r.toString(16).padStart(2, '0') + g.toString(16).padStart(2, '0') + b.toString(16).padStart(2, '0');
