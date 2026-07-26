/**
 * Shared project model: paths, map-file loading, name validation.
 *
 * build.mjs, report.mjs, credits.mjs and cull.mjs all need the same view of
 * "what does assets-src declare?", and four independent parsers would drift.
 */

import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import JSON5 from 'json5';

const here = path.dirname(url.fileURLToPath(import.meta.url));
export const REPO = path.resolve(here, '../../..');

export const P = {
  repo: REPO,
  assetsSrc: path.join(REPO, 'assets-src'),
  packs: path.join(REPO, 'assets-src', 'packs'),
  vendor: path.join(REPO, 'assets-src', 'vendor'),
  map: path.join(REPO, 'assets-src', 'map'),
  recipes: path.join(REPO, 'assets-src', 'recipes'),
  derived: path.join(REPO, 'assets-src', 'derived'),
  lut: path.join(REPO, 'assets-src', 'derived', 'lut'),
  sources: path.join(REPO, 'assets-src', 'sources.json'),
  publicAssets: path.join(REPO, 'public', 'assets'),
  generated: path.join(REPO, 'src', 'generated'),
  cache: path.join(REPO, '.assets-cache'),
};

export const ATLAS_IDS = ['items', 'icons', 'ui', 'fx', 'actors', 'bosses'];

/** Grid packers for uniform frame sets; shelf packers where sizes vary wildly. */
export const ATLAS_CONFIG = {
  items:  { packer: 'grid',  logical: 16, role: 'inventory and equipment icons' },
  icons:  { packer: 'grid',  logical: 24, role: 'skill-tree nodes, feat badges, weather glyphs' },
  actors: { packer: 'grid',  logical: 16, role: 'player skins, enemies, NPCs' },
  ui:     { packer: 'shelf', logical: 0,  role: 'nine-patch theme, bars, hearts, dialog' },
  fx:     { packer: 'shelf', logical: 0,  role: 'effects, projectiles, animated props, structures, resource nodes' },
  bosses: { packer: 'shelf', logical: 0,  role: 'boss animation strips' },
};

/** Closed domain set. First segment of every sprite frame name. */
export const SPRITE_DOMAINS = [
  'res', 'tool', 'wpn', 'bld', 'item', 'food', 'potion', 'scroll',
  'icon', 'ui', 'fx', 'mon', 'boss', 'npc', 'anim', 'tile',
];

/** Audio lives in AUDIO, not SPRITE_FRAMES, so it gets its own two domains. */
/**
 * `amb` is kept distinct from `sfx` even though both are one-shot files on disk,
 * because the runtime treats them differently: ambience is looped and
 * crossfaded on biome or weather change, while sfx are fire-and-forget. Encoding
 * that in the name means the audio layer can route by prefix instead of
 * maintaining a second list that would drift out of step with this one.
 */
export const AUDIO_DOMAINS = ['sfx', 'music', 'amb'];

export const NAME_RE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

export const BIOMES = ['grass', 'desert', 'winter', 'graveyard', 'fire', 'void'];

export function readJson5(file) {
  return JSON5.parse(fs.readFileSync(file, 'utf8'));
}

export function loadSources() {
  return JSON.parse(fs.readFileSync(P.sources, 'utf8')).sources;
}

/**
 * Load every `assets-src/map/*.map.json5` into one flat, ordered list.
 *
 * Globally unique names are enforced here rather than per-file, because "unique
 * within its own map file" is the useless version of the guarantee — two atlases
 * both claiming `res_wood` is precisely the collision that matters.
 */
export function loadMaps() {
  if (!fs.existsSync(P.map)) throw new Error(`no map directory at ${P.map}`);
  const files = fs.readdirSync(P.map).filter((f) => f.endsWith('.map.json5')).sort();
  if (files.length === 0) throw new Error(`no *.map.json5 files in ${P.map}`);

  /** @type {{name: string, file: string, spec: any}[]} */
  const entries = [];
  const seen = new Map();
  for (const f of files) {
    const doc = readJson5(path.join(P.map, f));
    for (const [name, spec] of Object.entries(doc)) {
      if (name.startsWith('$')) continue;
      if (seen.has(name)) {
        throw new Error(`duplicate frame name "${name}" in ${f} and ${seen.get(name)}`);
      }
      seen.set(name, f);
      entries.push({ name, file: f, spec });
    }
  }
  return { files, entries };
}

export function loadRecipes() {
  const out = {};
  for (const b of BIOMES) {
    const f = path.join(P.recipes, `${b}.biome.json5`);
    if (!fs.existsSync(f)) throw new Error(`missing biome recipe ${f}`);
    out[b] = readJson5(f);
  }
  return out;
}

/**
 * ASSERTION 2 — name regex, legal domain, global uniqueness.
 * Collects every violation before throwing; a build that prints one bad name at
 * a time turns a five-minute fix into twenty round trips.
 */
export function validateNames(names, domains, what) {
  const errs = [];
  const seen = new Set();
  for (const n of names) {
    if (!NAME_RE.test(n)) errs.push(`${what} "${n}": does not match ${NAME_RE}`);
    const domain = n.split('_')[0];
    if (!domains.includes(domain)) {
      errs.push(`${what} "${n}": domain "${domain}" is not in {${domains.join(' ')}}`);
    }
    if (seen.has(n)) errs.push(`${what} "${n}": duplicate`);
    seen.add(n);
  }
  if (errs.length) throw new Error(`name validation failed:\n  ${errs.join('\n  ')}`);
}

/** Resolve a vendor-relative `src` to an absolute path under assets-src/vendor. */
export function vendorPath(src) {
  return path.join(P.vendor, src);
}

/** The same path under assets-src/packs, for cull.mjs. */
export function packPath(src, sources) {
  for (const s of sources) {
    const prefix = s.vendorRoot.replace(/^vendor\//, '') + '/';
    if (src.startsWith(prefix)) {
      return path.join(P.repo, 'assets-src', s.packRoot, src.slice(prefix.length));
    }
  }
  return null;
}

/**
 * ASSERTION 6 — a `src` must live under a declared vendorRoot.
 * Art without a licence declaration must not be able to enter the game, and the
 * only enforceable version of that rule is a build failure.
 */
export function assertLicensed(src, sources) {
  const ok = sources.some((s) => `vendor/${src}`.startsWith(s.vendorRoot + '/'));
  if (!ok) {
    throw new Error(
      `unlicensed source "${src}": no declared vendorRoot in assets-src/sources.json covers it`,
    );
  }
}

export const fmtKb = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;
