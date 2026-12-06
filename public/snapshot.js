import { escape, safeImage, primaryPath, focusFrame, mainOrigin, mapView, checkLabel, keyChange } from './walkthrough.js';
import { mountFlowMap } from './graph-controls.js';

function includedPaths({ flow, scenario }) {
  const main = primaryPath(flow);
  return scenario === main ? [main, ...flow.scenarios.filter(path => path !== main)] : [main, scenario];
}
function scopeText(context) {
  const { flow, scenario, frame, view } = context;
  if (view === 'example') return 'Includes the baseline and modified screenshots from the tested comparison.';
  if (view === 'changes') return 'Includes the captured differences for this journey and their available before-and-after screenshots.';
  const paths = includedPaths(context);
  const scope = scenario !== primaryPath(flow) ? 'this alternate path and the main path' :
    paths.length > 1 ? `the main path and ${paths.length - 1} alternate ${paths.length === 2 ? 'path' : 'paths'}` : 'the main path';
  return `Opens at “${frame.title}”. Includes ${scope}, with screenshots and check results.`;
}
const when = timestamp => timestamp ? new Date(timestamp).toLocaleString() : '';
const pair = field => `<div class="pair"><span>${escape(field.name)}</span><div><s>${escape(field.from || 'Empty')}</s><b aria-hidden="true"> → </b><strong>${escape(field.to || 'Empty')}</strong></div></div>`;

