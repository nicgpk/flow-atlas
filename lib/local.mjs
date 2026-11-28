import { createServer } from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { stat, realpath } from 'node:fs/promises';
import { dirname, extname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const portfolio = resolve(process.env.PORTFOLIO_DIR || join(project, '../Portfolio'));
export const evidence = resolve(process.env.FLOW_EVIDENCE_DIR || join(project, 'evidence'));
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
export async function sendFile(req, res, root, name) {
  if (!['GET', 'HEAD'].includes(req.method)) { res.writeHead(405).end(); return; }
  const path = resolve(root, name);
  if (!inside(root, path)) { res.writeHead(403).end(); return; }
  try {
    const final = await realpath(path);
    if (!inside(await realpath(root), final)) { res.writeHead(403).end(); return; }
    const info = await stat(final);
    if (!info.isFile()) throw Error();
    res.writeHead(200, { 'content-type': types[extname(final).toLowerCase()] || 'application/octet-stream',
      'content-length': info.size, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
    if (req.method === 'HEAD') res.end();
    else createReadStream(final).on('error', () => res.destroy()).pipe(res);
  } catch { res.writeHead(404).end('File unavailable'); }
}
export function servePortfolio(req, res, path) {
  const file = path.replace(/^\/+/, '') || 'index.html';
  if (!isPortfolioAsset(file)) { res.writeHead(404).end(); return; }
  return sendFile(req, res, portfolio, file);
}
export async function openTarget() {
  if (!existsSync(join(portfolio, 'dev-portal.html'))) throw Error('Set PORTFOLIO_DIR to the Portfolio checkout before capturing.');
  const server = createServer((req, res) => {
    try { servePortfolio(req, res, decodeURIComponent(new URL(req.url, 'http://localhost').pathname)); }
    catch { res.writeHead(400).end(); }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  return { url: 'http://127.0.0.1:' + server.address().port + '/', close: () => server.close() };
}
