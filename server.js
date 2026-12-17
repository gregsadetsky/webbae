// serves dist/. the one thing it adds over a plain file host: an open cross origin header,
// so other sites can import the library by url. no dependencies.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const root = path.join(__dirname, 'dist');
const port = Number(process.env.PORT || 8000);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.ts': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm', '.mid': 'audio/midi', '.hsb': 'application/octet-stream',
};
const cache = new Map(); // path -> { body, gzip, type }

function load(file) {
  if (!cache.has(file)) {
    const body = fs.readFileSync(file);
    const type = types[path.extname(file)] || 'application/octet-stream';
    cache.set(file, { body, gzip: zlib.gzipSync(body), type });
  }
  return cache.get(file);
}

http.createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
  let name;
  try { name = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
  if (name.endsWith('/')) name += 'index.html';
  const file = path.normalize(path.join(root, name));
  let entry = null;
  if (file.startsWith(root + path.sep)) { try { entry = load(file); } catch { entry = null; } }
  if (!entry) { res.writeHead(404, { 'content-type': 'text/plain' }); res.end('not found'); return; }
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
  const body = gz ? entry.gzip : entry.body;
  res.writeHead(200, { 'content-type': entry.type, 'content-length': body.length, 'vary': 'accept-encoding', 'cache-control': 'public, max-age=300', ...(gz ? { 'content-encoding': 'gzip' } : {}) });
  res.end(req.method === 'HEAD' ? undefined : body);
}).listen(port, '0.0.0.0', () => console.log(`serving dist on ${port}`));
