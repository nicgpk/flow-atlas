import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { escape, safeImage, primaryPath, focusFrame, mainOrigin, mapView, atlasView, checkLabel, keyChange, normalizeText, summarizeValue, splitPathTitle } from '../public/walkthrough.js';
import { mountFlowMap } from '../public/graph-controls.js';
import { buildHitMapStore, buildReproSteps, createFeedbackRuntime, offlinePinOverlaysMarkup, offlinePinStyles, pinCountMap } from '../public/feedback.js';
import { evidence, feedback as defaultFeedbackFile, project, target } from './config.mjs';
import { readFeedback } from './feedback.mjs';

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

function pair(field) {
  const from = summarizeValue(field.from, { maxLen: 84 });
  const to = summarizeValue(field.to, { maxLen: 84, matchHint: field.hint || '' });
  const extra = from.truncated || to.truncated
    ? `<button type="button" class="inline-toggle" data-toggle-next aria-expanded="false">Show full diff</button><div class="pair-full" hidden><div><small>Before</small><p>${escape(from.full || 'Empty')}</p></div><div><small>After</small><p>${escape(to.full || 'Empty')}</p></div></div>`
    : '';
  return `<div class="pair"><span>${escape(field.name)}</span><div class="pair-row"><s${from.truncated ? ` title="${escape(from.full)}"` : ''}>${escape(from.text)}</s><b aria-hidden="true"> → </b><strong${to.truncated ? ` title="${escape(to.full)}"` : ''}>${escape(to.text)}</strong></div>${extra}</div>`;
}

