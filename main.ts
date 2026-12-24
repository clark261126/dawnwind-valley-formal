// Dawnwind Valley — entry program for the make.fun open-world bounty.
//
// The game itself lives in game/ as plain static files (index.html plus the
// ES modules under game/js/), playable offline in a desktop browser with no
// build step and no network request. This program is the hand-in step: it
// copies game/ and screenshots/ into the output directory and writes
// dossier.json using the vendored make.fun library, exactly as the scorer
// will recompute it.
//
// Run it locally the same way the grader does, with MAKEFUN_OUTPUT_DIR
// standing in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts
//
// Node 22 standard library only; nothing is installed before this runs.

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// 1. Stage the deliverables: the playable game and its screenshots.
mkdirSync(outputDir, { recursive: true });
cpSync(join(repoRoot, 'game'), join(outputDir, 'game'), { recursive: true });
mkdirSync(join(outputDir, 'screenshots'), { recursive: true });
const screenshotsDir = join(repoRoot, 'screenshots');
if (existsSync(screenshotsDir)) {
  cpSync(screenshotsDir, join(outputDir, 'screenshots'), { recursive: true });
}

// 2. Build the dossier under the scorer's caps. text_max_bytes bounds the
//    source outline the judge reads; the remaining caps mirror the gate so
//    an entry the scorer would refuse fails loudly here instead.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  const dossier = buildDossier(outputDir, caps);
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
  console.log(`dawnwind-valley: dossier written (${dossier.length} bytes)`);
} catch (err) {
  if (err instanceof DossierError) {
    console.error(`dawnwind-valley: dossier refused (${err.limit}): ${err.message}`);
    process.exit(1);
  }
  throw err;
}
