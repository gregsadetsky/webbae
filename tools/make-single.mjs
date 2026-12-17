// writes <lib>/bae.single.js: the api, the worklet, the engine and the nokia bank in one file.
// the engine and the bank become data: urls, the worklet a blob url. same api as bae.js.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const lib = process.argv[2];
if (!lib) { console.error('usage: node make-single.mjs <lib dir>'); process.exit(2); }
const b64 = (path) => readFileSync(join(lib, path)).toString('base64');
let api = readFileSync(join(lib, 'bae.js'), 'utf8');
const worklet = readFileSync(join(lib, 'bae-worklet.js'), 'utf8');

const start = api.indexOf('// default files sit next to this module');
const end = api.indexOf('\n', api.indexOf('const DEFAULTS = '));
if (start < 0 || end < 0) throw new Error('bae.js: could not find the DEFAULTS block');
const replacement = `// single file build: everything is embedded.
const WORKLET_SOURCE = ${JSON.stringify(worklet)};
const DEFAULTS = {
  sampleRate: 44100, maxVoices: 60,
  wasmUrl: 'data:application/wasm;base64,${b64('assets/bae.wasm')}',
  get workletUrl() { return URL.createObjectURL(new Blob([WORKLET_SOURCE], { type: 'text/javascript' })); },
  bankUrl: 'data:application/octet-stream;base64,${b64('assets/minibae-nokia-3510.hsb')}',
};`;
api = api.slice(0, start) + replacement + api.slice(end);
// the object spread in create() must read the getter once
api = api.replace('const o = { ...DEFAULTS, ...options };', 'const o = { ...options }; for (const k of Object.keys(DEFAULTS)) if (o[k] === undefined) o[k] = DEFAULTS[k];');
if (!api.includes('for (const k of Object.keys(DEFAULTS))')) throw new Error('bae.js: could not patch create()');
writeFileSync(join(lib, 'bae.single.js'), api);
