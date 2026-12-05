import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { escape, safeImage, primaryPath, focusFrame, mainOrigin, mapView, checkLabel, keyChange } from '../public/walkthrough.js';
import { mountFlowMap } from '../public/graph-controls.js';
import { evidence, project, target } from './config.mjs';

const unescapeHtml = value => String(value ?? '').replace(/&(?:amp|lt|gt|quot|#39);/g, entity => ({
  '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'"
})[entity]);

function parseAttributes(raw) {
  const attrs = {};
  for (const match of raw.matchAll(/([a-zA-Z_:][\w:.-]*)(?:="([^"]*)")?/g)) attrs[match[1]] = match[2] ?? '';
  return attrs;
}

function includedPaths(flow, scenario) {
  const main = primaryPath(flow);
  return scenario === main ? [main, ...flow.scenarios.filter(path => path !== main)] : [main, scenario];
}

const when = timestamp => timestamp ? new Date(timestamp).toLocaleString() : '';
const pair = field => `<div class="pair"><span>${escape(field.name)}</span><div><s>${escape(field.from || 'Empty')}</s><b aria-hidden="true"> → </b><strong>${escape(field.to || 'Empty')}</strong></div></div>`;

function captureImage(images, path, title) {
  const src = images.get(path);
  return src ? `<figure><img src="${src}" alt="${escape(title)}"></figure>` : '<p class="muted">No screenshot was captured for this state.</p>';
}

function snapshotReader(mountMap) {
  const sections = [...document.querySelectorAll('[data-step]')];
  if (!sections.length) return;
  const play = document.querySelector('#play');
  const links = [...document.querySelectorAll('[data-jump].node, .moves [data-jump]')];
  const maps = [...document.querySelectorAll('[data-map]')];
  const graphs = new Map();
  let active, timer;
  function stop() {
    clearTimeout(timer); timer = undefined;
    play.textContent = 'Play walkthrough';
  }
  function show(id, focus) {
    active = sections.find(section => section.id === id) || sections.find(section => section.hasAttribute('data-start')) || sections[0];
    for (const section of sections) section.hidden = section !== active;
    for (const link of links) {
      if (link.hash === '#' + active.id) link.setAttribute('aria-current', 'step');
      else link.removeAttribute('aria-current');
    }
    for (const map of maps) {
      map.hidden = map.dataset.map !== active.dataset.path;
      if (!map.hidden) {
        if (!graphs.has(map)) graphs.set(map, mountMap(map.querySelector('.map')));
        graphs.get(map).reveal();
      }
    }
    if (focus) active.querySelector('h2').focus({ preventScroll: true });
  }
  function go(id, focus) {
    if (location.hash !== '#' + id) location.hash = id;
    show(id, focus);
  }
  window.addEventListener('hashchange', () => {
    stop();
    const id = location.hash.slice(1);
    if (id !== active?.id && (!id || sections.some(section => section.id === id))) show(id, true);
  });
  for (const link of document.querySelectorAll('[data-jump]')) link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); stop(); go(link.hash.slice(1), true);
  });
  document.addEventListener('keydown', event => {
    const node = event.target.closest('.node[data-jump]');
    if (!node || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const current = document.getElementById(node.hash.slice(1));
    const track = sections.filter(s => s.dataset.path === current.dataset.path);
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = track[track.indexOf(current) + delta];
    if (next) {
      stop(); go(next.id, false);
      document.querySelector('[data-map]:not([hidden]) .node[aria-current=step]')?.focus({ preventScroll: true });
    }
  });
  play.hidden = false;
  play.onclick = () => {
    if (timer !== undefined) { stop(); return; }
    const frames = sections.filter(section => section.dataset.path === active.dataset.path && section.querySelector('img'));
    if (!frames.length) return;
    let index = 0;
    function next() {
      show(frames[index++].id, false);
      if (index < frames.length) { play.textContent = 'Pause walkthrough'; timer = setTimeout(next, 1600); }
      else stop();
    }
    next();
  };
  show(location.hash.slice(1), false);
}

