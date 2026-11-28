import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeImage } from '../../../public/walkthrough.js';

const [toolsDir, output, ...projects] = process.argv.slice(2);
if (!projects.length) throw Error('Usage: node generate.mjs <directory with esbuild installed> <output.html> <captured project> [...]');
const { build } = createRequire(resolve(toolsDir, 'package.json'))('esbuild');
const publicDir = fileURLToPath(new URL('../../../public/', import.meta.url));
const source = async file => (await readFile(join(publicDir, file), 'utf8')).replace(/\r\n?/g, '\n');
const dataURL = async (file, type) => 'data:' + type + ';base64,' + (await readFile(file)).toString('base64');
const mark = await dataURL(join(publicDir, 'mark.svg'), 'image/svg+xml');
const assets = {'/mark.svg': mark}, flows = [], changes = [];
for (const project of projects) {
  const root = resolve(project), evidence = join(root, '.flow-atlas', 'evidence');
  const config = JSON.parse(await readFile(join(root, 'flow-atlas.config.json'), 'utf8'));
  const report = JSON.parse(await readFile(join(evidence, 'report.json'), 'utf8'));
  const name = config.name.replace(/ evaluation$/, '');
  for (const flow of report.flows) {
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '') + '-' + flow.id;
    if (flows.some(f => f.id === id)) throw Error('Duplicate capture ' + id);
    flows.push({...flow, id, product: name});
    const diffs = report.changes.filter(c => c.flow === flow.id).map(c => ({...c, flow: id}));
    changes.push(...diffs);
    const images = [...flow.scenarios.flatMap(p => p.frames.map(f => f.image)), ...diffs.flatMap(c => [c.beforeImage, c.afterImage])];
    for (const key of new Set(images.filter(Boolean))) {
      if (!safeImage(key) || !key.startsWith('/evidence/')) throw Error('Invalid captured image path');
      assets[key] ??= await dataURL(join(evidence, key.slice('/evidence/'.length)), 'image/jpeg');
    }
  }
}

const status = {project: 'Production captures', targetBase: './', connected: false, recordable: false,
  featured: {flow: flows[0].id, path: (flows[0].scenarios[1] || flows[0].scenarios[0]).id}};
const data = JSON.stringify({report: {flows, changes}, status, assets}).replaceAll('<', '\\u003c');
const bundled = await build({entryPoints: [join(publicDir, 'app.js')], bundle: true, write: false, format: 'esm',
  target: 'es2022', charset: 'utf8', minifyWhitespace: true, legalComments: 'none'});
const script = bundled.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const digest = createHash('sha256').update(script).digest('base64');
const policy = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'sha256-" + digest + "'; base-uri 'none'; form-action 'none'";
const [html, style, mapStyle, font, icon, fontLicense, dagreLicense] = await Promise.all([
  source('index.html'), source('atlas.css'), source('flow-map.css'), dataURL(join(publicDir, 'fonts/ibm-plex-mono.woff2'), 'font/woff2'),
  dataURL(join(publicDir, 'favicon.ico'), 'image/x-icon'), source('fonts/LICENSE.txt'), source('vendor/dagre-LICENSE.txt')
]);
const page = html
  .replace('<meta charset="utf-8">', () => '<meta charset="utf-8">\n  <meta http-equiv="Content-Security-Policy" content="' + policy + '">')
  .replace('<link rel="stylesheet" href="/atlas.css">', () => '<style>' + style + '</style>')
  .replace('<link rel="stylesheet" href="/flow-map.css">', () => '<style id="flow-map-style">' + mapStyle + '</style>')
  .replaceAll('/fonts/ibm-plex-mono.woff2', () => font)
  .replaceAll('/mark.svg?v=2', () => mark)
  .replace('/favicon.ico', () => icon)
  .replace('class="brand" href="/"', 'class="brand" href="#"')
  .replace('<a class="watch-link"', '<a hidden class="watch-link"')
  .replace('id="share" class="copy-link"', 'id="share" class="copy-link" style="margin-left:auto"')
  .replace('<details class="tools panel"', '<details hidden class="tools panel"')
  .replace('<script type="module" src="/app.js"></script>', () =>
    '<script type="text/plain" id="licenses">' + fontLicense + '\n' + dagreLicense + '</script>\n' +
    '<script type="application/json" id="saved-captures">' + data + '</script>\n<script type="module">' + script + '</script>');
await writeFile(output, page);
console.log(flows.length + ' flows in the standard Flow Atlas viewer, ' + Buffer.byteLength(page) + ' bytes');
