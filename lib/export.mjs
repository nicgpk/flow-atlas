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
  const themeBtn = document.querySelector('#theme-toggle');
  if (themeBtn) {
    themeBtn.hidden = false;
    themeBtn.onclick = () => {
      const dark = document.documentElement.dataset.theme === 'dark';
      if (dark) delete document.documentElement.dataset.theme;
      else document.documentElement.dataset.theme = 'dark';
      themeBtn.textContent = dark ? 'Dark' : 'Light';
    };
  }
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
    if (attrs.style) parts.push(`style="${attrs.style}"`);
    if (attrs.title) parts.push(`title="${attrs.title}"`);
    for (const attr of ['data-from', 'data-to', 'data-track', 'data-tracks']) {
      if (Object.hasOwn(attrs, attr) && attrs[attr] !== '') parts.push(`${attr}="${attrs[attr]}"`);
    }
    parts.push('data-jump', `href="${escape(href)}"`);
    if (Object.hasOwn(attrs, 'aria-label')) parts.push(`aria-label="${attrs['aria-label']}"`);
    if (classes.includes('fork-choice') && track === path) parts.push('aria-current="true"');
    return `<a ${parts.join(' ')}>${inner}</a>`;
  });
}

function mapContent(flow, scenario, frame, paths, images) {
  const maps = paths.map((path, index) => {
    const raw = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), 'journey-map-' + index, {
      assetURL: src => images.get(src) || '',
      showDensityToggle: false,
      showAllToggle: false
    });
    return `<div class="path" data-map="${index}" id="path-${index}"${path === scenario ? '' : ' hidden'}>${convertMapButtons(raw, paths, path)}</div>`;
  }).join('');
  return `<div class="flow-shell"><nav aria-label="Walkthrough paths" id="paths" class="navigator">${maps}</nav>
    <main id="walkthrough"><div class="walk-bar"><button id="play" type="button" hidden>Play walkthrough</button></div>${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, images))).join('')}</main></div>`;
}

