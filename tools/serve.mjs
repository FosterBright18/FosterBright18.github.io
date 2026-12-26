// Zero-dependency static server that behaves like GitHub Pages, plus live reload.
//   node tools/serve.mjs                       dev server with live reload on http://localhost:4173
//   node tools/serve.mjs --root dist --no-reload --base /my-repo/   preview a build under a project sub-path
// Flags: --port N, --root DIR, --base /path/, --no-reload, --isolate (adds COOP/COEP; not needed by this site,
// which uses no SharedArrayBuffer or wasm threads, and it blocks the embedded cross-origin demo iframes).
import http from 'node:http';
import { createReadStream, statSync, readFileSync, watch, realpathSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { networkInterfaces } from 'node:os';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i < 0 ? d : process.argv[i + 1]; };
const has = n => process.argv.includes('--' + n);
const ROOT = realpathSync(resolve(arg('root', '.'))), PORT = +arg('port', process.env.PORT || 4173), RELOAD = !has('no-reload');
const BASE = ('/' + arg('base', '/') + '/').replace(/\/+/g, '/');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.ktx2': 'image/ktx2', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf', '.woff2': 'font/woff2'
};
const CLIENT = '<script>(()=>{const e=new EventSource("__BASE__~reload");e.onmessage=m=>{if(m.data!=="css")return location.reload();document.querySelectorAll("link[rel=stylesheet]").forEach(l=>{l.href=l.href.split("?")[0]+"?"+Date.now()})}})()</script>';
const clients = new Set();

const server = http.createServer((req, res) => {
  const send = (code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'content-type': type }); res.end(body); };
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method not allowed');
  let path;
  try { path = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(400, 'Bad request'); }
  if (path + '/' === BASE) { res.writeHead(301, { location: BASE }); return res.end(); }
  if (!path.startsWith(BASE)) return send(404, `404: outside base path ${BASE}`);
  if (RELOAD && path === BASE + '~reload') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write('retry: 500\n\n');
    clients.add(res); req.on('close', () => clients.delete(res)); return;
  }
  const headers = { 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes' };
  if (has('isolate')) Object.assign(headers, { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'credentialless' });

  let file = resolve(join(ROOT, path.slice(BASE.length))), st;
  try {
    if (statSync(file).isDirectory()) file = join(file, 'index.html');
    st = statSync(file); file = realpathSync(file);
  } catch { console.log('404', path); return send(404, '404: ' + path); }
  if (!file.startsWith(ROOT + sep) || file.slice(ROOT.length).split(sep).some(p => p.startsWith('.'))) return send(403, 'Forbidden');
  headers['content-type'] = MIME[extname(file).toLowerCase()] || 'application/octet-stream';

  if (RELOAD && extname(file) === '.html') {
    const html = readFileSync(file, 'utf8').replace('</body>', CLIENT.replace('__BASE__', BASE) + '</body>');
    res.writeHead(200, headers); return res.end(req.method === 'HEAD' ? undefined : html);
  }
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`; headers.etag = etag;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }

  // Byte ranges: Safari and iOS refuse to play video from a server without them
  let start = 0, end = st.size - 1, code = 200;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(end, +m[2]); } else start = Math.max(0, st.size - +m[2]);
    if (start > end) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
    code = 206; headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['content-length'] = st.size ? end - start + 1 : 0;
  res.writeHead(code, headers);
  if (req.method === 'HEAD' || !st.size) return res.end();
  createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
});

if (RELOAD) {
  let timer, css = true;
  const changed = (_, f) => {
    if (!f || /node_modules|^\.git|^dist|~$|\.sw.$/.test(f)) return;
    css = css && f.endsWith('.css'); clearTimeout(timer);
    timer = setTimeout(() => { console.log('changed', f); for (const c of clients) c.write(`data: ${css ? 'css' : 'full'}\n\n`); css = true; }, 80);
  };
  try { watch(ROOT, { recursive: true }, changed); }
  catch { for (const d of ['', 'src', 'assets/textures']) try { watch(join(ROOT, d), changed); } catch {} } // Linux before Node 20
}
server.on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try --port ${PORT + 1}.` : e); process.exit(1); });
server.listen(PORT, () => {
  console.log(`Serving ${ROOT}\n  local    http://localhost:${PORT}${BASE}\n  perf HUD http://localhost:${PORT}${BASE}?perf`);
  for (const a of Object.values(networkInterfaces()).flat()) if (a && a.family === 'IPv4' && !a.internal) console.log(`  phone    http://${a.address}:${PORT}${BASE}`);
  if (RELOAD) console.log('  live reload on (CSS swaps in place, everything else reloads)');
});
