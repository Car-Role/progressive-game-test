/**
 * Audio transcode. Spawns the @ffmpeg-installer binary DIRECTLY.
 *
 * Not fluent-ffmpeg: that is another dependency, another API surface, and it
 * shells out to the same binary anyway. `@ffmpeg-installer/ffmpeg` exports the
 * absolute path to a platform binary; `spawnSync` with an argv array needs no
 * shell, which also means the pack's filenames with spaces, double spaces and
 * parentheses cannot be re-split by a shell on the way through.
 *
 * SLUGIFICATION IS NOT COSMETIC. The pack ships `34  - Fight.ogg` (two spaces)
 * and `6 - Story (Short).ogg`. Both work perfectly from a local dev server and
 * then 404 behind a CDN or a strict static host that normalises or rejects those
 * characters — a bug that only appears in production, which is the worst kind.
 * Every output name is forced to ^[a-z0-9_]+\.ogg$.
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import ffmpegInstaller from '@ffmpeg-installer/ffmpeg';

export const FFMPEG = ffmpegInstaller.path;

export const AUDIO_NAME_RE = /^[a-z0-9_]+\.ogg$/;

/** Force any string into a safe, lowercase, single-underscore-separated slug. */
export function slugify(name) {
  const slug = name
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  if (!slug) throw new Error(`slugify: "${name}" reduced to nothing`);
  return slug;
}

export function assertFfmpeg() {
  if (!fs.existsSync(FFMPEG)) {
    throw new Error(`ffmpeg binary missing at ${FFMPEG} — reinstall @ffmpeg-installer/ffmpeg`);
  }
}

function run(args) {
  const r = spawnSync(FFMPEG, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`ffmpeg exited ${r.status}\n  ${args.join(' ')}\n${(r.stderr || '').slice(-2000)}`);
  }
}

/**
 * SFX: mono, 22.05 kHz, Vorbis -q:a 2.
 *
 * Mono because every SFX in a top-down game is positioned by the engine's own
 * panning, so a stereo source is 2x the bytes for zero audible gain; 22.05 kHz
 * because these are short retro blips whose content dies well below 11 kHz. The
 * combination is what keeps ~50 sound effects inside the boot-preload budget.
 */
export function encodeSfx(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  run(['-hide_banner', '-loglevel', 'error', '-y', '-i', src,
    '-ac', '1', '-ar', '22050', '-c:a', 'libvorbis', '-q:a', '2', dst]);
}

/**
 * Music: already Ogg Vorbis upstream, so copy the bytes.
 *
 * Re-encoding lossy->lossy would only add generation loss and burn CI minutes on
 * 20 MB of input. The rename to a slug is the entire transformation.
 */
export function copyMusic(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

/** Transcode a non-Ogg long-form track (ambience) into streamable Vorbis. */
export function encodeMusic(src, dst) {
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  run(['-hide_banner', '-loglevel', 'error', '-y', '-i', src,
    '-ac', '1', '-ar', '22050', '-c:a', 'libvorbis', '-q:a', '2', dst]);
}