const sheet = `
:root{color-scheme:light;--font-sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--base:#f5f5f4;--panel:#ffffff;--raised:#f5f5f4;--hover:#ececeb;--dot:#d6d3d1;--line:#e5e5e4;--line-strong:#d4d4d2;--ink:#111111;--muted:#666666;--subtle:#8a8a8a;--inv-bg:#111111;--inv-ink:#ffffff;--thumb-bg:#161618;--shadow-sm:0 1px 2px rgba(0,0,0,.04),0 2px 8px rgba(0,0,0,.03);--shadow-card:0 1px 3px rgba(0,0,0,.05),0 10px 26px rgba(0,0,0,.06);--shadow-selected:0 0 0 3px rgba(17,17,17,.12),0 14px 32px rgba(0,0,0,.1);--ok-ink:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--ok-dot:#10b981;--ok-ring:rgba(16,185,129,.2);--warn-ink:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--warn-dot:#f59e0b;--err-ink:#be123c;--err-bg:#fff1f2;--err-border:#fecdd3;--err-dot:#e11d48;--info-dot:#3b82f6;--neutral-dot:#9ca3af;font:14px/1.5 var(--font-sans);color:var(--ink);background:var(--base)}
:root[data-theme="dark"]{color-scheme:dark;--base:#0c0c0d;--panel:#151517;--raised:#1d1d20;--hover:#252529;--dot:#262629;--line:#27272a;--line-strong:#3a3a3f;--ink:#f5f5f5;--muted:#a1a1aa;--subtle:#71717a;--inv-bg:#f5f5f5;--inv-ink:#0c0c0d;--thumb-bg:#09090b;--shadow-sm:0 2px 8px rgba(0,0,0,.35);--shadow-card:0 2px 6px rgba(0,0,0,.45),0 14px 30px rgba(0,0,0,.5);--shadow-selected:0 0 0 3px rgba(255,255,255,.18),0 16px 36px rgba(0,0,0,.65);--ok-ink:#34d399;--ok-bg:rgba(16,185,129,.14);--ok-border:rgba(52,211,153,.3);--ok-dot:#34d399;--ok-ring:rgba(52,211,153,.22);--warn-ink:#fbbf24;--warn-bg:rgba(245,158,11,.14);--warn-border:rgba(251,191,36,.3);--warn-dot:#fbbf24;--err-ink:#fda4af;--err-bg:rgba(244,63,94,.16);--err-border:rgba(251,113,133,.32);--err-dot:#fb7185;--info-dot:#60a5fa;--neutral-dot:#71717a}
*{box-sizing:border-box}body{width:min(100% - 28px,1560px);margin:14px auto 24px;-webkit-font-smoothing:antialiased}a{color:inherit;text-underline-offset:3px}
button,summary{cursor:pointer;font:inherit}button{padding:6px 12px;border-radius:8px;color:var(--inv-ink);background:var(--inv-bg);border:1px solid var(--inv-bg);font-size:12px;font-weight:600}
#theme-toggle{background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:500}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line);padding-bottom:11px;margin-bottom:14px}
.brand{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--ink)}.brand img{margin:0;border-radius:6px}
.kicker,dt,.muted,.trigger,.path p{color:var(--muted)}.kicker,.pair>span{font:10.5px/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.05em}
h1,h2,h3,p,figure,dl,dd{margin:0}h1{font-size:clamp(20px,2.2vw,26px);line-height:1.15;letter-spacing:-.025em;font-weight:650;margin:4px 0 2px}
h2{font-size:17px;line-height:1.25;font-weight:650;letter-spacing:-.015em;margin:3px 0}p+p{margin-top:5px}
.flow-shell{display:grid;grid-template-columns:minmax(0,1fr) clamp(380px,31vw,470px);gap:14px;height:calc(100dvh - 118px);min-height:520px;align-items:stretch}
.navigator,#walkthrough{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-sm);overflow:hidden;height:100%;display:flex;flex-direction:column}
.navigator .path{flex:1;min-height:0;display:flex;flex-direction:column}
#walkthrough{overflow-y:auto;scrollbar-width:thin}
.walk-bar{padding:12px 16px 0;display:flex;justify-content:flex-end;flex:none}
.state{padding:12px 16px 18px;overflow-wrap:anywhere}.state h2:focus{outline:0}.trigger{font-size:12px;margin:8px 0 10px;padding:8px 11px;border-radius:10px;background:var(--raised);border:1px solid var(--line);color:var(--ink)}
.pair{background:var(--raised);border:1px solid var(--line);border-radius:10px;padding:8px 11px;margin:8px 0}.pair>span{display:block;color:var(--subtle);margin-bottom:3px}.pair s{font-family:var(--font-mono);font-size:11px;color:var(--muted);padding:1px 6px;border-radius:5px;background:var(--panel);border:1px solid var(--line)}.pair strong{font-family:var(--font-mono);font-size:11px;color:var(--inv-ink);background:var(--inv-bg);padding:2px 7px;border-radius:5px}
figure{background:var(--thumb-bg);border:1px solid var(--line-strong);border-radius:11px;text-align:center;margin:10px 0;padding:8px}img{display:block;max-width:100%;max-height:min(42dvh,380px);margin:auto;object-fit:contain;border-radius:6px}
.evidence{margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--raised)}.evidence summary{font-size:12px;font-weight:550;color:var(--ink)}
.evidence dl{margin:8px 0 0;border:1px solid var(--line);border-radius:8px;background:var(--panel);overflow:hidden}.evidence dl>div{display:grid;grid-template-columns:1fr 1.5fr;gap:10px;border-top:1px solid var(--line);padding:6px 10px;font-size:12px}.evidence dl>div:first-child{border-top:0}.evidence dd{font-family:var(--font-mono);font-size:11px;text-align:right}
ul{font-size:12px;margin:8px 0 0;padding-left:18px}li{margin:3px 0}
.moves{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.moves a{padding:6px 11px;border-radius:8px;border:1px solid var(--line-strong);background:var(--panel);text-decoration:none;font-size:12px;font-weight:550}.moves a:hover{background:var(--hover)}
article{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px;margin-bottom:14px;box-shadow:var(--shadow-sm)}
.captures{display:flex;gap:16px;flex-wrap:wrap;margin:10px 0}.captures>div{flex:1 1 260px;min-width:0}.captures h3{font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px}
[hidden]{display:none!important}
@media(max-width:1040px){.flow-shell{grid-template-columns:minmax(0,1fr);height:auto;min-height:0}.navigator,#walkthrough{height:auto;overflow:visible}}
@media print{.flow-shell{display:block;height:auto}.navigator,#play,#theme-toggle,.moves{display:none!important}.state[hidden]{display:block!important}.state,figure{break-inside:avoid}}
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
  <header><div><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p class="muted">Read-only walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></div><button id="theme-toggle" type="button" hidden>Dark</button></header>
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