function captureImage(imageIds, path, title) {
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
  const atlasOverview = document.querySelector('[data-atlas-overview]');
  const flowPanels = [...document.querySelectorAll('[data-flow-panel]')];
  const atlasBack = document.querySelector('#atlas-back');
  const atlasSelect = document.querySelector('#atlas-flow-select');
  const headerTitle = document.querySelector('#export-header-title');
  const play = document.querySelector('#play');
  const playLbl = play?.querySelector('.play-lbl');
  const playIco = play?.querySelector('.play-ico');
  const links = [...document.querySelectorAll('[data-jump].node, .moves [data-jump]')];
  const maps = [...document.querySelectorAll('[data-map]')];
  const graphs = new Map();
  let active, timer, inAtlas = false;
  const lightbox = document.querySelector('#lightbox');
  const pinLightbox = fb?.mountPinLightbox(lightbox, {
    getPins(ctx) {
      return pins.filter(p => (!ctx.flowId || p.flowId === ctx.flowId) && p.scenarioId === ctx.scenarioId && p.stepId === ctx.stepId);
    },
    getFlowOpenCount(ctx) {
      if (ctx?.flowId && flowPanels.length) {
        return pins.filter(p => p.status !== 'resolved' && p.flowId === ctx.flowId).length;
      }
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
      const flowSources = seedFeedback.flowSources || (Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined);
      return copyText(fb.formatFeedbackMarkdown([pin], { includeResolved: true, flowTitles: seedFeedback.flowTitles, flowSources }), 'Pin copied for Agent.');
    },
    onCopyFlow() {
      const flowSources = seedFeedback.flowSources || (Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined);
      return copyText(fb.formatFeedbackMarkdown(pins, { flowTitles: seedFeedback.flowTitles, flowSources }), 'Open pins copied for Agent.');
    },
    onStepMove(delta, ctx) {
      const track = sections.filter(s => (!ctx.flowId || s.dataset.flowId === ctx.flowId) && s.dataset.scenarioId === ctx.scenarioId);
      const idx = track.findIndex(s => s.dataset.stepId === ctx.stepId);
      const next = track[idx + delta];
      if (!next) return;
      go(next.id, false);
      openSectionZoom(next);
    }
  });
  function syncNodeBadges() {
    if (!fb) return;
    const byFlow = new Map();
    const getCounts = fId => {
      if (!byFlow.has(fId)) byFlow.set(fId, fb.pinCountMap(pins, fId));
      return byFlow.get(fId);
    };
    const flowTotals = new Map();
    for (const pin of pins) {
      if (pin.status === 'resolved' || !pin.flowId) continue;
      flowTotals.set(pin.flowId, (flowTotals.get(pin.flowId) || 0) + 1);
    }
    for (const node of document.querySelectorAll('.node[data-frame]')) {
      const badge = node.querySelector('[data-pin-badge]');
      if (!badge) continue;
      const nodeFlow = node.dataset.flow || seedFeedback.flowId;
      const counts = getCounts(nodeFlow);
      const prefix = node.dataset.flow ? nodeFlow + '::' : '';
      const tracks = (node.dataset.tracks || '').split(/\s+/).filter(Boolean).map(id => {
        try {
          const decoded = decodeURIComponent(id);
          return prefix && decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
        } catch { return id; }
      });
      const count = fb.countNodeOpenPins(counts, tracks.length ? tracks : [node.dataset.track || ''], node.dataset.frame || '');
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const label = `${count} open ${count === 1 ? 'pin' : 'pins'}`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
    for (const badge of document.querySelectorAll('[data-cluster-pin-badge]')) {
      const count = flowTotals.get(badge.dataset.clusterPinBadge) || 0;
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
    const copyLink = document.querySelector('#feedback-copy-link');
    if (copyLink) copyLink.disabled = pins.length === 0;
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
    const track = sections.filter(s => (!section.dataset.flowId || s.dataset.flowId === section.dataset.flowId) && s.dataset.scenarioId === section.dataset.scenarioId);
    const stepIndex = track.indexOf(section);
    pinLightbox?.open({
      src: img.src,
      title: section.dataset.stepTitle || section.querySelector('h2')?.textContent || img.alt,
      pinnable: true,
      pinMode: true,
      focusPinId,
      stepIndex,
      stepTotal: track.length,
      flowId: section.dataset.flowId || seedFeedback.flowId || 'flow',
      flowTitle: section.dataset.flowTitle || seedFeedback.flowTitle || document.title,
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
    const flowSources = seedFeedback.flowSources || (Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined);
    void copyText(fb.formatFeedbackMarkdown(pins, { flowTitles: seedFeedback.flowTitles, flowSources }), 'Open pins copied for Agent.');
  });
  document.querySelector('#feedback-copy-link')?.addEventListener('click', async () => {
    if (!fb || !pins.length) return;
    const token = await fb.encodePinsToken(pins);
    const isWeb = location.protocol === 'http:' || location.protocol === 'https:';
    const payload = isWeb ? `${location.origin}${location.pathname}#pins=${token}` : `flow-atlas-pins:${token}`;
    await copyText(payload, isWeb ? 'Review link copied.' : 'Review token copied.');
  });
  document.querySelector('#feedback-download-json')?.addEventListener('click', downloadPinsJson);
  fbDrawer?.addEventListener('click', event => {
    const filterBtn = event.target.closest('[data-feedback-filter]');
    if (filterBtn) { feedbackFilter = filterBtn.dataset.feedbackFilter; renderDrawer(); return; }
    const jumpBtn = event.target.closest('[data-drawer-jump]');
    if (jumpBtn) {
      const pin = pins.find(p => p.id === jumpBtn.dataset.drawerJump);
      if (!pin) return;
      const targetSec = sections.find(s => (!pin.flowId || !s.dataset.flowId || s.dataset.flowId === pin.flowId) && s.dataset.scenarioId === pin.scenarioId && s.dataset.stepId === pin.stepId);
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
  function showAtlas() {
    if (!atlasOverview) return;
    stop();
    inAtlas = true;
    atlasOverview.hidden = false;
    for (const panel of flowPanels) panel.hidden = true;
    if (atlasBack) atlasBack.hidden = true;
    if (play) play.hidden = true;
    if (atlasSelect) atlasSelect.value = '__atlas__';
    if (headerTitle && seedFeedback.projectTitle) headerTitle.textContent = seedFeedback.projectTitle;
    hydrate(atlasOverview);
    const atlasMapEl = atlasOverview.querySelector('.map');
    if (atlasMapEl) {
      if (!graphs.has(atlasOverview)) graphs.set(atlasOverview, mountMap(atlasMapEl));
      graphs.get(atlasOverview).reveal();
    }
  }
  function show(id, focus) {
    if (atlasOverview && (!id || id === 'atlas')) {
      showAtlas();
      return;
    }
    inAtlas = false;
    if (atlasOverview) atlasOverview.hidden = true;
    active = sections.find(section => section.id === id) || sections.find(section => section.hasAttribute('data-start')) || sections[0];
    const activePanel = active.closest('[data-flow-panel]');
    for (const panel of flowPanels) panel.hidden = panel !== activePanel;
    if (atlasBack) atlasBack.hidden = !flowPanels.length;
    if (play) play.hidden = false;
    if (atlasSelect && activePanel) atlasSelect.value = activePanel.dataset.flowPanel;
    if (headerTitle && active.dataset.flowTitle) headerTitle.textContent = active.dataset.flowTitle;
    for (const section of sections) {
      const isCurrent = section === active;
      section.hidden = !isCurrent;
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
    if (focus) active.querySelector('h2').focus({ preventScroll: true });
  }
  function go(id, focus) {
    if (location.hash !== '#' + id) location.hash = id;
    show(id, focus);
  }
  if (atlasBack) {
    atlasBack.onclick = () => go('atlas', false);
  }
  if (atlasSelect) {
    atlasSelect.onchange = () => {
      const val = atlasSelect.value;
      if (val === '__atlas__') { go('atlas', false); return; }
      const targetPanel = flowPanels.find(p => p.dataset.flowPanel === val);
      const targetSec = targetPanel?.querySelector('[data-start]') || targetPanel?.querySelector('[data-step]');
      if (targetSec) go(targetSec.id, false);
    };
  }
  window.addEventListener('hashchange', () => {
    stop();
    const id = location.hash.slice(1);
    if (id.includes('pins=')) return;
    if (atlasOverview && (!id || id === 'atlas')) { showAtlas(); return; }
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
    if (step) {
      if (inAtlas) go(step.id, false);
      openSectionZoom(step);
    }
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
    if (node && ['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const current = document.getElementById(node.hash.slice(1));
      const track = sections.filter(s => s.dataset.path === current.dataset.path);
      const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
      const next = track[track.indexOf(current) + delta];
      if (next) {
        stop(); go(next.id, false);
        document.querySelector('[data-map]:not([hidden]) .node[aria-current=step]')?.focus({ preventScroll: true });
      }
      return;
    }
    if (event.defaultPrevented || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    if (inAtlas) return;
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
  const rawHash = location.hash.slice(1);
  show(rawHash.includes('pins=') ? '' : rawHash, false);
  if (rawHash.includes('pins=') && fb) {
    fb.decodePinsToken(location.hash).then(incoming => {
      if (!Array.isArray(incoming) || !incoming.length) return;
      const existingIds = new Set(pins.map(p => p.id));
      const added = incoming.filter(p => p && typeof p === 'object' && !existingIds.has(p.id));
      if (!added.length) return;
      pins = [...pins, ...added];
      persistPins();
      syncFeedback();
      notify(`Loaded ${added.length} review ${added.length === 1 ? 'pin' : 'pins'} from link.`);
    });
  }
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

function framePage(path, frame, pathIndex, index, start, imageIds, options = {}) {
  const prefix = options.prefix || '';
  const pathKey = `${prefix}${pathIndex}`;
  const flowId = options.flowId || '';
  const flowTitle = options.flowTitle || '';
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
  const stepTarget = step => `${prefix}step-${pathIndex}-${step}`;
  const move = (step, label) => `<a data-jump href="#${stepTarget(step)}">${label}</a>`;
  const distinctTrigger = normalizeText(frame.trigger) && normalizeText(frame.trigger) !== normalizeText(frame.title) ? normalizeText(frame.trigger) : '';
  const pathParts = splitPathTitle(path.title);
  const quietBlock = quietFacts.length
    ? `<button type="button" class="inline-toggle quiet-toggle" data-toggle-next data-label-closed="Show ${quietFacts.length} inactive flags (false)" data-label-open="Hide ${quietFacts.length} inactive flags" aria-expanded="false">Show ${quietFacts.length} inactive flags (false)</button><div class="quiet-facts" hidden>${factRows(quietFacts)}</div>`
    : '';
  const imgId = imageIds.get(frame.image) || '';
  const reproJson = JSON.stringify(buildReproSteps(path, frame));
  const viewportJson = frame.viewport ? JSON.stringify(frame.viewport) : '';
  return `<section class="state" data-step data-path="${escape(pathKey)}" data-flow-id="${escape(flowId)}" data-flow-title="${escape(flowTitle)}" data-scenario-id="${escape(path.id)}" data-step-id="${escape(frame.id)}" data-path-title="${escape(path.title)}" data-step-title="${escape(frame.title)}" data-img-id="${escape(imgId)}" data-page-url="${escape(frame.pageUrl || '')}" data-viewport="${escape(viewportJson)}" data-repro="${escape(reproJson)}" id="${stepTarget(index)}"${start ? ' data-start' : ''}>
    <p class="kicker" title="${escape(path.title)}">${escape(pathParts.primary)} · State ${index + 1} of ${path.frames.length}</p>
    ${pathParts.detail ? `<p class="path-sub">${escape(pathParts.detail)}</p>` : ''}
    <h2 tabindex="-1">${escape(frame.title)}</h2>${distinctTrigger ? `<p class="trigger">${escape(distinctTrigger)}</p>` : ''}${outcome ? `<p>${escape(summarizeValue(outcome, { maxLen: 160 }).text)}</p>` : ''}${change ? pair(change) : ''}
    ${captureImage(imageIds, frame.image, 'Captured screen for ' + frame.title)}
    <details class="evidence"><summary>${escape(checkLabel(frame))} · Inspect evidence</summary>
      ${frame.reason ? `<p>${escape(frame.reason)}</p>` : ''}${activeFacts.length ? factRows(activeFacts) : ''}${quietBlock}
      ${frame.checks?.length ? `<ul>${frame.checks.map(check => `<li>${check.passed ? 'Matched' : 'Did not match'} · ${escape(check.label)}. Expected ${escape(check.expected)}. Observed ${escape(summarizeValue(check.actual || 'empty', { maxLen: 120 }).text)}.</li>`).join('')}</ul>` : ''}
      ${!frame.reason && !allFacts.length && !frame.checks?.length ? '<p class="muted">No observed fields or checks configured for this step.</p>' : ''}
    </details><nav class="moves" aria-label="Step through ${escape(path.title)}">
      ${index > 0 ? move(index - 1, '← Previous state') : ''}${index + 1 < path.frames.length ? move(index + 1, 'Next state →') : ''}</nav></section>`;
}

function convertMapButtons(markup, paths, path, prefix = '') {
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
    const href = '#' + prefix + 'step-' + paths.indexOf(track) + '-' + (stepIndex >= 0 ? stepIndex : 0);
    const classes = (attrs.class || '').split(/\s+/).filter(Boolean);
    const parts = [];
    if (attrs.class) parts.push(`class="${attrs.class}"`);
    if (attrs.style) parts.push(`style="${attrs.style}"`);
    if (attrs.title) parts.push(`title="${attrs.title}"`);
    for (const attr of ['data-from', 'data-to', 'data-track', 'data-tracks', 'data-frame', 'data-search-text']) {
      if (Object.hasOwn(attrs, attr) && attrs[attr] !== '') parts.push(`${attr}="${attrs[attr]}"`);
    }
    if (Object.hasOwn(attrs, 'data-path-item')) parts.push('data-path-item');
    parts.push('data-jump', `href="${escape(href)}"`);
    if (Object.hasOwn(attrs, 'aria-label')) parts.push(`aria-label="${attrs['aria-label']}"`);
    if (classes.includes('fork-choice') && track === path) parts.push('aria-current="true"');
    return `<a ${parts.join(' ')}>${inner}</a>`;
  });
}

function convertAtlasButtons(markup, flows) {
  const flowIndexMap = new Map(flows.map((f, i) => [f.id, i]));
  return markup.replace(/<button\b([^>]*)>([\s\S]*?)<\/button>/g, (full, rawAttrs, inner) => {
    const attrs = parseAttributes(rawAttrs);
    if (!Object.hasOwn(attrs, 'data-atlas-flow') && !(Object.hasOwn(attrs, 'data-frame') && Object.hasOwn(attrs, 'data-flow'))) return full;
    const flowId = unescapeHtml(attrs['data-atlas-flow'] || attrs['data-flow']);
    const flowIdx = flowIndexMap.get(flowId);
    const targetFlow = flowIdx !== undefined ? flows[flowIdx] : null;
    if (!targetFlow) return full;
    const paths = targetFlow.scenarios || [];
    const main = primaryPath(targetFlow);
    const trackId = Object.hasOwn(attrs, 'data-track') ? unescapeHtml(attrs['data-track']) : main.id;
    const track = paths.find(s => s.id === trackId) || main;
    const pathIdx = Math.max(0, paths.indexOf(track));
    const stepId = Object.hasOwn(attrs, 'data-frame') ? unescapeHtml(attrs['data-frame']) : (focusFrame(track)?.id || track.frames[0]?.id);
    const stepIdx = Math.max(0, track.frames.findIndex(item => item.id === stepId));
    const href = `#flow-${flowIdx}-step-${pathIdx}-${stepIdx}`;
    const parts = [];
    if (attrs.class) parts.push(`class="${attrs.class}"`);
    if (attrs.style) parts.push(`style="${attrs.style}"`);
    if (attrs.title) parts.push(`title="${attrs.title}"`);
    for (const attr of ['data-from', 'data-to', 'data-flow', 'data-atlas-flow', 'data-track', 'data-tracks', 'data-frame']) {
      if (Object.hasOwn(attrs, attr) && attrs[attr] !== '') parts.push(`${attr}="${attrs[attr]}"`);
    }
    parts.push('data-jump', `href="${escape(href)}"`);
    if (Object.hasOwn(attrs, 'aria-label')) parts.push(`aria-label="${attrs['aria-label']}"`);
    return `<a ${parts.join(' ')}>${inner}</a>`;
  });
}

function mapContent(flow, scenario, frame, paths, imageIds, pinCounts, options = {}) {
  const prefix = options.prefix || '';
  const maps = paths.map((path, index) => {
    const mapKey = `${prefix}${index}`;
    const raw = mapView({ ...flow, scenarios: paths }, path, focusFrame(path), `${prefix}journey-map-${index}`, {
      imageRef: src => imageIds.get(src) || '',
      pinCounts,
      showDensityToggle: false,
      showAllToggle: false,
      showAllBranches: path === paths[0] && paths.length > 2 && paths.length <= 12
    });
    return `<div class="path" data-map="${escape(mapKey)}" id="${escape(prefix + 'path-' + index)}"${path === scenario ? '' : ' hidden'}>${convertMapButtons(raw, paths, path, prefix)}</div>`;
  }).join('');
  return `<div class="flow-shell"><nav aria-label="Walkthrough paths" id="${escape(prefix + 'paths')}" class="navigator">${maps}</nav>
    <main id="${escape(prefix + 'walkthrough')}" class="walkthrough-pane">${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, imageIds, {
      prefix, flowId: flow.id, flowTitle: flow.title
    }))).join('')}</main></div>`;
}

const sheet = `
:root{color-scheme:light;--font-sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--base:#f5f5f4;--panel:#ffffff;--raised:#f5f5f4;--hover:#ececeb;--dot:#d6d3d1;--line:#e5e5e4;--line-strong:#d4d4d2;--ink:#111111;--muted:#666666;--subtle:#8a8a8a;--inv-bg:#111111;--inv-ink:#ffffff;--thumb-bg:#161618;--shadow-sm:0 1px 2px rgba(0,0,0,.04),0 2px 8px rgba(0,0,0,.03);--shadow-card:0 1px 3px rgba(0,0,0,.05),0 10px 26px rgba(0,0,0,.06);--shadow-selected:0 0 0 3px rgba(17,17,17,.12),0 14px 32px rgba(0,0,0,.1);--ok-ink:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--ok-dot:#10b981;--ok-ring:rgba(16,185,129,.2);--warn-ink:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--warn-dot:#f59e0b;--err-ink:#be123c;--err-bg:#fff1f2;--err-border:#fecdd3;--err-dot:#e11d48;--info-dot:#3b82f6;--neutral-dot:#9ca3af;font:14px/1.5 var(--font-sans);color:var(--ink);background:var(--base)}
:root[data-theme="dark"]{color-scheme:dark;--base:#0c0c0d;--panel:#151517;--raised:#1d1d20;--hover:#252529;--dot:#262629;--line:#27272a;--line-strong:#3a3a3f;--ink:#f5f5f5;--muted:#a1a1aa;--subtle:#71717a;--inv-bg:#f5f5f5;--inv-ink:#0c0c0d;--thumb-bg:#09090b;--shadow-sm:0 2px 8px rgba(0,0,0,.35);--shadow-card:0 2px 6px rgba(0,0,0,.45),0 14px 30px rgba(0,0,0,.5);--shadow-selected:0 0 0 3px rgba(255,255,255,.18),0 16px 36px rgba(0,0,0,.65);--ok-ink:#34d399;--ok-bg:rgba(16,185,129,.14);--ok-border:rgba(52,211,153,.3);--ok-dot:#34d399;--ok-ring:rgba(52,211,153,.22);--warn-ink:#fbbf24;--warn-bg:rgba(245,158,11,.14);--warn-border:rgba(251,191,36,.3);--warn-dot:#fbbf24;--err-ink:#fda4af;--err-bg:rgba(244,63,94,.16);--err-border:rgba(251,113,133,.32);--err-dot:#fb7185;--info-dot:#60a5fa;--neutral-dot:#71717a}
*{box-sizing:border-box}body{width:min(100% - 28px,1560px);height:100dvh;margin:0 auto;padding:10px 0 12px;display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}a{color:inherit;text-underline-offset:3px}
button,summary{cursor:pointer;font:inherit}button{padding:6px 12px;border-radius:8px;color:var(--inv-ink);background:var(--inv-bg);border:1px solid var(--inv-bg);font-size:12px;font-weight:600}
#theme-toggle{background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:500}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line);padding-bottom:10px;margin-bottom:12px;flex:none}
.header-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;max-width:100%}
#play{display:inline-flex;align-items:center;gap:6px}
.play-ico{font-size:10px;line-height:1}
.brand{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:650;color:var(--ink)}.brand img{margin:0;border-radius:7px}
.kicker,dt,.muted,.trigger,.path p,.path-sub{color:var(--muted)}.kicker,.pair>span{font:10.5px/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.05em}
.path-sub{font-size:11.5px;margin:2px 0 4px}
h1,h2,h3,p,figure,dl,dd{margin:0}h1{font-size:clamp(18px,2vw,23px);line-height:1.18;letter-spacing:-.025em;font-weight:650;margin:3px 0 1px}
h2{font-size:17px;line-height:1.25;font-weight:650;letter-spacing:-.015em;margin:3px 0}p+p{margin-top:5px}
.flow-shell{display:grid;grid-template-columns:minmax(0,1fr) clamp(380px,31vw,470px);gap:14px;flex:1;min-height:0;align-items:stretch}
.navigator,#walkthrough,.walkthrough-pane{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-sm);overflow:hidden;height:100%;display:flex;flex-direction:column}
.navigator .path{flex:1;min-height:0;display:flex;flex-direction:column}
#walkthrough,.walkthrough-pane{overflow-y:auto;scrollbar-width:thin}
.atlas-overview-shell{flex:1;min-height:0;display:flex;flex-direction:column}
.atlas-overview-shell .navigator{flex:1;min-height:0}
.atlas-flow-panel{flex:1;min-height:0;display:flex;flex-direction:column}
#atlas-back{background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:550}
#atlas-back:hover{background:var(--hover)}
#atlas-flow-select{padding:5px 10px;border-radius:8px;border:1px solid var(--line-strong);background:var(--panel);color:var(--ink);font:12px/1.3 var(--font-sans);font-weight:550;max-width:min(240px,100%);min-width:0}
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
@media(max-width:1040px){body{height:auto;display:block}.flow-shell{grid-template-columns:minmax(0,1fr);height:auto;min-height:0}.navigator{height:auto;overflow:hidden}#walkthrough,.walkthrough-pane{height:auto;overflow:visible}}
@media print{.flow-shell{display:block;height:auto}.navigator,#play,#theme-toggle,.moves,.shot-expand-hint,.inline-toggle{display:none!important}.state[hidden]{display:block!important}.state,figure{break-inside:avoid}}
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

export async function renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, feedbackFile = defaultFeedbackFile, feedbackPins = null, rootDir = project }) {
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
  const [images, markBytes, mapStyles, loadedFeedback] = await Promise.all([
    embedImages(screenshots, { evidenceDir, seedDir, rootDir }),
    readFile(join(publicDir, 'mark.svg')).catch(() => null),
    readFile(join(publicDir, 'flow-map.css'), 'utf8'),
    feedbackPins !== null ? { pins: feedbackPins } : readFeedback(feedbackFile).catch(() => ({ pins: [] }))
  ]);
  const flowFeedbackPins = (loadedFeedback?.pins || []).filter(pin => pin.flowId === flow.id);
  const { imageIds, storeJson } = buildImageStore(images);
  const hitMapsJson = buildHitMapStore(paths, imageIds);
  const feedbackJson = JSON.stringify({
    flowId: flow.id,
    flowTitle: flow.title,
    sourceFiles: Array.isArray(flow.source?.files) ? flow.source.files : [],
    captureId: report.id || flow.captured || 'export',
    pins: flowFeedbackPins
  }).replace(/</g, '\\u003c');
  const mark = markBytes ? 'data:image/svg+xml;base64,' + markBytes.toString('base64') : null;
  const title = flow.title;
  const time = when(flow.captured);
  const body = mapContent(flow, scenario, frame, paths, imageIds, pinCountMap(flowFeedbackPins, flow.id));
  const script = `(${snapshotReader.toString()})(${mountFlowMap.toString()},${createFeedbackRuntime.toString()});`.replace(/\r\n?/g, '\n');
  const scriptPolicy = "'sha256-" + createHash('sha256').update(script, 'utf8').digest('base64') + "'";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(title)} · Flow Atlas</title><style>${sheet}\n${offlinePinStyles}\n${mapStyles}</style></head><body>
  <header><div><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1>${escape(title)}</h1>
  <p class="muted">Interactive walkthrough${time ? ' · Captured ' + escape(time) : ''}</p></div><div class="header-actions"><button id="play" type="button" hidden><span class="play-ico" aria-hidden="true">▶</span><span class="play-lbl">Play walkthrough</span></button><button id="feedback-btn" type="button" aria-expanded="false" aria-controls="feedback-drawer" hidden>Feedback</button><button id="theme-toggle" type="button" hidden>Dark</button></div></header>
  ${body}${offlinePinOverlaysMarkup}
  <script type="application/json" id="atlas-images">${storeJson}</script><script type="application/json" id="atlas-hitmaps">${hitMapsJson}</script><script type="application/json" id="atlas-feedback">${feedbackJson}</script><script>${script}</script></body></html>`;
  const slug = flow.id.replace(/[^a-z0-9_-]/gi, '-') || 'flow-atlas';
  return { html, defaultFilename: slug + '-walkthrough.html', flow, scenario };
}

export async function readReportFile(evidenceDir = evidence, seedDir = target.seed) {
  try { return JSON.parse(await readFile(join(evidenceDir, 'report.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (seedDir && existsSync(join(seedDir, 'report.json'))) return JSON.parse(await readFile(join(seedDir, 'report.json'), 'utf8'));
  return null;
}

function allPinCountsMap(pins) {
  const map = new Map();
  for (const pin of pins || []) {
    if (pin?.status === 'resolved' || !pin?.flowId || !pin?.scenarioId || !pin?.stepId) continue;
    const key = `${pin.flowId}::${pin.scenarioId}::${pin.stepId}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}

export async function renderAtlasExport({ report, projectName = 'Flow Atlas', evidenceDir, seedDir, feedbackFile = defaultFeedbackFile, feedbackPins = null, rootDir = project }) {
  if (!report?.flows?.length) throw Error('No flows found in captured report.');
  const flows = report.flows.filter(f => Array.isArray(f.scenarios) && f.scenarios.length);
  if (!flows.length) throw Error('No scenarios found in captured report.');
  const screenshots = flows.flatMap(f => f.scenarios.flatMap(s => (s.frames || []).map(item => item.image)));
  const publicDir = join(rootDir, 'public');
  const [images, markBytes, mapStyles, loadedFeedback] = await Promise.all([
    embedImages(screenshots, { evidenceDir, seedDir, rootDir }),
    readFile(join(publicDir, 'mark.svg')).catch(() => null),
    readFile(join(publicDir, 'flow-map.css'), 'utf8'),
    feedbackPins !== null ? { pins: feedbackPins } : readFeedback(feedbackFile).catch(() => ({ pins: [] }))
  ]);
  const allPins = loadedFeedback?.pins || [];
  const { imageIds, storeJson } = buildImageStore(images);
  const allScenarios = flows.flatMap(f => f.scenarios || []);
  const hitMapsJson = buildHitMapStore(allScenarios, imageIds);
  const flowTitles = Object.fromEntries(flows.map(f => [f.id, f.title]));
  const flowSources = Object.fromEntries(
    flows.filter(f => Array.isArray(f.source?.files) && f.source.files.length).map(f => [f.id, f.source.files])
  );
  const feedbackJson = JSON.stringify({
    flowId: flows[0].id,
    flowTitle: projectName,
    projectTitle: projectName,
    flowTitles,
    flowSources,
    captureId: report.id || report.captured || 'atlas-export',
    pins: allPins
  }).replace(/</g, '\\u003c');
  const mark = markBytes ? 'data:image/svg+xml;base64,' + markBytes.toString('base64') : null;
  const rawAtlas = atlasView({ ...report, flows }, {}, 'atlas-overview-map', {
    imageRef: src => imageIds.get(src) || '',
    allPinCounts: allPinCountsMap(allPins),
    showDensityToggle: false
  });
  const overviewHtml = `<div class="atlas-overview-shell" data-atlas-overview><nav aria-label="Bird's-eye flow atlas" class="navigator">${convertAtlasButtons(rawAtlas, flows)}</nav></div>`;
  const panelsHtml = flows.map((flow, flowIdx) => {
    const scenario = primaryPath(flow);
    const frame = focusFrame(scenario) || scenario.frames?.[0];
    const paths = [scenario, ...flow.scenarios.filter(p => p !== scenario)];
    const content = mapContent(flow, scenario, frame, paths, imageIds, pinCountMap(allPins, flow.id), { prefix: `flow-${flowIdx}-` });
    return `<div class="atlas-flow-panel" data-flow-panel="${flowIdx}" hidden>${content}</div>`;
  }).join('');
  const selectOptions = [
    '<option value="__atlas__">Atlas overview (' + flows.length + ' flows)</option>',
    ...flows.map((f, i) => `<option value="${i}">${escape(f.title)} (${f.scenarios.length})</option>`)
  ].join('');
  const time = when(report.captured);
  const script = `(${snapshotReader.toString()})(${mountFlowMap.toString()},${createFeedbackRuntime.toString()});`.replace(/\r\n?/g, '\n');
  const scriptPolicy = "'sha256-" + createHash('sha256').update(script, 'utf8').digest('base64') + "'";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(projectName)} · Flow Atlas</title><style>${sheet}\n${offlinePinStyles}\n${mapStyles}</style></head><body>
  <header><div><div class="brand">${mark ? `<img src="${mark}" width="24" height="24" alt="">` : ''}Flow Atlas</div><h1 id="export-header-title">${escape(projectName)}</h1>
  <p class="muted">${flows.length} flows · Interactive bird's-eye atlas${time ? ' · Captured ' + escape(time) : ''}</p></div><div class="header-actions"><button id="atlas-back" type="button" hidden>← Atlas</button><select id="atlas-flow-select" aria-label="Jump to flow">${selectOptions}</select><button id="play" type="button" hidden><span class="play-ico" aria-hidden="true">▶</span><span class="play-lbl">Play walkthrough</span></button><button id="feedback-btn" type="button" aria-expanded="false" aria-controls="feedback-drawer" hidden>Feedback</button><button id="theme-toggle" type="button" hidden>Dark</button></div></header>
  ${overviewHtml}${panelsHtml}${offlinePinOverlaysMarkup}
  <script type="application/json" id="atlas-images">${storeJson}</script><script type="application/json" id="atlas-hitmaps">${hitMapsJson}</script><script type="application/json" id="atlas-feedback">${feedbackJson}</script><script>${script}</script></body></html>`;
  return { html, defaultFilename: 'flow-atlas.html' };
}

export async function exportWalkthrough({ out, flowId, caseId, all = false, projectName = target.name, evidenceDir = evidence, seedDir = target.seed, feedbackFile = defaultFeedbackFile, featured = target.featured, rootDir = project } = {}) {
  const report = await readReportFile(evidenceDir, seedDir);
  if (!report) throw Error('No captured report found. Run flow-atlas capture first.');
  const { html, defaultFilename } = all
    ? await renderAtlasExport({ report, projectName, evidenceDir, seedDir, feedbackFile, rootDir })
    : await renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, feedbackFile, rootDir });
  const destination = resolve(out || defaultFilename);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, html, 'utf8');
  return destination;
}