async function embedImage(path, type) {
  if (path.startsWith('data:' + type + ';base64,')) return path;
  const response = await fetch(path);
  if (!response.ok || !response.headers.get('content-type')?.startsWith(type)) throw Error('A walkthrough image could not be included. Try downloading again.');
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(Error('A walkthrough image could not be read.'));
    reader.readAsDataURL(blob);
  });
}
async function embedImages(paths, assetURL) {
  const unique = [...new Set(paths.map(safeImage).filter(Boolean))];
  return new Map(await Promise.all(unique.map(async path => [path, await embedImage(assetURL(path), 'image/jpeg')])));
}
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
    if (focus) active.querySelector('h2').focus({preventScroll:true});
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
    if (!node || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const current = document.getElementById(node.hash.slice(1));
    const track = sections.filter(s => s.dataset.path === current.dataset.path);
    const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
    const next = track[track.indexOf(current) + delta];
    if (next) {
      stop(); go(next.id, false);
      document.querySelector('[data-map]:not([hidden]) .node[aria-current=step]')?.focus({preventScroll:true});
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
  const target = step => `step-${pathIndex}-${step}`;
  const move = (step, label) => `<a data-jump href="#${target(step)}">${label}</a>`;
  return `<section class="state" data-step data-path="${pathIndex}" id="${target(index)}"${start ? ' data-start' : ''}>
    <p class="kicker">${escape(path.title)} · State ${index + 1} of ${path.frames.length}</p>
    <h2 tabindex="-1">${escape(frame.title)}</h2><p class="trigger">${escape(frame.trigger)}</p>${outcome ? `<p>${escape(outcome)}</p>` : ''}${change ? pair(change) : ''}
    ${captureImage(images, frame.image, 'Captured screen for ' + frame.title)}
    <details class="evidence"><summary>${escape(checkLabel(frame))} · Inspect evidence</summary>
      ${frame.reason ? `<p>${escape(frame.reason)}</p>` : ''}<dl>${facts.map(([name,value]) =>
        `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
      ${frame.checks?.length ? `<ul>${frame.checks.map(check => `<li>${check.passed ? 'Matched' : 'Did not match'} · ${escape(check.label)}. Expected ${escape(check.expected)}. Observed ${escape(check.actual || 'empty')}.</li>`).join('')}</ul>` : ''}
    </details><nav class="moves" aria-label="Step through ${escape(path.title)}">
      ${index > 0 ? move(index - 1, '← Previous state') : ''}${index + 1 < path.frames.length ? move(index + 1, 'Next state →') : ''}</nav></section>`;
}
function mapContent(context, paths, images) {
  const { flow, scenario, frame } = context;
  const maps = paths.map((path, index) => {
    const template = document.createElement('template');
    template.innerHTML = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), 'journey-map-' + index, {
      assetURL: src => images.get(src) || '',
      showDensityToggle: false,
      showAllToggle: false
    });
    for (const button of template.content.querySelectorAll('button[data-frame], button[data-case]')) {
      const track = paths.find(item => item.id === (button.dataset.track || button.dataset.case));
      const step = button.dataset.frame || (track === paths[0] && mainOrigin(track, path)?.id) || focusFrame(track).id;
      const anchor = document.createElement('a');
      anchor.className = button.className;
      if (button.title) anchor.title = button.title;
      for (const attr of ['style', 'data-from', 'data-to', 'data-track', 'data-tracks']) {
        if (button.hasAttribute(attr)) anchor.setAttribute(attr, button.getAttribute(attr));
      }
      anchor.dataset.jump = '';
      anchor.href = '#step-' + paths.indexOf(track) + '-' + track.frames.findIndex(item => item.id === step);
      if (button.hasAttribute('aria-label')) anchor.setAttribute('aria-label', button.getAttribute('aria-label'));
      if (button.classList.contains('fork-choice') && track === path) anchor.setAttribute('aria-current', 'true');
      anchor.append(...button.childNodes);
      button.replaceWith(anchor);
    }
    return `<div class="path" data-map="${index}" id="path-${index}"${path === scenario ? '' : ' hidden'}>${template.innerHTML}</div>`;
  }).join('');
  return `<div class="flow-shell"><nav aria-label="Walkthrough paths" id="paths" class="navigator">${maps}</nav>
    <main id="walkthrough"><div class="walk-bar"><button id="play" type="button" hidden>Play walkthrough</button></div>${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, images))).join('')}</main></div>`;
}
function comparisonContent(context, changes, images) {
  if (!changes.length) return `<main><h2>${context.previous ? 'No behavior changes' : 'First capture recorded'}</h2>
    <p>${context.previous ? 'The observed values and transitions match the previous capture.' : 'This is the first available capture for this journey.'}</p></main>`;
  return `<main>${changes.map(change => `<article><h2>${escape(change.title)}${change.state ? ' / ' + escape(change.state) : ''}</h2>
    ${change.fields.map(pair).join('')}<div class="captures">${[[context.view === 'example' ? 'Baseline' : 'Before', change.beforeImage],
    [context.view === 'example' ? 'Modified copy' : 'After', change.afterImage]].filter(([, path]) => path).map(([label, path]) =>
    `<div><h3>${label}</h3>${captureImage(images, path, label + ' capture of ' + change.title)}</div>`).join('')}</div></article>`).join('')}</main>`;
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
export async function createSnapshot(context) {
  const { flow, scenario, view, example } = context;
  const isMap = view === 'map', isExample = view === 'example';
  const paths = isMap ? includedPaths(context) : [];
  const changes = isExample ? [example] : context.changes;
  const screenshots = isMap ? paths.flatMap(path => path.frames.map(frame => frame.image)) :
    changes.flatMap(change => [change.beforeImage, change.afterImage]);
  const assetURL = context.assetURL || (path => path);
  const [images, mark, mapStyles] = await Promise.all([embedImages(screenshots, assetURL), embedImage(assetURL('/mark.svg'), 'image/svg+xml').catch(() => null),
    isMap ? document.querySelector('#flow-map-style')?.textContent ?? fetch('/flow-map.css').then(response => {
      if (!response.ok) throw Error('The flow map stylesheet could not be included.');
      return response.text();
    }) : '']);
  const title = isMap ? flow.title : isExample ? example.title : 'What changed in ' + flow.title + '?';
  const time = when(isExample ? example.captured : flow.captured);
  const body = isMap ? mapContent(context, paths, images) : comparisonContent(context, changes, images);
  const script = isMap ? `(${snapshotReader.toString()})(${mountFlowMap.toString()});`.replace(/\r\n?/g, '\n') : '';
  const digest = script ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)) : null;
  const scriptPolicy = digest ? "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(digest))) + "'" : "'none'";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(title)} · Flow Atlas</title><style>${sheet}\n${mapStyles}</style></head><body>
  <header><div><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p class="muted">${isExample ? 'Tested comparison · ' : ''}Read-only walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></div><button id="theme-toggle" type="button" hidden>Dark</button></header>
  ${body}${script ? `<script>${script}</script>` : ''}</body></html>`;
  return { blob: new Blob([html], {type:'text/html;charset=utf-8'}), name: `flow-atlas-${flow.id}-${isMap ? scenario.id : view}.html` };
}

export function openShare(context) {
  const dialog = document.querySelector('#share-dialog'), download = dialog.querySelector('#download');
  const status = dialog.querySelector('#share-status');
  dialog.querySelector('#share-title').textContent = context.view === 'map' ? context.scenario.title : context.view === 'example' ? context.example.title : context.flow.title + ' changes';
  dialog.querySelector('#share-scope').textContent = scopeText(context);
  status.textContent = '';
  dialog.querySelector('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(context.href); status.textContent = 'Local link copied.'; }
    catch { status.textContent = context.href; }
  };
  download.disabled = false;
  download.onclick = async () => {
    download.disabled = true; status.textContent = 'Packaging the screenshots…';
    try {
      const { blob, name } = await createSnapshot(context);
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      status.textContent = 'Walkthrough ready. Open the downloaded HTML in a browser.';
    } catch (error) { status.textContent = error.message || 'The download could not be prepared. Try again.'; }
    finally { download.disabled = false; }
  };
  dialog.showModal(); download.focus();
}
