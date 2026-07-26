#!/usr/bin/env node
/**
 * Build-time asset pipeline. Orchestrator.
 *
 *   node tools/assets/build.mjs            build into public/assets + src/generated
 *   node tools/assets/build.mjs --check    build into a temp dir and DIFF; non-zero
 *                                          exit on any drift (the CI gate)
 *   node tools/assets/build.mjs --force    ignore the cache; regenerate LUTs
 *
 * `--check` builds into a scratch tree and compares bytes rather than re-deriving
 * hashes, because the thing we actually care about is "would a fresh build change
 * a committed file?" — and the only honest way to answer that is to produce the
 * bytes and compare them.
 *
 * Hard-fail assertions, all of them, numbered as in the brief:
 *   1. every `src` in every map file exists (prints EVERY missing path)
 *   2. every emitted name matches the regex, uses a legal domain, is unique
 *   3. W%16===0 && H%16===0 for every sliced tileset
 *   4. imageWidth === fw*frames  (dirGrid: w===fw*dirs && h===fh*frames)
 *   5. every baked tileset PNG is exactly 256x256
 *   6. every used file sits under a declared vendorRoot in sources.json
 *   7. boot-preload total (atlases + sfx, music excluded) < 3 MB
 */

import fs from 'node:fs';
import path from 'node:path';
import { Cache, PIPELINE_VERSION, taskKey } from './lib/cache.mjs';
import { bakeAutotile } from './lib/autotile.mjs';
import { assertFfmpeg, copyMusic, encodeMusic, encodeSfx, slugify, AUDIO_NAME_RE } from './lib/audio.mjs';
import { gridPack } from './lib/gridpack.mjs';
import { shelfPack } from './lib/shelfpack.mjs';
import { assetsGenTs, atlasJson, stableJson } from './lib/manifest.mjs';
import { applyLut, buildLut, buildTintLut, parsePalette } from './lib/palette.mjs';
import { cropImage, encodePng, imagesEqual, flipX, padCentered, readPng } from './lib/png.mjs';
import {
  ATLAS_CONFIG, ATLAS_IDS, AUDIO_DOMAINS, BIOMES, P, SPRITE_DOMAINS,
  assertLicensed, fmtKb, loadMaps, loadRecipes, loadSources, readJson5, validateNames, vendorPath,
} from './lib/project.mjs';

const BOOT_BUDGET_BYTES = 3 * 1024 * 1024;
const DIR_NAMES = ['down', 'up', 'left', 'right'];

const argv = process.argv.slice(2);
const CHECK = argv.includes('--check');
const FORCE = argv.includes('--force');

const log = (...a) => console.log(...a);
const warnings = [];
const notes = [];

// ---------------------------------------------------------------------------
// Output roots
// ---------------------------------------------------------------------------
const OUT = CHECK ? path.join(P.cache, 'check', 'assets') : P.publicAssets;
const GEN = CHECK ? path.join(P.cache, 'check', 'generated') : P.generated;

function resetDir(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
}

// ---------------------------------------------------------------------------
// LUTs — computed, then BYTE-ASSERTED against the committed file
// ---------------------------------------------------------------------------
/**
 * The committed LUT is the contract. If Palette.png is ever swapped, or the
 * remap maths is "improved", the recomputed table stops matching and the build
 * stops with a printed diff — so nobody can silently re-skin four biomes with a
 * one-line change nobody reviewed.
 *
 * Hand-authored `<biome>.overrides.json5` is applied AFTER the computed table and
 * is never regenerated. That file is where a human fixes the three-to-five
 * colours the algorithm gets wrong per biome, which it WILL, because
 * TilesetNature alone carries ~35 off-palette colours the ramps never saw.
 */
