// renders the 12 test files with dist/v1/assets/bae.wasm and compares each, sample for sample, with the
// native build's render in test/native/out (make those with test/native/run.sh). exit 1 on any difference.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, wav, jobs } from './lib/bae-node.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = dirname(here);
const bank = readFileSync(join(root, 'assets/minibae-nokia-3510.hsb'));
const module = await WebAssembly.compile(readFileSync(join(root, 'dist/v1/assets/bae.wasm')));
mkdirSync(join(here, 'native/out/wasm'), { recursive: true });
let bad = 0;
for (const job of jobs) {
  const { pcm } = await render(module, bank, join(root, `test/midi/${job.song}.mid`), job.rate, job.voices);
  const mine = wav(pcm, job.rate);
  writeFileSync(join(here, 'native/out/wasm', job.name), mine);
  const refPath = join(here, 'native/out', job.name);
  if (!existsSync(refPath)) { bad++; console.log(`${job.name.padEnd(28)} NO NATIVE REFERENCE (run test/native/run.sh)`); continue; }
  const ref = readFileSync(refPath);
  if (ref.equals(mine)) console.log(`${job.name.padEnd(28)} ${pcm.length / 2} frames, identical to native`);
  else { bad++; let diff = 0; for (let i = 44; i < Math.min(ref.length, mine.length); i++) if (ref[i] !== mine[i]) diff++; console.log(`${job.name.padEnd(28)} DIFFERENT: ${diff} bytes differ, ${ref.length} vs ${mine.length} bytes`); }
}
console.log(bad ? `${bad} of ${jobs.length} differ or are missing` : `all ${jobs.length} files identical to the native build`);
process.exit(bad ? 1 : 0);
