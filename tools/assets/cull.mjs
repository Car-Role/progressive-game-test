#!/usr/bin/env node
/**
 * Copy exactly the files named in assets-src/map/*.map.json5 out of
 * assets-src/packs/ into the committed assets-src/vendor/ tree, plus each
 * source's LICENSE file.
 *
 * THE FLOW IS INVERTED ON PURPOSE. The usual arrangement commits the whole pack
 * and gitignores nothing, so an unused 109 MB of art (96 MB of it audio) rides
 * along forever and every "is this file used?" question needs a grep. Here
 * `packs/` is gitignored and `vendor/` is committed, and the ONLY way a file
 * reaches `vendor/` is by being named in a map file. An unused asset physically
 * cannot sneak into the repo.
 *
 * The reason `vendor/` is committed at all: the itch.io pack has no stable
 * download URL (signed, expiring links), so CI cannot fetch it. Committing the
 * culled subset is what makes the build hermetic — see tools/assets/fetch.mjs.
 */

import fs from 'node:fs';
import path from 'node:path';
import { P, fmtKb, loadMaps, loadSources, packPath } from './lib/project.mjs';

const argv = process.argv.slice(2);
const PRUNE = !argv.includes('--no-prune');

function main() {
  const sources = loadSources();
  const { entries } = loadMaps();

  /** @type {Set<string>} */
  const wanted = new Set();
  for (const { spec } of entries) if (spec.src) wanted.add(spec.src);

  // Palette.png is read by the build itself, not referenced from a map file.
  wanted.add('ninja-adventure/Palette.png');

  let copied = 0;
  let skipped = 0;
  let bytes = 0;
  const missing = [];

  for (const rel of [...wanted].sort()) {
    const from = packPath(rel, sources);
    if (!from) {
      missing.push(`${rel}: no declared source owns this path`);
      continue;
    }
    if (!fs.existsSync(from)) {
      missing.push(`${rel}: not found at ${path.relative(P.repo, from)}`);
      continue;
    }
    const to = path.join(P.vendor, rel);
    const st = fs.statSync(from);
    if (fs.existsSync(to) && fs.statSync(to).size === st.size && sameBytes(from, to)) {
      skipped++;
      bytes += st.size;
      continue;
    }
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    copied++;
    bytes += st.size;
  }

  // Licences are non-negotiable cargo.
  for (const s of sources) {
    const licRel = s.licenseFile.replace(/^vendor\//, '');
    const from = packPath(licRel, sources);
    if (!from || !fs.existsSync(from)) {
      missing.push(`${s.id}: licenseFile ${s.licenseFile} not found in the pack`);
      continue;
    }
    const to = path.join(P.vendor, licRel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }

  if (missing.length) {
    console.error(`cull FAILED — ${missing.length} problem(s):`);
    for (const m of missing) console.error(`  ${m}`);
    console.error(
      `\nIs the pack in place? Expected ${sources.map((s) => path.join('assets-src', s.packRoot)).join(', ')}. ` +
        `See tools/assets/fetch.mjs.`,
    );
    process.exit(1);
  }

  let pruned = 0;
  if (PRUNE) {
    const keep = new Set([...wanted, ...sources.map((s) => s.licenseFile.replace(/^vendor\//, ''))]);
    for (const rel of walk(P.vendor)) {
      if (!keep.has(rel)) {
        fs.rmSync(path.join(P.vendor, rel));
        pruned++;
      }
    }
    pruneEmptyDirs(P.vendor);
  }

  console.log(
    `cull: ${wanted.size} declared files -> assets-src/vendor  ` +
      `(${copied} copied, ${skipped} unchanged, ${pruned} pruned, ${fmtKb(bytes)} total)`,
  );
}

function sameBytes(a, b) {
  return fs.readFileSync(a).equals(fs.readFileSync(b));
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else out.push(path.relative(base, abs).split(path.sep).join('/'));
  }
  return out;
}

function pruneEmptyDirs(dir) {
  if (!fs.existsSync(dir)) return true;
  let empty = true;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (pruneEmptyDirs(abs)) fs.rmdirSync(abs);
      else empty = false;
    } else empty = false;
  }
  return empty;
}

main();