function resolveLuts(pal, recipes) {
  const luts = {};
  const overridesUsed = {};
  fs.mkdirSync(P.lut, { recursive: true });

  for (const biome of BIOMES) {
    const computed = buildLut(pal, recipes[biome]);
    const file = path.join(P.lut, `${biome}.lut.json`);
    const wanted = stableJson(computed);

    if (!fs.existsSync(file) || FORCE) {
      fs.writeFileSync(file, wanted);
      notes.push(`LUT ${biome}: ${fs.existsSync(file) ? 'regenerated' : 'created'} ${path.relative(P.repo, file)}`);
    } else {
      const actual = fs.readFileSync(file, 'utf8');
      if (actual !== wanted) {
        const a = JSON.parse(actual);
        const diff = Object.keys(computed)
          .filter((k) => a[k] !== computed[k])
          .map((k) => `    ${k}: committed ${a[k] ?? '(absent)'} != computed ${computed[k]}`);
        for (const k of Object.keys(a)) {
          if (!Object.hasOwn(computed, k)) diff.push(`    ${k}: committed ${a[k]} != computed (absent)`);
        }
        throw new Error(
          `LUT drift for biome "${biome}" — ${path.relative(P.repo, file)} does not match the recomputed table:\n` +
            diff.join('\n') +
            '\n  Either Palette.png changed or the recipe/maths changed. Review, then rerun with --force.',
        );
      }
    }

    const ovFile = path.join(P.recipes, `${biome}.overrides.json5`);
    const overrides = fs.existsSync(ovFile) ? readJson5(ovFile) : {};
    const merged = { ...computed };
    for (const [from, to] of Object.entries(overrides)) {
      merged[from.replace('#', '').toLowerCase()] = String(to).replace('#', '').toLowerCase();
    }
    if (Object.keys(overrides).length) overridesUsed[biome] = Object.keys(overrides);
    luts[biome] = merged;
  }
  return { luts, overridesUsed };
}

// ---------------------------------------------------------------------------
// Source loading with recolour, memoised per (src, rect, tint/lut)
// ---------------------------------------------------------------------------
const rawCache = new Map();
function loadRaw(src) {
  let img = rawCache.get(src);
  if (!img) {
    img = readPng(vendorPath(src));
    rawCache.set(src, img);
  }
  return img;
}

const snapReport = new Map();
const recolourCache = new Map();

