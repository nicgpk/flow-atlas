import { escape, safeImage, primaryPath, focusFrame, mainOrigin, mapView, checkLabel, keyChange, normalizeText, summarizeValue, splitPathTitle } from './walkthrough.js';
import { mountFlowMap } from './graph-controls.js';
import { buildHitMapStore, buildReproSteps, createFeedbackRuntime, offlinePinOverlaysMarkup, offlinePinStyles, pinCountMap } from './feedback.js';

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

function pair(field, interactive = true) {
  const from = summarizeValue(field.from, { maxLen: 84 });
  const to = summarizeValue(field.to, { maxLen: 84, matchHint: field.hint || '' });
  const extra = interactive && (from.truncated || to.truncated)
    ? `<button type="button" class="inline-toggle" data-toggle-next aria-expanded="false">Show full diff</button><div class="pair-full" hidden><div><small>Before</small><p>${escape(from.full || 'Empty')}</p></div><div><small>After</small><p>${escape(to.full || 'Empty')}</p></div></div>`
    : '';
  return `<div class="pair"><span>${escape(field.name)}</span><div class="pair-row"><s${from.truncated ? ` title="${escape(from.full)}"` : ''}>${escape(from.text)}</s><b aria-hidden="true"> → </b><strong${to.truncated ? ` title="${escape(to.full)}"` : ''}>${escape(to.text)}</strong></div>${extra}</div>`;
}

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
function buildImageStore(images) {
  const imageIds = new Map();
  const store = {};
  let nextId = 0;
  for (const [key, dataUri] of images) {
    const id = 'img-' + nextId++;
    imageIds.set(key, id);
    store[id] = dataUri;
  }
  return { imageIds, storeJson: JSON.stringify(store).replace(/</g, '\\u003c') };
}
function captureImage(images, path, title) {
  const src = images.get(path);
  return src ? `<figure><img src="${src}" alt="${escape(title)}"></figure>` : '<p class="muted">No screenshot was captured for this state.</p>';
}
function captureStepImage(imageIds, path, title) {
  const id = imageIds.get(path);
  return id
    ? `<figure class="shot-figure" data-zoom-figure tabindex="0" role="button" aria-label="Expand screenshot: ${escape(title)}" title="Click to expand screenshot"><img data-img="${escape(id)}" alt="${escape(title)}"><span class="shot-expand-hint" aria-hidden="true">Expand</span></figure>`
    : '<p class="muted">No screenshot was captured for this state.</p>';
}
function snapshotReader(mountMap, createFeedback) {
  const imgStore = JSON.parse(document.querySelector('#atlas-images')?.textContent || '{}');
  const hitMaps = JSON.parse(document.querySelector('#atlas-hitmaps')?.textContent || '{}');
  const seedFeedback = JSON.parse(document.querySelector('#atlas-feedback')?.textContent || '{"pins":[]}');
  const fb = typeof createFeedback === 'function' ? createFeedback() : null;
  const storageKey = 'flow-atlas-offline-pins:' + (seedFeedback.flowId || 'flow') + ':' + (seedFeedback.captureId || '0');
  let pins = Array.isArray(seedFeedback.pins) ? seedFeedback.pins.slice() : [];
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || 'null');
    if (stored && Array.isArray(stored.pins)) pins = stored.pins;
  } catch {}
  let feedbackFilter = 'open';
  let toastTimer;
  function notify(text) {
    const el = document.querySelector('#toast');
    if (!el) return;
    el.textContent = text;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
  }
  function persistPins() {
    try { localStorage.setItem(storageKey, JSON.stringify({ version: 1, updated: new Date().toISOString(), pins })); } catch {}
  }
  async function copyText(text, message) {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      notify(message || 'Copied to clipboard.');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      notify(ok ? (message || 'Copied to clipboard.') : 'Could not copy automatically.');
    }
  }
  function downloadPinsJson() {
    const blob = new Blob([JSON.stringify({ version: 1, updated: new Date().toISOString(), pins }, null, 2) + '\n'], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: (seedFeedback.flowId || 'flow-atlas') + '-feedback.json' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notify('Feedback JSON downloaded.');
  }
  function hydrate(scope) {
    if (!scope) return;
    for (const img of scope.querySelectorAll('img[data-img]')) {
      const src = imgStore[img.dataset.img];
      if (src) img.src = src;
      delete img.dataset.img;
    }
  }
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
  const playLbl = play?.querySelector('.play-lbl');
  const playIco = play?.querySelector('.play-ico');
  const links = [...document.querySelectorAll('[data-jump].node, .moves [data-jump]')];
  const maps = [...document.querySelectorAll('[data-map]')];
  const graphs = new Map();
  let active, timer;
  const lightbox = document.querySelector('#lightbox');
  const pinLightbox = fb?.mountPinLightbox(lightbox, {
    getPins(ctx) {
      return pins.filter(p => p.scenarioId === ctx.scenarioId && p.stepId === ctx.stepId);
    },
    getFlowOpenCount() {
      return pins.filter(p => p.status !== 'resolved').length;
    },
    onCreatePin(payload) {
      const now = new Date().toISOString();
      const pin = {
        id: 'pin_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
        ...payload,
        status: 'open',
        resolution: '',
        createdAt: now,
        updatedAt: now
      };
      pins = [...pins, pin];
      persistPins();
      syncFeedback();
      notify('Pin saved in this browser.');
      return pin;
    },
    onUpdatePin(id, patch) {
      const now = new Date().toISOString();
      pins = pins.map(p => p.id === id ? { ...p, ...patch, updatedAt: now } : p);
      persistPins();
      syncFeedback();
    },
    onDeletePin(id) {
      pins = pins.filter(p => p.id !== id);
      persistPins();
      syncFeedback();
      notify('Pin deleted.');
    },
    onCopyPin(pin) {
      const flowSources = Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined;
      return copyText(fb.formatFeedbackMarkdown([pin], { includeResolved: true, flowSources }), 'Pin copied for Agent.');
    },
    onCopyFlow() {
      const flowSources = Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined;
      return copyText(fb.formatFeedbackMarkdown(pins, { flowSources }), 'Open pins copied for Agent.');
    },
    onStepMove(delta, ctx) {
      const track = sections.filter(s => s.dataset.scenarioId === ctx.scenarioId);
      const idx = track.findIndex(s => s.dataset.stepId === ctx.stepId);
      const next = track[idx + delta];
      if (!next) return;
      go(next.id, false);
      openSectionZoom(next);
    }
  });
  function syncNodeBadges() {
    if (!fb) return;
    const counts = fb.pinCountMap(pins, seedFeedback.flowId);
    for (const node of document.querySelectorAll('.node[data-frame]')) {
      const badge = node.querySelector('[data-pin-badge]');
      if (!badge) continue;
      const tracks = (node.dataset.tracks || '').split(/\s+/).filter(Boolean).map(id => {
        try { return decodeURIComponent(id); } catch { return id; }
      });
      const count = fb.countNodeOpenPins(counts, tracks.length ? tracks : [node.dataset.track || ''], node.dataset.frame || '');
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const label = `${count} open ${count === 1 ? 'pin' : 'pins'}`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
  }
  function renderDrawer() {
    const btn = document.querySelector('#feedback-btn');
    const drawer = document.querySelector('#feedback-drawer');
    const openPins = pins.filter(p => p.status !== 'resolved');
    const resolvedPins = pins.filter(p => p.status === 'resolved');
    if (btn) {
      btn.hidden = false;
      btn.innerHTML = openPins.length ? `Feedback <span class="pin-count-pill">${openPins.length}</span>` : 'Feedback';
    }
    if (!drawer) return;
    const sub = document.querySelector('#feedback-drawer-sub');
    if (sub) sub.textContent = `${seedFeedback.flowTitle || ''} · ${openPins.length} open`;
    const tabOpen = document.querySelector('#feedback-tab-open');
    const tabRes = document.querySelector('#feedback-tab-resolved');
    if (tabOpen) { tabOpen.textContent = `Open (${openPins.length})`; tabOpen.setAttribute('aria-pressed', String(feedbackFilter === 'open')); }
    if (tabRes) { tabRes.textContent = `Resolved (${resolvedPins.length})`; tabRes.setAttribute('aria-pressed', String(feedbackFilter === 'resolved')); }
    const copyAll = document.querySelector('#feedback-copy-all');
    if (copyAll) { copyAll.disabled = openPins.length === 0; copyAll.textContent = openPins.length ? `Copy for Agent (${openPins.length})` : 'Copy for Agent'; }
    const dlJson = document.querySelector('#feedback-download-json');
    if (dlJson) dlJson.disabled = pins.length === 0;
    const list = document.querySelector('#feedback-drawer-list');
    if (!list) return;
    const shown = feedbackFilter === 'resolved' ? resolvedPins : openPins;
    if (!shown.length) {
      list.innerHTML = feedbackFilter === 'resolved'
        ? '<p class="pin-empty">No resolved pins yet.</p>'
        : '<p class="pin-empty">No open pins yet. Expand any screenshot to drop pins and copy feedback for your coding agent.</p>';
      return;
    }
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    list.innerHTML = shown.map((pin, idx) => {
      const brief = pin.element && fb ? fb.formatElementBrief(pin.element) : `(${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`;
      const isResolved = pin.status === 'resolved';
      return `<article class="drawer-pin-card${isResolved ? ' is-resolved' : ''}">
        <button type="button" class="drawer-pin-jump" data-drawer-jump="${esc(pin.id)}">
          <div class="drawer-pin-meta"><span class="pin-badge">${idx + 1}</span><strong>${esc(pin.stepTitle || pin.stepId)}</strong><span class="drawer-pin-path">${esc(pin.pathTitle || pin.scenarioId)}</span></div>
          <p class="drawer-pin-note">${esc(pin.note)}</p>
          <span class="pin-el-pill">${esc(brief)}</span>
        </button>
        <div class="pin-card-actions">
          <button type="button" class="pin-mini-btn" data-drawer-toggle="${esc(pin.id)}">${isResolved ? 'Reopen' : 'Resolve'}</button>
          <button type="button" class="pin-mini-btn" data-drawer-copy="${esc(pin.id)}">Copy</button>
          <button type="button" class="pin-mini-btn is-danger" data-drawer-delete="${esc(pin.id)}">Delete</button>
        </div>
      </article>`;
    }).join('');
  }
  function syncFeedback() {
    syncNodeBadges();
    renderDrawer();
    pinLightbox?.refresh();
  }
  function openSectionZoom(section, focusPinId = null) {
    if (!section) return;
    hydrate(section);
    const img = section.querySelector('figure img');
    if (!img?.src) return;
    stop();
    const imgId = section.dataset.imgId || '';
    let viewport = null;
    let repro = [];
    try { viewport = section.dataset.viewport ? JSON.parse(section.dataset.viewport) : null; } catch {}
    try { repro = section.dataset.repro ? JSON.parse(section.dataset.repro) : []; } catch {}
    const track = sections.filter(s => s.dataset.scenarioId === section.dataset.scenarioId);
    const stepIndex = track.indexOf(section);
    pinLightbox?.open({
      src: img.src,
      title: section.dataset.stepTitle || section.querySelector('h2')?.textContent || img.alt,
      pinnable: true,
      pinMode: true,
      focusPinId,
      stepIndex,
      stepTotal: track.length,
      flowId: seedFeedback.flowId || 'flow',
      flowTitle: seedFeedback.flowTitle || document.title,
      scenarioId: section.dataset.scenarioId || 'main',
      pathTitle: section.dataset.pathTitle || '',
      stepId: section.dataset.stepId || section.id,
      stepTitle: section.dataset.stepTitle || section.querySelector('h2')?.textContent || '',
      pageUrl: section.dataset.pageUrl || '',
      viewport,
      repro,
      elements: Array.isArray(hitMaps[imgId]) ? hitMaps[imgId] : []
    });
  }
  const fbBtn = document.querySelector('#feedback-btn');
  const fbDrawer = document.querySelector('#feedback-drawer');
  const setDrawer = open => {
    if (!fbDrawer || !fbBtn) return;
    fbDrawer.hidden = !open;
    fbBtn.setAttribute('aria-expanded', String(open));
    if (open) renderDrawer();
  };
  fbBtn?.addEventListener('click', () => setDrawer(fbDrawer?.hidden));
  document.querySelector('#feedback-drawer-close')?.addEventListener('click', () => setDrawer(false));
  document.querySelector('#feedback-copy-all')?.addEventListener('click', () => {
    if (!fb) return;
    const flowSources = Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined;
    void copyText(fb.formatFeedbackMarkdown(pins, { flowSources }), 'Open pins copied for Agent.');
  });
  document.querySelector('#feedback-download-json')?.addEventListener('click', downloadPinsJson);
  fbDrawer?.addEventListener('click', event => {
    const filterBtn = event.target.closest('[data-feedback-filter]');
    if (filterBtn) { feedbackFilter = filterBtn.dataset.feedbackFilter; renderDrawer(); return; }
    const jumpBtn = event.target.closest('[data-drawer-jump]');
    if (jumpBtn) {
      const pin = pins.find(p => p.id === jumpBtn.dataset.drawerJump);
      if (!pin) return;
      const targetSec = sections.find(s => s.dataset.scenarioId === pin.scenarioId && s.dataset.stepId === pin.stepId);
      if (targetSec) { setDrawer(false); go(targetSec.id, false); openSectionZoom(targetSec, pin.id); }
      return;
    }
    const tog = event.target.closest('[data-drawer-toggle]');
    if (tog) {
      const pin = pins.find(p => p.id === tog.dataset.drawerToggle);
      if (pin) {
        const now = new Date().toISOString();
        pins = pins.map(p => p.id === pin.id ? { ...p, status: p.status === 'resolved' ? 'open' : 'resolved', updatedAt: now } : p);
        persistPins(); syncFeedback();
      }
      return;
    }
    const cp = event.target.closest('[data-drawer-copy]');
    if (cp && fb) {
      const pin = pins.find(p => p.id === cp.dataset.drawerCopy);
      if (pin) void copyText(fb.formatFeedbackMarkdown([pin], { includeResolved: true }), 'Pin copied for Agent.');
      return;
    }
    const del = event.target.closest('[data-drawer-delete]');
    if (del) {
      pins = pins.filter(p => p.id !== del.dataset.drawerDelete);
      persistPins(); syncFeedback(); notify('Pin deleted.');
    }
  });
  function setPlayState(playing) {
    if (!play) return;
    const label = playing ? 'Pause walkthrough' : 'Play walkthrough';
    if (playLbl) playLbl.textContent = label;
    else play.textContent = label;
    if (playIco) playIco.textContent = playing ? '❚❚' : '▶';
  }
  function stop() {
    clearTimeout(timer); timer = undefined;
    setPlayState(false);
  }
  function show(id, focus) {
    active = sections.find(section => section.id === id) || sections.find(section => section.hasAttribute('data-start')) || sections[0];
    for (const section of sections) {
      section.hidden = section !== active;
      if (section.dataset.path === active.dataset.path) hydrate(section);
    }
    for (const link of links) {
      if (link.hash === '#' + active.id) link.setAttribute('aria-current', 'step');
      else link.removeAttribute('aria-current');
    }
    for (const map of maps) {
      map.hidden = map.dataset.map !== active.dataset.path;
      if (!map.hidden) {
        hydrate(map);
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
  window.addEventListener('beforeprint', () => hydrate(document));
  for (const link of document.querySelectorAll('[data-jump]')) link.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault(); stop();
    const stepId = link.hash.slice(1);
    go(stepId, true);
    if (event.target.closest('[data-pin-badge]')) {
      const step = document.getElementById(stepId);
      if (step) openSectionZoom(step);
    }
  });
  document.addEventListener('click', event => {
    const toggle = event.target.closest('[data-toggle-next]');
    if (toggle) {
      const panel = toggle.nextElementSibling;
      if (panel) {
        panel.hidden = !panel.hidden;
        toggle.setAttribute('aria-expanded', String(!panel.hidden));
        const closed = toggle.dataset.labelClosed || 'Show full diff';
        const open = toggle.dataset.labelOpen || 'Hide full diff';
        toggle.textContent = panel.hidden ? closed : open;
      }
      return;
    }
    const fig = event.target.closest('[data-zoom-figure]');
    if (fig) {
      openSectionZoom(fig.closest('[data-step]') || active);
      return;
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    const inside = el => Boolean(el && (el.contains(event.target) || path.includes(el)));
    if (fbDrawer && !fbDrawer.hidden && !inside(fbDrawer) && !inside(fbBtn) && !inside(themeBtn) && !lightbox?.open) {
      setDrawer(false);
    }
  });
  document.addEventListener('dblclick', event => {
    const node = event.target.closest('.node[data-jump]');
    if (!node) return;
    const step = document.getElementById(node.hash.slice(1));
    if (step) openSectionZoom(step);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && fbDrawer && !fbDrawer.hidden && !lightbox?.open) {
      setDrawer(false);
      fbBtn?.focus();
      return;
    }
    const fig = event.target.closest('[data-zoom-figure]');
    if (fig && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      openSectionZoom(fig.closest('[data-step]') || active);
      return;
    }
    const node = event.target.closest('.node[data-jump]');
    if (node && ['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const current = document.getElementById(node.hash.slice(1));
      const track = sections.filter(s => s.dataset.path === current.dataset.path);
      const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
      const next = track[track.indexOf(current) + delta];
      if (next) {
        stop(); go(next.id, false);
        document.querySelector('[data-map]:not([hidden]) .node[aria-current=step]')?.focus({preventScroll:true});
      }
      return;
    }
    if (event.defaultPrevented || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!['ArrowLeft','ArrowRight'].includes(event.key)) return;
    if (event.target.closest('input, textarea, select, [contenteditable], dialog[open], .path-menu-pop')) return;
    const track = sections.filter(s => s.dataset.path === active?.dataset.path);
    const delta = event.key === 'ArrowLeft' ? -1 : 1;
    const next = track[track.indexOf(active) + delta];
    if (next) { event.preventDefault(); stop(); go(next.id, false); }
  });
  if (play) {
    play.hidden = false;
    play.onclick = () => {
      if (timer !== undefined) { stop(); return; }
      const frames = sections.filter(section => section.dataset.path === active.dataset.path && section.querySelector('figure img'));
      if (!frames.length) return;
      let index = 0;
      function next() {
        show(frames[index++].id, false);
        if (index < frames.length) { setPlayState(true); timer = setTimeout(next, 1600); }
        else stop();
      }
      next();
    };
  }
  syncFeedback();
  show(location.hash.slice(1), false);
  if (window.innerWidth > 1040) window.scrollTo(0, 0);
}
function factRows(entries) {
  return `<dl>${entries.map(([name, value]) => {
    const clean = normalizeText(value);
    const isLong = clean.length > 140;
    const summary = isLong ? summarizeValue(clean, { maxLen: 140 }) : { text: clean };
    return `<div class="${isLong ? 'is-long' : ''}"><dt>${escape(name)}</dt><dd>${escape(summary.text)}${isLong ? `<button type="button" class="inline-toggle" data-toggle-next data-label-closed="Expand" data-label-open="Collapse" aria-expanded="false">Expand</button><div class="dd-full" hidden>${escape(clean)}</div>` : ''}</dd></div>`;
  }).join('')}</dl>`;
}
function framePage(path, frame, pathIndex, index, start, imageIds) {
  const prior = path.frames[index - 1], change = keyChange(prior, frame);
  const outcome = change ? '' : frame.facts?.Feedback;
  const checkedLabels = new Set((frame.checks || []).map(c => c.label));
  const priorFacts = prior?.facts || {};
  const allFacts = Object.entries(frame.facts || {}).filter(([, value]) => value !== '');
  const activeFacts = [];
  const quietFacts = [];
  for (const entry of allFacts) {
    const [name, value] = entry;
    const isRelevant = checkedLabels.has(name) || value !== 'false' || (Object.hasOwn(priorFacts, name) && priorFacts[name] !== value);
    if (isRelevant) activeFacts.push(entry);
    else quietFacts.push(entry);
  }
  const target = step => `step-${pathIndex}-${step}`;
  const move = (step, label) => `<a data-jump href="#${target(step)}">${label}</a>`;
  const distinctTrigger = normalizeText(frame.trigger) && normalizeText(frame.trigger) !== normalizeText(frame.title) ? normalizeText(frame.trigger) : '';
  const pathParts = splitPathTitle(path.title);
  const quietBlock = quietFacts.length
    ? `<button type="button" class="inline-toggle quiet-toggle" data-toggle-next data-label-closed="Show ${quietFacts.length} inactive flags (false)" data-label-open="Hide ${quietFacts.length} inactive flags" aria-expanded="false">Show ${quietFacts.length} inactive flags (false)</button><div class="quiet-facts" hidden>${factRows(quietFacts)}</div>`
    : '';
  const imgId = imageIds.get(frame.image) || '';
  const reproJson = JSON.stringify(buildReproSteps(path, frame));
  const viewportJson = frame.viewport ? JSON.stringify(frame.viewport) : '';
  return `<section class="state" data-step data-path="${pathIndex}" data-scenario-id="${escape(path.id)}" data-step-id="${escape(frame.id)}" data-path-title="${escape(path.title)}" data-step-title="${escape(frame.title)}" data-img-id="${escape(imgId)}" data-page-url="${escape(frame.pageUrl || '')}" data-viewport="${escape(viewportJson)}" data-repro="${escape(reproJson)}" id="${target(index)}"${start ? ' data-start' : ''}>
    <p class="kicker" title="${escape(path.title)}">${escape(pathParts.primary)} · State ${index + 1} of ${path.frames.length}</p>
    ${pathParts.detail ? `<p class="path-sub">${escape(pathParts.detail)}</p>` : ''}
    <h2 tabindex="-1">${escape(frame.title)}</h2>${distinctTrigger ? `<p class="trigger">${escape(distinctTrigger)}</p>` : ''}${outcome ? `<p>${escape(summarizeValue(outcome, { maxLen: 160 }).text)}</p>` : ''}${change ? pair(change) : ''}
    ${captureStepImage(imageIds, frame.image, 'Captured screen for ' + frame.title)}
    <details class="evidence"><summary>${escape(checkLabel(frame))} · Inspect evidence</summary>
      ${frame.reason ? `<p>${escape(frame.reason)}</p>` : ''}${activeFacts.length ? factRows(activeFacts) : ''}${quietBlock}
      ${frame.checks?.length ? `<ul>${frame.checks.map(check => `<li>${check.passed ? 'Matched' : 'Did not match'} · ${escape(check.label)}. Expected ${escape(check.expected)}. Observed ${escape(summarizeValue(check.actual || 'empty', { maxLen: 120 }).text)}.</li>`).join('')}</ul>` : ''}
      ${!frame.reason && !allFacts.length && !frame.checks?.length ? '<p class="muted">No observed fields or checks configured for this step.</p>' : ''}
    </details><nav class="moves" aria-label="Step through ${escape(path.title)}">
      ${index > 0 ? move(index - 1, '← Previous state') : ''}${index + 1 < path.frames.length ? move(index + 1, 'Next state →') : ''}</nav></section>`;
}
function mapContent(context, paths, imageIds, pinCounts) {
  const { flow, scenario, frame } = context;
  const maps = paths.map((path, index) => {
    const template = document.createElement('template');
    template.innerHTML = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), 'journey-map-' + index, {
      imageRef: src => imageIds.get(src) || '',
      pinCounts,
      showDensityToggle: false,
      showAllToggle: false
    });
    for (const button of template.content.querySelectorAll('button[data-frame], button[data-case]')) {
      const track = paths.find(item => item.id === (button.dataset.track || button.dataset.case));
      const step = button.dataset.frame || (track === paths[0] && mainOrigin(track, path)?.id) || focusFrame(track).id;
      const anchor = document.createElement('a');
      anchor.className = button.className;
      if (button.title) anchor.title = button.title;
      for (const attr of ['style', 'data-from', 'data-to', 'data-track', 'data-tracks', 'data-frame', 'data-search-text']) {
        if (button.hasAttribute(attr)) anchor.setAttribute(attr, button.getAttribute(attr));
      }
      if (button.hasAttribute('data-path-item')) anchor.setAttribute('data-path-item', '');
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
    <main id="walkthrough">${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, imageIds))).join('')}</main></div>`;
}
function comparisonContent(context, changes, images) {
  if (!changes.length) return `<main><h2>${context.previous ? 'No behavior changes' : 'First capture recorded'}</h2>
    <p>${context.previous ? 'The observed values and transitions match the previous capture.' : 'This is the first available capture for this journey.'}</p></main>`;
  return `<main>${changes.map(change => `<article><h2>${escape(change.title)}${change.state ? ' / ' + escape(change.state) : ''}</h2>
    ${change.fields.map(field => pair(field, false)).join('')}<div class="captures">${[[context.view === 'example' ? 'Baseline' : 'Before', change.beforeImage],
    [context.view === 'example' ? 'Modified copy' : 'After', change.afterImage]].filter(([, path]) => path).map(([label, path]) =>
    `<div><h3>${label}</h3>${captureImage(images, path, label + ' capture of ' + change.title)}</div>`).join('')}</div></article>`).join('')}</main>`;
}
const sheet = `
:root{color-scheme:light;--font-sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--base:#f5f5f4;--panel:#ffffff;--raised:#f5f5f4;--hover:#ececeb;--dot:#d6d3d1;--line:#e5e5e4;--line-strong:#d4d4d2;--ink:#111111;--muted:#666666;--subtle:#8a8a8a;--inv-bg:#111111;--inv-ink:#ffffff;--thumb-bg:#161618;--shadow-sm:0 1px 2px rgba(0,0,0,.04),0 2px 8px rgba(0,0,0,.03);--shadow-card:0 1px 3px rgba(0,0,0,.05),0 10px 26px rgba(0,0,0,.06);--shadow-selected:0 0 0 3px rgba(17,17,17,.12),0 14px 32px rgba(0,0,0,.1);--ok-ink:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--ok-dot:#10b981;--ok-ring:rgba(16,185,129,.2);--warn-ink:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--warn-dot:#f59e0b;--err-ink:#be123c;--err-bg:#fff1f2;--err-border:#fecdd3;--err-dot:#e11d48;--info-dot:#3b82f6;--neutral-dot:#9ca3af;font:14px/1.5 var(--font-sans);color:var(--ink);background:var(--base)}
:root[data-theme="dark"]{color-scheme:dark;--base:#0c0c0d;--panel:#151517;--raised:#1d1d20;--hover:#252529;--dot:#262629;--line:#27272a;--line-strong:#3a3a3f;--ink:#f5f5f5;--muted:#a1a1aa;--subtle:#71717a;--inv-bg:#f5f5f5;--inv-ink:#0c0c0d;--thumb-bg:#09090b;--shadow-sm:0 2px 8px rgba(0,0,0,.35);--shadow-card:0 2px 6px rgba(0,0,0,.45),0 14px 30px rgba(0,0,0,.5);--shadow-selected:0 0 0 3px rgba(255,255,255,.18),0 16px 36px rgba(0,0,0,.65);--ok-ink:#34d399;--ok-bg:rgba(16,185,129,.14);--ok-border:rgba(52,211,153,.3);--ok-dot:#34d399;--ok-ring:rgba(52,211,153,.22);--warn-ink:#fbbf24;--warn-bg:rgba(245,158,11,.14);--warn-border:rgba(251,191,36,.3);--warn-dot:#fbbf24;--err-ink:#fda4af;--err-bg:rgba(244,63,94,.16);--err-border:rgba(251,113,133,.32);--err-dot:#fb7185;--info-dot:#60a5fa;--neutral-dot:#71717a}
*{box-sizing:border-box}body{width:min(100% - 28px,1560px);height:100dvh;margin:0 auto;padding:10px 0 12px;display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}a{color:inherit;text-underline-offset:3px}
button,summary{cursor:pointer;font:inherit}button{padding:6px 12px;border-radius:8px;color:var(--inv-ink);background:var(--inv-bg);border:1px solid var(--inv-bg);font-size:12px;font-weight:600}
#theme-toggle{background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:500}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line);padding-bottom:10px;margin-bottom:12px;flex:none}
.header-actions{display:flex;align-items:center;gap:8px;flex:none}
#play{display:inline-flex;align-items:center;gap:6px}
.play-ico{font-size:10px;line-height:1}
.brand{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--ink)}.brand img{margin:0;border-radius:7px}
.kicker,dt,.muted,.trigger,.path p,.path-sub{color:var(--muted)}.kicker,.pair>span{font:10.5px/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.05em}
.path-sub{font-size:11.5px;margin:2px 0 4px}
h1,h2,h3,p,figure,dl,dd{margin:0}h1{font-size:clamp(18px,2vw,23px);line-height:1.18;letter-spacing:-.025em;font-weight:650;margin:3px 0 1px}
h2{font-size:17px;line-height:1.25;font-weight:650;letter-spacing:-.015em;margin:3px 0}p+p{margin-top:5px}
.flow-shell{display:grid;grid-template-columns:minmax(0,1fr) clamp(380px,31vw,470px);gap:14px;flex:1;min-height:0;align-items:stretch}
.navigator,#walkthrough{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-sm);overflow:hidden;height:100%;display:flex;flex-direction:column}
.navigator .path{flex:1;min-height:0;display:flex;flex-direction:column}
#walkthrough{overflow-y:auto;scrollbar-width:thin}
.state{padding:16px 18px 18px;overflow-wrap:anywhere}.state h2:focus{outline:0}.trigger{font-size:12px;margin:8px 0 10px;padding:8px 11px;border-radius:10px;background:var(--raised);border:1px solid var(--line);color:var(--ink)}
.pair{background:var(--raised);border:1px solid var(--line);border-radius:10px;padding:8px 11px;margin:8px 0}.pair>span{display:block;color:var(--subtle);margin-bottom:4px}.pair-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 5px}.pair s{font-family:var(--font-mono);font-size:11px;color:var(--muted);padding:1px 6px;border-radius:5px;background:var(--panel);border:1px solid var(--line)}.pair strong{font-family:var(--font-mono);font-size:11px;color:var(--inv-ink);background:var(--inv-bg);padding:2px 7px;border-radius:5px}
.inline-toggle{display:inline-block;margin-top:6px;padding:2px 7px;border-radius:6px;border:1px solid var(--line-strong);background:var(--panel);color:var(--muted);font-size:11px;font-weight:500}.inline-toggle:hover{color:var(--ink);background:var(--hover)}
.pair-full{margin-top:8px;padding-top:8px;border-top:1px solid var(--line);display:grid;gap:6px}.pair-full small{display:block;font:10px/1.3 var(--font-mono);text-transform:uppercase;color:var(--subtle);margin-bottom:2px}.pair-full p{font-family:var(--font-mono);font-size:11px;line-height:1.45;background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:6px 8px;max-height:150px;overflow-y:auto}
figure{position:relative;background:var(--thumb-bg);border:1px solid var(--line-strong);border-radius:11px;text-align:center;margin:10px 0;padding:8px}
.shot-figure{cursor:zoom-in;transition:border-color .15s ease}.shot-figure:hover{border-color:var(--ink)}
.shot-expand-hint{position:absolute;right:10px;bottom:10px;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:550;color:#fff;background:rgba(17,17,17,.8);border:1px solid rgba(255,255,255,.16);opacity:.82;pointer-events:none;transition:opacity .15s ease}.shot-figure:hover .shot-expand-hint{opacity:1}
img{display:block;max-width:100%;max-height:min(44dvh,400px);margin:auto;object-fit:contain;border-radius:6px}
.evidence{margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:9px 11px;background:var(--raised)}.evidence summary{font-size:12px;font-weight:550;color:var(--ink)}
.evidence dl{margin:8px 0 0;border:1px solid var(--line);border-radius:8px;background:var(--panel);overflow:hidden}.evidence dl>div{display:grid;grid-template-columns:minmax(84px,.75fr) minmax(0,1.6fr);gap:8px 10px;border-top:1px solid var(--line);padding:6px 10px;font-size:12px}.evidence dl>div:first-child{border-top:0}.evidence dl>div.is-long{grid-template-columns:minmax(0,1fr);gap:3px}.evidence dd{font-family:var(--font-mono);font-size:11px;text-align:right;overflow-wrap:anywhere}.evidence dl>div.is-long dd{text-align:left}.dd-full{margin-top:6px;padding:6px 8px;border-radius:6px;background:var(--raised);border:1px solid var(--line);max-height:160px;overflow-y:auto;line-height:1.45}
.quiet-toggle{margin-top:8px}.quiet-facts dl{margin-top:6px;opacity:.85}
ul{font-size:12px;margin:8px 0 0;padding-left:18px}li{margin:3px 0}
.moves{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}.moves a{padding:6px 11px;border-radius:8px;border:1px solid var(--line-strong);background:var(--panel);text-decoration:none;font-size:12px;font-weight:550}.moves a:hover{background:var(--hover)}
article{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:18px;margin-bottom:14px;box-shadow:var(--shadow-sm)}
.captures{display:flex;gap:16px;flex-wrap:wrap;margin:10px 0}.captures>div{flex:1 1 260px;min-width:0}.captures h3{font-size:12px;font-weight:600;color:var(--muted);margin-bottom:6px}
dialog{width:fit-content;max-width:94vw;max-height:92dvh;padding:0;border-radius:16px;color:var(--ink);background:var(--panel);border:1px solid var(--line-strong);box-shadow:0 24px 60px rgba(0,0,0,.3);overflow:hidden}
dialog::backdrop{background:rgba(0,0,0,.58);backdrop-filter:blur(4px)}
.dialog-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line)}.dialog-head h2{font-size:15px;font-weight:600;margin:0}.dialog-head button{min-width:30px;min-height:30px;padding:0;border-radius:8px;font-size:16px;background:var(--panel);color:var(--ink);border:1px solid var(--line-strong)}
dialog img{display:block;max-height:80dvh;max-width:92vw;width:auto;height:auto;margin:auto;background:var(--thumb-bg);border-radius:0}
[hidden]{display:none!important}
@media(max-width:1040px){body{height:auto;display:block}.flow-shell{grid-template-columns:minmax(0,1fr);height:auto;min-height:0}.navigator,#walkthrough{height:auto;overflow:visible}}
@media print{.flow-shell{display:block;height:auto}.navigator,#play,#theme-toggle,.moves,.shot-expand-hint,.inline-toggle{display:none!important}.state[hidden]{display:block!important}.state,figure{break-inside:avoid}}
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
  const { imageIds, storeJson } = isMap ? buildImageStore(images) : { imageIds: null, storeJson: '' };
  const flowFeedbackPins = isMap ? (context.feedback?.pins || []).filter(pin => pin.flowId === flow.id) : [];
  const hitMapsJson = isMap ? buildHitMapStore(paths, imageIds) : '';
  const feedbackJson = isMap ? JSON.stringify({
    flowId: flow.id,
    flowTitle: flow.title,
    sourceFiles: Array.isArray(flow.source?.files) ? flow.source.files : [],
    captureId: flow.captured || 'snapshot',
    pins: flowFeedbackPins
  }).replace(/</g, '\\u003c') : '';
  const body = isMap ? mapContent(context, paths, imageIds, pinCountMap(flowFeedbackPins, flow.id)) : comparisonContent(context, changes, images);
  const script = isMap ? `(${snapshotReader.toString()})(${mountFlowMap.toString()},${createFeedbackRuntime.toString()});`.replace(/\r\n?/g, '\n') : '';
  const digest = script ? await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script)) : null;
  const scriptPolicy = digest ? "'sha256-" + btoa(String.fromCharCode(...new Uint8Array(digest))) + "'" : "'none'";
  const mapExtras = isMap
    ? `${offlinePinOverlaysMarkup}<script type="application/json" id="atlas-images">${storeJson}</script><script type="application/json" id="atlas-hitmaps">${hitMapsJson}</script><script type="application/json" id="atlas-feedback">${feedbackJson}</script>`
    : '';
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(title)} · Flow Atlas</title><style>${sheet}\n${isMap ? offlinePinStyles + '\n' : ''}${mapStyles}</style></head><body>
  <header><div><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p class="muted">${isExample ? 'Tested comparison · ' : ''}Interactive walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></div><div class="header-actions">${isMap ? '<button id="play" type="button" hidden><span class="play-ico" aria-hidden="true">▶</span><span class="play-lbl">Play walkthrough</span></button><button id="feedback-btn" type="button" aria-expanded="false" aria-controls="feedback-drawer" hidden>Feedback</button>' : ''}<button id="theme-toggle" type="button" hidden>Dark</button></div></header>
  ${body}${mapExtras}${script ? `<script>${script}</script>` : ''}</body></html>`;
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
