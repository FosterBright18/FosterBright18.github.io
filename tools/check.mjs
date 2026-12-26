// Production check for GitHub Pages. No dependencies.
//   node tools/check.mjs           validate the site as committed
//   node tools/check.mjs --dist    also copy exactly the public files to dist/
import { readFileSync, readdirSync, statSync, existsSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..'); process.chdir(ROOT);
const PUBLIC = ['index.html', 'styles.css', 'src', 'assets'];
const KB = 1024, BUDGET = { 'app JS (gzip-free)': 260 * KB, 'GPU textures (.ktx2)': 1024 * KB, 'models (.glb)': 700 * KB };
const fails = [], warns = [], ok = m => console.log('  ok   ' + m), fail = m => fails.push(m), warn = m => warns.push(m);
const walk = d => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]);
const read = f => readFileSync(f, 'utf8'), size = fs => fs.reduce((a, f) => a + statSync(f).size, 0);
const src = walk('src').filter(f => f.endsWith('.js')), html = read('index.html'), css = read('styles.css');

console.log('Syntax');
for (const f of [...src, ...walk('tools')]) { const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' }); if (r.status) fail(`${f}: ${r.stderr.split('\n').slice(0, 5).join('\n')}`); }
ok(`${src.length} modules parse`);

console.log('Imports');
const map = JSON.parse(/<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1]).imports;
for (const f of src) for (const [, a, b] of read(f).matchAll(/(?:^|\n)\s*import\s[^'"]*?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g)) {
  const s = a || b;
  if (s.startsWith('.')) { if (!existsSync(join(dirname(f), s))) fail(`${f}: missing module ${s}`); }
  else if (!/^https:/.test(s) && !Object.keys(map).some(k => k.endsWith('/') ? s.startsWith(k) : s === k)) fail(`${f}: "${s}" is not in the import map`);
}
const three = new Set([...(html + src.map(read).join('')).matchAll(/three@([\d.]+)/g)].map(m => m[1]));
three.size === 1 ? ok(`one three.js version (${[...three]})`) : fail(`mixed three.js versions: ${[...three].join(', ')}`);

console.log('Asset paths');
const refs = new Set();
for (const f of ['index.html', 'styles.css', ...src]) for (const [, p] of read(f).matchAll(/['"`(=]((?:\.{0,2}\/)*assets\/[\w\-./]+\.\w+)/g)) {
  if (p.startsWith('/')) fail(`${f}: absolute path ${p} breaks under a project sub-path`);
  refs.add(p.replace(/^(\.{1,2}\/)+/, ''));
}
for (const f of ['index.html', 'styles.css']) for (const [, p] of read(f).matchAll(/(?:src|href)="(\/[^/"][^"]*)"|url\(["']?(\/[^/)]+)/g)) fail(`${f}: root-absolute URL ${p}`);
const slot = r => r.startsWith('assets/library/'); // gallery slots may stay empty until footage is ready
for (const r of refs) if (!existsSync(r)) (slot(r) ? warn : fail)(slot(r) ? `empty gallery slot ${r}` : `missing asset ${r}`);
const names = new Set(walk('assets').map(f => f.split('\\').join('/')));
for (const r of refs) if (existsSync(r) && !names.has(r)) fail(`${r}: letter case differs on disk (GitHub Pages is case-sensitive)`);
ok(`${[...refs].filter(r => existsSync(r)).length} referenced assets resolve, all relative`);

console.log('Compressed textures');
const MAGIC = 'ab4b5458203230bb0d0a1a0a', aero = read('src/aero.js'), texNames = [...aero.matchAll(/(\w+): \['(?:srgb|clamp)?', \[/g)].map(m => m[1]);
for (const n of texNames) {
  const f = `assets/textures/${n}.ktx2`; if (!existsSync(f)) { fail(`${f} missing (run: npm run bake)`); continue; }
  const b = readFileSync(f), w = b.readUInt32LE(20), h = b.readUInt32LE(24), levels = b.readUInt32LE(40);
  if (b.subarray(0, 12).toString('hex') !== MAGIC) fail(`${f}: not a KTX2 file`);
  else if (w & (w - 1) || h & (h - 1)) fail(`${f}: ${w}x${h} is not a power of two`);
  else if (levels < Math.log2(Math.max(w, h)) - 1) fail(`${f}: only ${levels} mip levels`);
}
ok(`${texNames.length} KTX2 textures with full mip chains`);

console.log('Static text version');
const gen = spawnSync(process.execPath, ['tools/generate-static.mjs', '--check'], { encoding: 'utf8' });
gen.status ? fail('the no-JS copy in index.html is stale (run: npm run static)\n' + gen.stderr) : ok('index.html matches src/content.js');

console.log('Budgets');
for (const [n, fs] of [['app JS (gzip-free)', src], ['GPU textures (.ktx2)', walk('assets/textures')], ['models (.glb)', walk('assets').filter(f => f.endsWith('.glb'))]]) {
  const s = size(fs); (s > BUDGET[n] ? fail : ok)(`${n}: ${(s / KB).toFixed(0)} KB of ${(BUDGET[n] / KB).toFixed(0)} KB`);
}
for (const f of walk('assets')) if (statSync(f).size > 20 * KB * KB) warn(`${f} is over 20 MB`);
if (/console\.log\(/.test(src.filter(f => !f.includes('generate')).map(read).join(''))) warn('console.log left in src/');

if (process.argv.includes('--dist') && !fails.length) {
  rmSync('dist', { recursive: true, force: true }); mkdirSync('dist');
  for (const p of PUBLIC) cpSync(p, join('dist', p), { recursive: true });
  console.log(`Build\n  ok   dist/ written: ${walk('dist').length} files, ${(size(walk('dist')) / KB / KB).toFixed(1)} MB`);
}
warns.forEach(w => console.log('  warn ' + w));
if (fails.length) { console.error(`\n${fails.length} problem(s):`); fails.forEach(f => console.error('  FAIL ' + f)); process.exit(1); }
console.log('\nReady for GitHub Pages.');