function loadSourceImage(spec, pal, luts) {
  const key = JSON.stringify([spec.src, spec.rect ?? null, spec.tint ?? null, spec.lut ?? null]);
  const hit = recolourCache.get(key);
  if (hit) return hit;

  let img = loadRaw(spec.src);
  if (spec.rect) {
    const r = spec.rect;
    if (r.x + r.w > img.w || r.y + r.h > img.h) {
      throw new Error(
        `rect {x:${r.x},y:${r.y},w:${r.w},h:${r.h}} is outside ${spec.src} (${img.w}x${img.h})`,
      );
    }
    img = cropImage(img, r.x, r.y, r.w, r.h);
  }

  let origin = 'pack';
  if (spec.lut) {
    if (!Object.hasOwn(luts, spec.lut)) throw new Error(`unknown lut "${spec.lut}"`);
    const res = applyLut(pal, img, luts[spec.lut]);
    img = res.image;
    origin = 'derived';
    for (const [hex, n] of res.snapped) snapReport.set(hex, (snapReport.get(hex) ?? 0) + n);
  } else if (spec.tint) {
    const res = applyLut(pal, img, buildTintLut(pal, spec.tint));
    img = res.image;
    origin = 'derived';
    for (const [hex, n] of res.snapped) snapReport.set(hex, (snapReport.get(hex) ?? 0) + n);
  }

  const out = { img, origin };
  recolourCache.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------
// Slicing
// ---------------------------------------------------------------------------
/**
 * Turn one map entry into atlas frames.
 *
 * ASSERTION 4 lives here, and it is the one that earns its keep: boss frame width
 * is NOT derivable from height. `Boss/GiantSlime/Idle.png` is 310x52 — five frames
 * of SIXTY-TWO pixels, not 52. `SquidGreen` is 304x79 with 76px frames. A wrong
 * `fw` does not crash; it silently SHEARS the sprite, every frame sliding a few
 * pixels further off, and you find out at playtest. Checking
 * `imageWidth === fw * frames` at build time turns that into a one-line error.
 */
function sliceEntry(name, spec, img) {
  /** @type {{name: string, img: object}[]} */
  const frames = [];
  let anim = null;

  if (spec.grid) {
    const { fw, fh, dirs, frames: nf } = spec.grid;
    if (img.w !== fw * dirs || img.h !== fh * nf) {
      throw new Error(
        `[assert 4] ${name}: grid declares ${dirs} dirs x ${nf} frames at ${fw}x${fh} ` +
          `=> expected ${fw * dirs}x${fh * nf}, source is ${img.w}x${img.h} (${spec.src})`,
      );
    }

    // Re-prove the mirror claim per sheet rather than trusting the map comment.
    let mirrorRight = dirs === 4;
    if (mirrorRight) {
      for (let f = 0; f < nf && mirrorRight; f++) {
        const left = cropImage(img, 2 * fw, f * fh, fw, fh);
        const right = cropImage(img, 3 * fw, f * fh, fw, fh);
        if (!imagesEqual(flipX(left), right)) mirrorRight = false;
      }
    }
    const useDirs = mirrorRight ? 3 : dirs;

    for (let d = 0; d < useDirs; d++) {
      for (let f = 0; f < nf; f++) {
        frames.push({ name: `${name}_${DIR_NAMES[d]}${f}`, img: cropImage(img, d * fw, f * fh, fw, fh) });
      }
    }
    frames.push({ name, img: cropImage(img, 0, 0, fw, fh) });

    if (spec.actor && spec.clip) {
      const byDir = {};
      for (let d = 0; d < useDirs; d++) {
        byDir[DIR_NAMES[d]] = Array.from({ length: nf }, (_, f) => `${name}_${DIR_NAMES[d]}${f}`);
      }
      anim = { layout: 'dirGrid', fps: spec.fps ?? 8, mirrorRight, frames: byDir };
    }
    return { frames, anim, mirrorRight };
  }

  if (spec.strip) {
    const { fw, fh, frames: nf } = spec.strip;
    if (img.w !== fw * nf) {
      throw new Error(
        `[assert 4] ${name}: strip declares ${nf} frames of ${fw}px => expected width ${fw * nf}, ` +
          `source is ${img.w}px (${spec.src}). Frame width is NOT derivable from height.`,
      );
    }
    if (img.h !== fh) {
      throw new Error(
        `[assert 4] ${name}: strip declares fh=${fh} but source height is ${img.h} (${spec.src})`,
      );
    }
    for (let f = 0; f < nf; f++) {
      frames.push({ name: `${name}_${f}`, img: cropImage(img, f * fw, 0, fw, fh) });
    }
    frames.push({ name, img: cropImage(img, 0, 0, fw, fh) });

    if (spec.actor && spec.clip) {
      anim = {
        layout: 'strip',
        fps: spec.fps ?? 8,
        mirrorRight: false,
        frames: { all: Array.from({ length: nf }, (_, f) => `${name}_${f}`) },
      };
    }
    return { frames, anim, mirrorRight: false };
  }

  frames.push({ name, img });
  return { frames, anim: null, mirrorRight: false };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  const t0 = Date.now();
  log(`asset pipeline v${PIPELINE_VERSION}${CHECK ? ' [--check]' : ''}${FORCE ? ' [--force]' : ''}`);

  const sources = loadSources();
  const { files: mapFiles, entries } = loadMaps();
  const recipes = loadRecipes();

  if (!fs.existsSync(P.vendor)) {
    throw new Error(
      `assets-src/vendor/ is missing. Run \`node tools/assets/cull.mjs\` first — the build reads ` +
        `the committed vendor subset, not assets-src/packs/.`,
    );
  }

  log(`  maps: ${mapFiles.join(', ')}`);

  // --- ASSERTION 1: every declared src exists. Print EVERY missing path. -----
  const missing = [];
  const usedFiles = new Set();
  for (const { name, spec } of entries) {
    for (const src of collectSrcs(spec)) {
      assertLicensed(src, sources); // ASSERTION 6
      usedFiles.add(src);
      if (!fs.existsSync(vendorPath(src))) missing.push(`  ${name}: ${src}`);
    }
  }
  if (missing.length) {
    throw new Error(`[assert 1] ${missing.length} declared source(s) do not exist:\n${missing.join('\n')}`);
  }

  const pal = parsePalette(vendorPath('ninja-adventure/Palette.png'));
  log(`  palette: ${pal.colors.length} colours in ${pal.ramps.length} ramps [${pal.ramps.map((r) => r.length).join(' ')}]`);

  const { luts, overridesUsed } = resolveLuts(pal, recipes);

  // --- Build frames ---------------------------------------------------------
  /** @type {Record<string, {name: string, img: object}[]>} */
  const byAtlas = {};
  /** @type {Record<string, {atlas: string|null, origin: string}>} */
  const spriteFrames = {};
  /** @type {Record<string, Record<string, object>>} */
  const anims = {};
  const coverage = { pack: 0, derived: 0, procedural: 0 };
  /** @type {Record<string, {referenced: number, pack: number, derived: number, procedural: number}>} */
  const byDomain = {};

  const bump = (name, origin) => {
    const d = name.split('_')[0];
    byDomain[d] ??= { referenced: 0, pack: 0, derived: 0, procedural: 0 };
    byDomain[d].referenced++;
    byDomain[d][origin]++;
    coverage[origin]++;
  };

  for (const { name, spec } of entries) {
    if (spec.proc) {
      spriteFrames[name] = { atlas: null, origin: 'procedural' };
      bump(name, 'procedural');
      continue;
    }
    if (spec.autotile) continue; // consumed by the tileset baker, not an atlas frame
    // Audio is a sibling output stream, not a sprite: it is emitted by
    // buildAudio() into public/assets/audio and surfaces as AUDIO, not
    // SPRITE_FRAMES. Skipping here rather than filtering upstream keeps a single
    // ordered pass over the maps, so an entry can never be silently dropped by
    // belonging to neither list.
    if (spec.kind === 'sfx' || spec.kind === 'music') continue;
    if (!spec.src) throw new Error(`${name}: entry has neither "src", "proc" nor "autotile"`);

    const atlas = spec.atlas;
    if (!ATLAS_IDS.includes(atlas)) {
      throw new Error(`${name}: atlas "${atlas}" is not one of {${ATLAS_IDS.join(' ')}}`);
    }

    const { img, origin } = loadSourceImage(spec, pal, luts);
    const { frames, anim } = sliceEntry(name, spec, img);

    const cfg = ATLAS_CONFIG[atlas];
    byAtlas[atlas] ??= [];
    for (const f of frames) {
      byAtlas[atlas].push({
        name: f.name,
        img: cfg.logical ? padCentered(f.img, cfg.logical, cfg.logical) : f.img,
      });
      spriteFrames[f.name] = { atlas, origin };
      bump(f.name, origin);
    }

    if (anim) {
      anims[spec.actor] ??= {};
      anims[spec.actor][spec.clip] = anim;
    }
  }

  // --- ASSERTION 2: names ---------------------------------------------------
  validateNames(Object.keys(spriteFrames), SPRITE_DOMAINS, 'sprite');

  // --- Pack and write atlases ---------------------------------------------
  resetDir(OUT);
  const atlases = {};
  let atlasBytes = 0;
  for (const id of ATLAS_IDS) {
    const inputs = byAtlas[id];
    if (!inputs || inputs.length === 0) {
      warnings.push(`atlas "${id}" has no frames declared yet — skipped`);
      continue;
    }
    const packed = ATLAS_CONFIG[id].packer === 'grid' ? gridPack(inputs) : shelfPack(inputs);
    const pngRel = `atlas/${id}.png`;
    const jsonRel = `atlas/${id}.json`;
    const pngBuf = encodePng(packed.image);
    const jsonBuf = Buffer.from(atlasJson(id, packed.frames, packed.image, `${id}.png`), 'utf8');
    writeOut(pngRel, pngBuf);
    writeOut(jsonRel, jsonBuf);
    atlasBytes += pngBuf.length + jsonBuf.length;
    atlases[id] = {
      png: `assets/${pngRel}`,
      json: `assets/${jsonRel}`,
      frameCount: Object.keys(packed.frames).length,
    };
    log(
      `  atlas ${id.padEnd(7)} ${String(Object.keys(packed.frames).length).padStart(4)} frames  ` +
        `${packed.image.w}x${packed.image.h}  ${fmtKb(pngBuf.length)}`,
    );
  }

  // --- Baked biome tilesets ------------------------------------------------
  const tilesets = buildTilesets(entries, recipes, pal, luts);

  // --- Audio ---------------------------------------------------------------
  const { audio, sfxBytes } = buildAudio(entries);

  // --- ASSERTION 7: boot-preload budget -----------------------------------
  const bootBytes = atlasBytes + sfxBytes;
  if (bootBytes >= BOOT_BUDGET_BYTES) {
    throw new Error(
      `[assert 7] boot-preload is ${fmtKb(bootBytes)} (atlases ${fmtKb(atlasBytes)} + sfx ` +
        `${fmtKb(sfxBytes)}), over the ${fmtKb(BOOT_BUDGET_BYTES)} budget. Music is excluded ` +
        `because it streams; drop atlas frames or sounds, do not raise the budget.`,
    );
  }

  // --- Emit manifest + generated TS ---------------------------------------
  const model = {
    spriteFrames,
    audio,
    atlases,
    tilesets,
    anims,
    coverage,
  };
  writeOut('manifest.json', Buffer.from(stableJson({
    pipelineVersion: PIPELINE_VERSION,
    atlases,
    tilesets,
    audio,
    sprites: spriteFrames,
    coverage,
    byDomain,
    bootPreloadBytes: bootBytes,
  }), 'utf8'));

  fs.mkdirSync(GEN, { recursive: true });
  const genBuf = Buffer.from(assetsGenTs(model), 'utf8');
  fs.writeFileSync(path.join(GEN, 'assets.gen.ts'), genBuf);

  // --- Report --------------------------------------------------------------
  for (const n of notes) log(`  note: ${n}`);
  for (const w of warnings) log(`  warn: ${w}`);
  if (Object.keys(overridesUsed).length) {
    for (const [b, keys] of Object.entries(overridesUsed)) {
      log(`  overrides ${b}: ${keys.join(' ')}`);
    }
  }
  if (snapReport.size) {
    const top = [...snapReport.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
    log(`  off-palette colours snapped during recolour: ${snapReport.size} distinct ` +
        `(top: ${top.map(([h, n]) => `${h}x${n}`).join(' ')})`);
  }
  log(
    `  coverage: pack ${coverage.pack}  derived ${coverage.derived}  procedural ` +
      `${coverage.procedural}  (real art ${pct(coverage)}%)`,
  );
  log(`  boot preload: ${fmtKb(bootBytes)} / ${fmtKb(BOOT_BUDGET_BYTES)}`);

  if (CHECK) {
    const drift = diffTrees();
    if (drift.length) {
      console.error(`\nDRIFT — ${drift.length} file(s) differ from the committed tree:`);
      for (const d of drift) console.error(`  ${d}`);
      console.error('\nRun `npm run assets:build` and commit the result.');
      process.exit(1);
    }
    log(`  check: no drift (${Date.now() - t0} ms)`);
  } else {
    log(`  done in ${Date.now() - t0} ms`);
  }
}

const pct = (c) => {
  const total = c.pack + c.derived + c.procedural;
  return total === 0 ? '0.0' : (((c.pack + c.derived) / total) * 100).toFixed(1);
};

function collectSrcs(spec) {
  const out = [];
  if (spec.src) out.push(spec.src);
  return out;
}

function writeOut(rel, buf) {
  const abs = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, buf);
}

// ---------------------------------------------------------------------------
// Biome tilesets
// ---------------------------------------------------------------------------
/**
 * One 256x256 PNG per biome per terrain layer, tile index === neighbour mask.
 *
 * The autotile source is declared in `tilesets.map.json5` like any other file, so
 * cull.mjs copies it and assertion 6 licenses it; the per-biome BLOCK choice lives
 * in the recipe, because "which of the five stacked terrains is this biome's
 * ground" is a design decision, not an asset-pipeline one.
 */
function buildTilesets(entries, recipes, pal, luts) {
  const src = entries.find((e) => e.spec.autotile);
  if (!src) {
    warnings.push('no autotile source declared (tilesets.map.json5) — no biome tilesets baked');
    return {};
  }

  const sheet = readPng(vendorPath(src.spec.src));
  // ASSERTION 3
  if (sheet.w % 16 !== 0 || sheet.h % 16 !== 0) {
    throw new Error(
      `[assert 3] ${src.spec.src} is ${sheet.w}x${sheet.h}; every sliced tileset must be ` +
        `16-aligned. (TilesetFloor.png is 352x417 upstream — one stray pixel row — and is ` +
        `excluded for exactly this reason.)`,
    );
  }

  const out = {};
  for (const biome of BIOMES) {
    const recipe = recipes[biome];
    const identity = Object.keys(recipe.map ?? {}).length === 0 && !recipe.force && !recipe.lightnessBias;
    const layers = {};
    for (const layer of ['ground', 'path']) {
      const conf = recipe[layer];
      if (!conf) throw new Error(`biome recipe ${biome}: missing "${layer}" layer`);
      let base = sheet;
      if (!identity) base = applyLut(pal, sheet, luts[biome]).image;
      const baked = bakeAutotile(base, conf.block);
      // ASSERTION 5
      if (baked.w !== 256 || baked.h !== 256) {
        throw new Error(`[assert 5] baked tileset ${biome}/${layer} is ${baked.w}x${baked.h}, expected 256x256`);
      }
      const rel = `tiles/${biome}_${layer}.png`;
      writeOut(rel, encodePng(baked));
      layers[layer] = `assets/${rel}`;
    }
    out[biome] = layers;
  }
  log(`  tilesets: ${BIOMES.length} biomes x 2 layers, all 256x256 (256 baked masks each)`);
  return out;
}

// ---------------------------------------------------------------------------
// Audio
// ---------------------------------------------------------------------------
function buildAudio(entries) {
  const audioEntries = entries.filter((e) => e.spec.kind === 'sfx' || e.spec.kind === 'music');
  if (audioEntries.length === 0) {
    warnings.push('no audio declared (audio.map.json5) — AUDIO will be empty');
    return { audio: {}, sfxBytes: 0 };
  }
  assertFfmpeg();

  validateNames(audioEntries.map((e) => e.name), AUDIO_DOMAINS, 'audio');

  const audio = {};
  let sfxBytes = 0;
  const seenOut = new Map();

  for (const { name, spec } of audioEntries) {
    const abs = vendorPath(spec.src);
    const dirName = spec.kind === 'sfx' ? 'sfx' : 'music';
    const outName = `${slugify(name)}.ogg`;
    if (!AUDIO_NAME_RE.test(outName)) {
      throw new Error(`audio "${name}": slug "${outName}" does not match ${AUDIO_NAME_RE}`);
    }
    if (seenOut.has(outName)) {
      throw new Error(`audio slug collision: "${name}" and "${seenOut.get(outName)}" both emit ${outName}`);
    }
    seenOut.set(outName, name);

    const rel = `audio/${dirName}/${outName}`;
    const dst = path.join(OUT, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });

    if (spec.kind === 'sfx') {
      encodeSfx(abs, dst);
      sfxBytes += fs.statSync(dst).size;
    } else if (abs.toLowerCase().endsWith('.ogg')) {
      // Already Vorbis: copying avoids generation loss and 20 MB of CI re-encode.
      copyMusic(abs, dst);
    } else {
      encodeMusic(abs, dst);
    }
    audio[name] = rel;
  }

  const nSfx = audioEntries.filter((e) => e.spec.kind === 'sfx').length;
  const nMus = audioEntries.length - nSfx;
  log(`  audio: ${nSfx} sfx (${fmtKb(sfxBytes)}, boot-preloaded) + ${nMus} music (streamed)`);
  return { audio, sfxBytes };
}