function framePage(path, frame, pathIndex, index, start, images) {
  const prior = path.frames[index - 1], change = keyChange(prior, frame);
  const outcome = change ? '' : frame.facts?.Feedback;
  const facts = Object.entries(frame.facts || {}).filter(([, value]) => value !== '');
  const stepTarget = step => `step-${pathIndex}-${step}`;
  const move = (step, label) => `<a data-jump href="#${stepTarget(step)}">${label}</a>`;
  return `<section class="state" data-step data-path="${pathIndex}" id="${stepTarget(index)}"${start ? ' data-start' : ''}>
    <p class="kicker">${escape(path.title)} · State ${index + 1} of ${path.frames.length}</p>
    <h2 tabindex="-1">${escape(frame.title)}</h2><p class="trigger">${escape(frame.trigger)}</p>${outcome ? `<p>${escape(outcome)}</p>` : ''}${change ? pair(change) : ''}
    ${captureImage(images, frame.image, 'Captured screen for ' + frame.title)}
    <details class="evidence"><summary>${escape(checkLabel(frame))} · Inspect evidence</summary>
      ${frame.reason ? `<p>${escape(frame.reason)}</p>` : ''}${facts.length ? `<dl>${facts.map(([name, value]) =>
        `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>` : ''}
      ${frame.checks?.length ? `<ul>${frame.checks.map(check => `<li>${check.passed ? 'Matched' : 'Did not match'} · ${escape(check.label)}. Expected ${escape(check.expected)}. Observed ${escape(check.actual || 'empty')}.</li>`).join('')}</ul>` : ''}
      ${!frame.reason && !facts.length && !frame.checks?.length ? '<p class="muted">No observed fields or checks configured for this step.</p>' : ''}
    </details><nav class="moves" aria-label="Step through ${escape(path.title)}">
      ${index > 0 ? move(index - 1, '← Previous state') : ''}${index + 1 < path.frames.length ? move(index + 1, 'Next state →') : ''}</nav></section>`;
}

function convertMapButtons(markup, paths, path) {
  return markup.replace(/<button\b([^>]*)>([\s\S]*?)<\/button>/g, (full, rawAttrs, inner) => {
    const attrs = parseAttributes(rawAttrs);
    if (!Object.hasOwn(attrs, 'data-frame') && !Object.hasOwn(attrs, 'data-case')) return full;
    const trackId = unescapeHtml(Object.hasOwn(attrs, 'data-track') ? attrs['data-track'] : attrs['data-case']);
    const track = paths.find(item => item.id === trackId);
    if (!track) return full;
    const step = Object.hasOwn(attrs, 'data-frame')
      ? unescapeHtml(attrs['data-frame'])
      : (track === paths[0] && mainOrigin(track, path)?.id) || focusFrame(track).id;
    const stepIndex = track.frames.findIndex(item => item.id === step);
    const href = '#step-' + paths.indexOf(track) + '-' + (stepIndex >= 0 ? stepIndex : 0);
    const classes = (attrs.class || '').split(/\s+/).filter(Boolean);
    const parts = [];
    if (attrs.class) parts.push(`class="${attrs.class}"`);
    if (attrs.title) parts.push(`title="${attrs.title}"`);
    parts.push('data-jump', `href="${escape(href)}"`);
    if (Object.hasOwn(attrs, 'aria-label')) parts.push(`aria-label="${attrs['aria-label']}"`);
    if (classes.includes('fork-choice') && track === path) parts.push('aria-current="true"');
    return `<a ${parts.join(' ')}>${inner}</a>`;
  });
}

function mapContent(flow, scenario, frame, paths, images) {
  const maps = paths.map((path, index) => {
    const raw = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), 'journey-map-' + index);
    return `<div class="path" data-map="${index}" id="path-${index}"${path === scenario ? '' : ' hidden'}>${convertMapButtons(raw, paths, path)}</div>`;
  }).join('');
  return `<nav aria-label="Walkthrough paths" id="paths" class="navigator">${maps}</nav>
    <main id="walkthrough"><button id="play" type="button" hidden>Play walkthrough</button>${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, images))).join('')}</main>`;
}

const sheet = `
:root{--base:#101010;--panel:#181818;--raised:#242424;--line:#686868;--ink:#f1f1f1;--muted:#b7b7b7;font:15px/1.5 ui-monospace,monospace;color:var(--ink);background:var(--base);color-scheme:dark}
.brand{display:flex;align-items:center;gap:9px}.brand img{margin:0}
*{box-sizing:border-box}body{width:min(100% - 32px,1050px);margin:24px auto 64px}a{color:inherit;text-underline-offset:3px}
button,summary{cursor:pointer;font:inherit}button{padding:7px 14px;color:#151515;background:#ededeb;border:0}
:focus-visible{outline:2px solid #edce89;outline-offset:3px}header{border-bottom:1px solid #555;padding-bottom:16px;margin-bottom:20px}
.brand,.kicker,dt,.muted,.trigger,.path p{color:#bebeb8}.brand,.kicker,.pair>span,.navigator h2,h3{font:12px/1.5 ui-monospace,monospace}
h1,h2,h3,p,figure,dl,dd{margin:0}h1{font-size:clamp(28px,4vw,48px);line-height:1.1;max-width:28ch;margin:12px 0}
h2{font-size:21px;line-height:1.25;margin:6px 0}p+p{margin-top:8px}.brand{letter-spacing:.07em}.layout{display:grid;grid-template-columns:minmax(165px,1fr) minmax(0,3fr);gap:24px;align-items:start}
.navigator,.evidence{border:1px solid #555}.navigator{background:var(--panel);margin-bottom:16px}.evidence{padding:12px}
.state,article{margin:12px 0 24px;scroll-margin-top:12px;overflow-wrap:anywhere}.state h2:focus{outline:0}.trigger{font-size:13px;margin-bottom:12px}
.pair{background:#252626;border-left:3px solid #edce89;padding:10px 14px;margin:12px 0}.pair>span{color:#ccc}.pair s{color:#b6b6b1}.pair strong{color:#ffdda0}
figure{background:#1d1e1e;border:1px solid #515151;text-align:center;margin:12px 0;padding:12px}img{display:block;max-width:100%;max-height:500px;margin:auto;object-fit:contain}
.evidence summary{font-size:14px}.evidence dl>div{display:grid;grid-template-columns:1fr 2fr;gap:10px;border-top:1px dotted #555;padding:5px 0}
dl,ul{font-size:13px;margin-top:10px}li{margin:3px 0}.moves,.captures{display:flex;gap:16px;flex-wrap:wrap;margin:12px 0}.captures>div{flex:1 1 225px;min-width:0}
.mobile-paths{display:none}[hidden]{display:none!important}@media(max-width:650px){.mobile-paths{display:inline-block;margin-left:12px;font-size:14px}.layout{display:flex;flex-direction:column}.layout main,.navigator{width:100%}.navigator{order:2}.moves a{padding-block:8px}}
@media print{.layout{display:block}.navigator,#play,.moves{display:none!important}.state[hidden]{display:block!important}.state,figure{break-inside:avoid}}
`;

function resolveImagePath(imagePath, { evidenceDir, seedDir, rootDir = project }) {
  const safe = safeImage(imagePath);
  if (!safe) return null;
  const name = basename(safe);
  if (safe.startsWith('/evidence/images/')) {
    for (const dir of [evidenceDir, seedDir]) {
      if (!dir) continue;
      const candidate = join(dir, 'images', name);
      if (existsSync(candidate)) return candidate;
    }
    return null;
  }
  if (safe.startsWith('/examples/')) {
    const candidate = join(rootDir, 'public', 'examples', name);
    return existsSync(candidate) ? candidate : null;
  }
  return null;
}

async function embedImages(paths, dirs) {
  const unique = [...new Set(paths.filter(Boolean))];
  const entries = await Promise.all(unique.map(async imagePath => {
    if (imagePath.startsWith('data:image/jpeg;base64,')) return [imagePath, imagePath];
    const safe = safeImage(imagePath);
    if (!safe) return null;
    const diskPath = resolveImagePath(safe, dirs);
    if (!diskPath) throw Error('Walkthrough screenshot not found for ' + safe);
    const bytes = await readFile(diskPath);
    return [safe, 'data:image/jpeg;base64,' + bytes.toString('base64')];
  }));
  return new Map(entries.filter(Boolean));
}

export async function renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, rootDir = project }) {
  if (!report?.flows?.length) throw Error('No flows found in captured report.');
  const flow = flowId ? report.flows.find(f => f.id === flowId)
    : (featured?.flow && report.flows.find(f => f.id === featured.flow)) || report.flows[0];
  if (!flow) throw Error('Unknown flow ID: ' + flowId + '. Available: ' + report.flows.map(f => f.id).join(', '));
  if (!flow.scenarios?.length) throw Error('No scenarios found for flow ' + flow.id);
  const scenario = caseId ? flow.scenarios.find(s => s.id === caseId)
    : (featured?.flow === flow.id && featured?.path && flow.scenarios.find(s => s.id === featured.path)) || primaryPath(flow);
  if (!scenario) throw Error('Unknown scenario ID: ' + caseId + '. Available: ' + flow.scenarios.map(s => s.id).join(', '));
  const frame = focusFrame(scenario) || scenario.frames?.[0];
  if (!frame) throw Error('No frames found for scenario ' + scenario.id);
  const paths = includedPaths(flow, scenario);
  const screenshots = paths.flatMap(path => path.frames.map(item => item.image));
  const publicDir = join(rootDir, 'public');
  const [images, markBytes, mapStyles] = await Promise.all([
    embedImages(screenshots, { evidenceDir, seedDir, rootDir }),
    readFile(join(publicDir, 'mark.svg')).catch(() => null),
    readFile(join(publicDir, 'flow-map.css'), 'utf8')
  ]);
  const mark = markBytes ? 'data:image/svg+xml;base64,' + markBytes.toString('base64') : null;
  const title = flow.title;
  const time = when(flow.captured);
  const body = mapContent(flow, scenario, frame, paths, images);
  const script = `(${snapshotReader.toString()})(${mountFlowMap.toString()});`.replace(/\r\n?/g, '\n');
  const scriptPolicy = "'sha256-" + createHash('sha256').update(script, 'utf8').digest('base64') + "'";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(title)} · Flow Atlas</title><style>${sheet}\n${mapStyles}</style></head><body>
  <header><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p>Read-only walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></header>
  ${body}<script>${script}</script></body></html>`;
  const slug = flow.id.replace(/[^a-z0-9_-]/gi, '-') || 'flow-atlas';
  return { html, defaultFilename: slug + '-walkthrough.html', flow, scenario };
}

export async function readReportFile(evidenceDir = evidence, seedDir = target.seed) {
  try { return JSON.parse(await readFile(join(evidenceDir, 'report.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (seedDir && existsSync(join(seedDir, 'report.json'))) return JSON.parse(await readFile(join(seedDir, 'report.json'), 'utf8'));
  return null;
}

export async function exportWalkthrough({ out, flowId, caseId, evidenceDir = evidence, seedDir = target.seed, featured = target.featured, rootDir = project } = {}) {
  const report = await readReportFile(evidenceDir, seedDir);
  if (!report) throw Error('No captured report found. Run flow-atlas capture first.');
  const { html, defaultFilename } = await renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, rootDir });
  const destination = resolve(out || defaultFilename);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, html, 'utf8');
  return destination;
}
