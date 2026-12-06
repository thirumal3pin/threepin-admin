// Property landing pages, locally: http://localhost:5180/p/ANNE002
//   node scripts/homes-dev.mjs [port] [--fixture path/to/rows.json]
// Serves the repo's static files and renders /p/<CODE> with api/_homes.js — from the live
// Inventory sheet (the laptop's service-account key in api/) or from a saved rows fixture.
// Read-only: the sheet is only read, and pages touch no Firestore.
import http from 'node:http';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { join, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const PORT = Number(args.find(a => /^\d+$/.test(a))) || 5180;
const fixture = args.includes('--fixture') ? args[args.indexOf('--fixture') + 1] : '';

if (!process.env.FIREBASE_SERVICE_ACCOUNT_JSON && !fixture) {
  const key = readdirSync(join(ROOT, 'api')).find(f => /firebase-adminsdk.*\.json$/.test(f));
  if (key) process.env.FIREBASE_SERVICE_ACCOUNT_JSON = readFileSync(join(ROOT, 'api', key), 'utf8');
}
const homes = await import('../api/_homes.js');
if (fixture) homes.setRowsLoader(async () => JSON.parse(readFileSync(fixture, 'utf8')));

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg', '.png': 'image/png', '.woff2': 'font/woff2', '.json': 'application/json', '.svg': 'image/svg+xml' };

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host}`);
    const m = u.pathname.match(/^\/p\/([^/]+)\/?$/);
    if (m) {
      const q = new URLSearchParams(u.search); q.set('op', 'home'); q.set('id', decodeURIComponent(m[1]));
      const r = await homes.homePage(new Request(`http://${req.headers.host}/api/public-config?${q}`, { headers: { host: req.headers.host } }));
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text()); return;
    }
    const file = normalize(join(ROOT, decodeURIComponent(u.pathname)));
    if (!file.startsWith(ROOT) || !existsSync(file) || statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(readFileSync(file));
  } catch (e) { console.error(e); res.writeHead(500); res.end(String(e.stack || e)); }
}).listen(PORT, () => console.log(`homes dev → http://localhost:${PORT}/p/ANNE002`));
