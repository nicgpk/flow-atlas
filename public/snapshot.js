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
    template.innerHTML = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), 'journey-map-' + index);
    for (const button of template.content.querySelectorAll('button[data-frame], button[data-case]')) {
      const track = paths.find(item => item.id === (button.dataset.track || button.dataset.case));
      const step = button.dataset.frame || (track === paths[0] && mainOrigin(track, path)?.id) || focusFrame(track).id;
      const anchor = document.createElement('a');
      anchor.className = button.className;
      if (button.title) anchor.title = button.title;
      anchor.dataset.jump = '';
      anchor.href = '#step-' + paths.indexOf(track) + '-' + track.frames.findIndex(item => item.id === step);
      if (button.hasAttribute('aria-label')) anchor.setAttribute('aria-label', button.getAttribute('aria-label'));
      if (button.classList.contains('fork-choice') && track === path) anchor.setAttribute('aria-current', 'true');
      anchor.append(...button.childNodes);
      button.replaceWith(anchor);
    }
    return `<div class="path" data-map="${index}" id="path-${index}"${path === scenario ? '' : ' hidden'}>${template.innerHTML}</div>`;
  }).join('');
  return `<nav aria-label="Walkthrough paths" id="paths" class="navigator">${maps}</nav>
    <main id="walkthrough"><button id="play" type="button" hidden>Play walkthrough</button>${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, images))).join('')}</main>`;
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
  <header><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p>${isExample ? 'Tested comparison · ' : ''}Read-only walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></header>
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
