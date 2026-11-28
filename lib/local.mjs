import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import { extname, join, relative, resolve, isAbsolute } from 'node:path';
import { target } from './config.mjs';

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8', '.pdf': 'application/pdf', '.avif': 'image/avif'
};
export function inside(root, target) {
  const path = relative(root, target);
  return path !== '..' && !path.startsWith('../') && !path.startsWith('..\\') && !isAbsolute(path);
}
const publicPortfolio = /^(?:[\w-]+\.(?:html|ico|svg|png)|(?:css|js|images|fonts|files)\/[\w /.+%-]+)$/i;
export function isPortfolioAsset(path) {
  return publicPortfolio.test(path) && !path.split('/').some(piece => piece.startsWith('.')) && Boolean(types[extname(path).toLowerCase()]);
}
export async function sendFile(req, res, root, name, contentType) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  const path = resolve(root, name);
  if (!inside(root, path)) { res.writeHead(403).end(); return; }
  try {
    const final = await realpath(path);
    if (!inside(await realpath(root), final)) { res.writeHead(403).end(); return; }
    const info = await stat(final);
    if (!info.isFile()) throw Error();
    const headers = { 'content-type': contentType || types[extname(final).toLowerCase()] || 'application/octet-stream',
      'content-length': info.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' };
    let range;
    if (contentType === 'video/mp4') {
      headers['accept-ranges'] = 'bytes';
      const match = req.method === 'GET' && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
      if (match && (match[1] || match[2])) {
        const start = match[1] ? Number(match[1]) : Math.max(0, info.size - Number(match[2]));
        const end = match[1] && match[2] ? Math.min(Number(match[2]), info.size - 1) : info.size - 1;
        if (start > end) {
          res.writeHead(416, { 'content-range': 'bytes */' + info.size, 'accept-ranges': 'bytes' }).end();
          return;
        }
        range = { start, end };
        headers['content-length'] = end - start + 1;
        headers['content-range'] = `bytes ${start}-${end}/${info.size}`;
      }
    }
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === 'HEAD') res.end();
    else createReadStream(final, range).on('error', () => res.destroy()).pipe(res);
  } catch { res.writeHead(404).end('File unavailable'); }
}
export function serveTarget(req, res, path) {
  const requested = path.replace(/^\/+/, '');
  const file = !requested || (!target.demo && requested.endsWith('/')) ? requested + 'index.html' : requested;
  const allowed = target.demo ? isPortfolioAsset(file) :
    !file.split(/[\\/]/).some(part => part.startsWith('.') || part === 'node_modules') && Object.hasOwn(types, extname(file).toLowerCase());
  if (!target.directory || !allowed) { res.writeHead(404).end(); return; }
  return sendFile(req, res, target.directory, file);
}
export function targetAvailable() {
  return Boolean(target.baseURL || target.flows.some(flow => existsSync(join(target.directory, decodeURIComponent(flow.path.split(/[?#]/)[0])))));
}
export async function openTarget() {
  if (target.baseURL) return { url: target.baseURL, close() {} };
  if (!targetAvailable()) throw Error('No target page found. Start with --config path/to/flow-atlas.config.json.');
  const server = createServer((req, res) => {
    try { serveTarget(req, res, decodeURIComponent(new URL(req.url, 'http://localhost').pathname)); }
    catch { res.writeHead(400).end(); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port + '/', close: () => server.close() };
}