// ---------------------------------------------------------------------------
// --check diff
// ---------------------------------------------------------------------------
function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

function diffTrees() {
  const drift = [];
  const pairs = [
    [OUT, P.publicAssets, 'public/assets'],
    [GEN, P.generated, 'src/generated'],
  ];
  for (const [tmp, real, label] of pairs) {
    const tmpFiles = walk(tmp);
    const realFiles = label === 'src/generated' ? ['assets.gen.ts'] : walk(real);
    for (const f of tmpFiles) {
      const a = path.join(tmp, f);
      const b = path.join(real, f);
      if (!fs.existsSync(b)) {
        drift.push(`${label}/${f}: missing in the committed tree`);
      } else if (!fs.readFileSync(a).equals(fs.readFileSync(b))) {
        const sa = fs.statSync(a).size;
        const sb = fs.statSync(b).size;
        drift.push(`${label}/${f}: content differs (built ${sa} B, committed ${sb} B)`);
      }
    }
    for (const f of realFiles) {
      if (!tmpFiles.includes(f)) drift.push(`${label}/${f}: present in the tree but not produced by the build`);
    }
  }
  return drift;
}

try {
  main();
} catch (err) {
  console.error(`\nasset build FAILED\n${err instanceof Error ? err.message : String(err)}`);
  if (process.env.ASSETS_DEBUG) console.error(err);
  process.exit(1);
}
