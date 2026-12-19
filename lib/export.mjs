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

const when = timestamp => {
  if (!timestamp) return '';
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d);
};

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
  const moonSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const sunSvg = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const syncThemeBtn = () => {
    if (!themeBtn) return;
    const dark = document.documentElement.dataset.theme === 'dark';
    themeBtn.innerHTML = dark ? sunSvg : moonSvg;
    const label = dark ? 'Switch to light mode' : 'Switch to dark mode';
    themeBtn.setAttribute('aria-label', label);
    themeBtn.title = label;
  };
  if (themeBtn) {
    themeBtn.hidden = false;
    syncThemeBtn();
    themeBtn.onclick = () => {
      const commit = () => {
        const dark = document.documentElement.dataset.theme === 'dark';
        if (dark) delete document.documentElement.dataset.theme;
        else document.documentElement.dataset.theme = 'dark';
        syncThemeBtn();
      };
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (reduced || typeof document.startViewTransition !== 'function') {
        commit();
        return;
      }
      const toLight = document.documentElement.dataset.theme === 'dark';
      const rect = themeBtn.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const endRadius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      document.documentElement.classList.add('theme-transitioning');
      document.documentElement.classList.toggle('theme-to-light', toLight);
      const vt = document.startViewTransition(commit);
      vt.ready.then(() => {
        const clipPath = toLight
          ? [`circle(${endRadius}px at ${x}px ${y}px)`, `circle(0px at ${x}px ${y}px)`]
          : [`circle(0px at ${x}px ${y}px)`, `circle(${endRadius}px at ${x}px ${y}px)`];
        document.documentElement.animate(
          { clipPath },
          {
            duration: 420,
            easing: toLight ? 'cubic-bezier(0.4, 0, 0.2, 1)' : 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'both',
            pseudoElement: toLight ? '::view-transition-old(root)' : '::view-transition-new(root)'
          }
        );
      }).catch(() => {});
      vt.finished.finally(() => {
        document.documentElement.classList.remove('theme-transitioning', 'theme-to-light');
      });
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
  const installPill = document.querySelector('[data-install-pill]');
  let active, timer, inAtlas = false;
  function triggerEnter(mapEl) {
    if (!mapEl) return;
    mapEl.classList.remove('is-view-entering');
    void mapEl.offsetWidth;
    mapEl.classList.add('is-view-entering');
    setTimeout(() => mapEl.classList.remove('is-view-entering'), 240);
  }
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
      notify('Feedback saved in this browser.');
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
      notify('Feedback deleted.');
    },
    onCopyPin(pin) {
      const flowSources = seedFeedback.flowSources || (Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined);
      return copyText(fb.formatFeedbackMarkdown([pin], { includeResolved: true, flowTitles: seedFeedback.flowTitles, flowSources }), 'Feedback copied for Agent.');
    },
    onCopyFlow() {
      const flowSources = seedFeedback.flowSources || (Array.isArray(seedFeedback.sourceFiles) && seedFeedback.sourceFiles.length ? { [seedFeedback.flowId]: seedFeedback.sourceFiles } : undefined);
      return copyText(fb.formatFeedbackMarkdown(pins, { flowTitles: seedFeedback.flowTitles, flowSources }), 'Open feedback copied for Agent.');
    },
    onBranchJump(branch) {
      if (!branch?.targetId) return;
      go(branch.targetId, false);
      openSectionZoom(document.getElementById(branch.targetId));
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
      const label = `${count} open feedback`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
    for (const badge of document.querySelectorAll('[data-cluster-pin-badge]')) {
      const count = flowTotals.get(badge.dataset.clusterPinBadge) || 0;
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const label = `${count} open feedback`;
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
        ? '<p class="pin-empty">No resolved feedback yet.</p>'
        : '<p class="pin-empty">No open feedback yet. Open any screenshot to click an element and leave feedback.</p>';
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
    const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    for (const sec of sections) {
      const slot = sec.querySelector('[data-step-pin-chips]');
      if (!slot) continue;
      const stepPins = pins.filter(p => p.status !== 'resolved' && (!p.flowId || !sec.dataset.flowId || p.flowId === sec.dataset.flowId) && p.scenarioId === sec.dataset.scenarioId && p.stepId === sec.dataset.stepId);
      slot.hidden = !stepPins.length;
      slot.innerHTML = stepPins.slice(0, 3).map((pin, idx) =>
        `<button type="button" class="inspector-pin-item" data-open-pin="${esc(pin.id)}"><span class="pin-badge">${idx + 1}</span><span class="inspector-pin-note">${esc(pin.note)}</span></button>`
      ).join('');
    }
    pinLightbox?.refresh();
  }
  function openSectionZoom(section, focusPinId = null) {
    if (!section) return;
    hydrate(section);
    const img = section.querySelector('figure img');
    const hasImg = Boolean(img?.src);
    stop();
    const imgId = section.dataset.imgId || '';
    let viewport = null;
    let repro = [];
    let checks = [];
    let changes = [];
    let facts = [];
    let branches = [];
    try { viewport = section.dataset.viewport ? JSON.parse(section.dataset.viewport) : null; } catch {}
    try { repro = section.dataset.repro ? JSON.parse(section.dataset.repro) : []; } catch {}
    try { checks = section.dataset.checks ? JSON.parse(section.dataset.checks) : []; } catch {}
    try { changes = section.dataset.changes ? JSON.parse(section.dataset.changes) : []; } catch {}
    try { facts = section.dataset.facts ? JSON.parse(section.dataset.facts) : []; } catch {}
    try { branches = section.dataset.branches ? JSON.parse(section.dataset.branches) : []; } catch {}
    const track = sections.filter(s => (!section.dataset.flowId || s.dataset.flowId === section.dataset.flowId) && s.dataset.scenarioId === section.dataset.scenarioId);
    const stepIndex = track.indexOf(section);
    pinLightbox?.open({
      src: img?.src || '',
      title: section.dataset.stepTitle || section.querySelector('h2')?.textContent || img?.alt || 'State capture',
      pinnable: true,
      pinMode: hasImg,
      focusPinId,
      stepIndex,
      stepTotal: track.length,
      flowId: section.dataset.flowId || seedFeedback.flowId || 'flow',
      flowTitle: section.dataset.flowTitle || seedFeedback.flowTitle || document.title,
      scenarioId: section.dataset.scenarioId || 'main',
      pathTitle: section.dataset.pathTitle || '',
      stepId: section.dataset.stepId || section.id,
      stepTitle: section.dataset.stepTitle || section.querySelector('h2')?.textContent || '',
      status: section.dataset.status || 'verified',
      trigger: section.dataset.trigger || '',
      changes,
      facts,
      branches,
      pageUrl: section.dataset.pageUrl || '',
      viewport,
      repro,
      checks,
      reason: section.dataset.reason || '',
      elements: hasImg && Array.isArray(hitMaps[imgId]) ? hitMaps[imgId] : []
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
    void copyText(fb.formatFeedbackMarkdown(pins, { flowTitles: seedFeedback.flowTitles, flowSources }), 'Open feedback copied for Agent.');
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
      if (pin) void copyText(fb.formatFeedbackMarkdown([pin], { includeResolved: true }), 'Feedback copied for Agent.');
      return;
    }
    const del = event.target.closest('[data-drawer-delete]');
    if (del) {
      pins = pins.filter(p => p.id !== del.dataset.drawerDelete);
      persistPins(); syncFeedback(); notify('Feedback deleted.');
    }
  });
  function setPlayState(playing) {
    if (!play) return;
    const aria = playing ? 'Pause walkthrough' : 'Play walkthrough';
    const text = playing ? 'Pause' : 'Play';
    play.setAttribute('aria-label', aria);
    play.title = aria;
    if (playLbl) playLbl.textContent = text;
    else play.textContent = text;
    if (playIco) playIco.textContent = playing ? '❚❚' : '▶';
  }
  function stop() {
    clearTimeout(timer); timer = undefined;
    setPlayState(false);
  }
  function showAtlas() {
    if (!atlasOverview) return;
    const wasInFlow = !inAtlas && Boolean(active);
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
      if (wasInFlow) triggerEnter(atlasMapEl);
    }
  }
  function show(id, focus) {
    if (atlasOverview && (!id || id === 'atlas')) {
      showAtlas();
      return;
    }
    const wasInAtlas = inAtlas;
    inAtlas = false;
    if (atlasOverview) atlasOverview.hidden = true;
    active = sections.find(section => section.id === id) || sections.find(section => section.hasAttribute('data-start')) || sections[0];
    const activePanel = active.closest('[data-flow-panel]');
    for (const panel of flowPanels) panel.hidden = panel !== activePanel;
    if (atlasBack) atlasBack.hidden = !flowPanels.length;
    if (play) play.hidden = false;
    if (atlasSelect && activePanel) atlasSelect.value = activePanel.dataset.flowPanel;
    if (headerTitle && !atlasSelect && active.dataset.flowTitle) headerTitle.textContent = active.dataset.flowTitle;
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
        const mapEl = map.querySelector('.map');
        if (!graphs.has(map)) graphs.set(map, mountMap(mapEl));
        const ctrl = graphs.get(map);
        ctrl.size?.();
        ctrl.syncSelected?.();
        ctrl.reveal({ smooth: !wasInAtlas });
        if (wasInAtlas) triggerEnter(mapEl);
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
  if (installPill) {
    const installCode = installPill.querySelector('[data-install-code]');
    const commands = {
      skill: 'npx skills add nicgpk/flow-atlas --skill flow-atlas',
      cli: 'npx @ngweepk/flow-atlas discover http://localhost:3000 --capture'
    };
    installPill.addEventListener('click', event => {
      const tab = event.target.closest('[data-install-tab]');
      if (tab) {
        const mode = tab.dataset.installTab;
        for (const btn of installPill.querySelectorAll('[data-install-tab]')) {
          btn.setAttribute('aria-pressed', String(btn === tab));
        }
        if (installCode && commands[mode]) installCode.textContent = commands[mode];
        return;
      }
      if (event.target.closest('[data-install-copy]')) {
        void copyText(installCode?.textContent || commands.skill, 'Command copied.');
        return;
      }
      if (event.target.closest('[data-install-close]')) {
        installPill.hidden = true;
      }
    });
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
    go(stepId, false);
    if (link.classList.contains('node') || link.classList.contains('edge-pill')) {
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
      let prevStepId = '';
      function next() {
        const curSec = frames[index++];
        show(curSec.id, false);
        const activeMapEl = maps.find(m => !m.hidden);
        const ctrl = activeMapEl && graphs.get(activeMapEl);
        ctrl?.pulseStep?.(prevStepId, curSec.dataset.stepId, curSec.dataset.scenarioId);
        prevStepId = curSec.dataset.stepId;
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
  const scenarios = options.scenarios || [];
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
  const statusVal = frame.status === 'mismatch' ? 'mismatch' : frame.status === 'unverified' ? 'unverified' : 'verified';
  const statusText = statusVal === 'mismatch' ? 'Needs review' : statusVal === 'unverified' ? 'Unverified' : 'Verified';
  const hasFailure = frame.status === 'mismatch' || Boolean(frame.reason) || (frame.checks || []).some(c => !c.passed);
  const routeText = normalizeText(frame.pageUrl);
  const chips = [
    routeText ? `<span class="inspector-chip" title="${escape(routeText)}">${escape(routeText)}</span>` : ''
  ].filter(Boolean).join('');
  const outBranches = [];
  const branchItems = [];
  const seenBranches = new Set();
  scenarios.forEach((alt, altIdx) => {
    if (alt === path) return;
    const altFrames = alt.frames || [];
    const fi = altFrames.findIndex(f => f.id === frame.id);
    let nextF = fi >= 0 ? altFrames[fi + 1] : null;
    let nextIdx = fi >= 0 ? fi + 1 : -1;
    if (!nextF && alt.origin === frame.id && altFrames.length) { nextF = altFrames[0]; nextIdx = 0; }
    if (!nextF || nextIdx < 0) return;
    const bLabel = normalizeText(nextF.trigger) || nextF.title;
    const key = `${nextF.id}::${bLabel}`;
    if (seenBranches.has(key)) return;
    seenBranches.add(key);
    const targetId = `${prefix}step-${altIdx}-${nextIdx}`;
    branchItems.push({ label: bLabel, scenarioId: alt.id, nextFrameId: nextF.id, scenarioTitle: alt.title, targetId });
    outBranches.push(`<a class="inspector-branch-btn" data-jump href="#${targetId}" title="${escape(alt.title)}"><span aria-hidden="true">↳</span><span>${escape(bLabel)}</span></a>`);
  });
  const branchBlock = outBranches.length
    ? `<div class="inspector-branches"><span class="inspector-sublabel">Branches from here</span><div class="inspector-branch-list">${outBranches.join('')}</div></div>`
    : '';
  const quietBlock = quietFacts.length
    ? `<button type="button" class="inline-toggle quiet-toggle" data-toggle-next data-label-closed="Show ${quietFacts.length} inactive flags (false)" data-label-open="Hide ${quietFacts.length} inactive flags" aria-expanded="false">Show ${quietFacts.length} inactive flags (false)</button><div class="quiet-facts" hidden>${factRows(quietFacts)}</div>`
    : '';
  const checksHtml = frame.checks?.length
    ? `<div class="check-cards">${frame.checks.map(check =>
        `<div class="check-card ${check.passed ? 'is-pass' : 'is-fail'}"><div class="check-card-head"><span>${check.passed ? '✓' : '!'} ${escape(check.label)}</span><span>${check.passed ? 'Matched' : 'Mismatch'}</span></div><div class="check-card-vals"><span>Expected <code>${escape(check.expected)}</code></span><span>Observed <code>${escape(summarizeValue(check.actual || 'empty', { maxLen: 90 }).text)}</code></span></div></div>`
      ).join('')}</div>`
    : '';
  const imgId = imageIds.get(frame.image) || '';
  const reproJson = JSON.stringify(buildReproSteps(path, frame));
  const viewportJson = frame.viewport ? JSON.stringify(frame.viewport) : '';
  const checksJson = frame.checks?.length ? JSON.stringify(frame.checks) : '';
  const changesJson = change ? JSON.stringify([{
    name: change.name,
    from: summarizeValue(change.from, { maxLen: 48 }).text,
    to: summarizeValue(change.to, { maxLen: 48, matchHint: change.hint || '' }).text
  }]) : '';
  const factsJson = allFacts.length ? JSON.stringify(allFacts.map(([k, v]) => [k, summarizeValue(v, { maxLen: 120 }).text])) : '';
  const branchesJson = branchItems.length ? JSON.stringify(branchItems) : '';
  const nonVerifiedBadge = statusVal !== 'verified' ? `<span class="inspector-status" data-status="${statusVal}">${statusText}</span>` : '';
  return `<section class="state" data-step data-path="${escape(pathKey)}" data-flow-id="${escape(flowId)}" data-flow-title="${escape(flowTitle)}" data-scenario-id="${escape(path.id)}" data-step-id="${escape(frame.id)}" data-path-title="${escape(path.title)}" data-step-title="${escape(frame.title)}" data-img-id="${escape(imgId)}" data-page-url="${escape(frame.pageUrl || '')}" data-viewport="${escape(viewportJson)}" data-repro="${escape(reproJson)}" data-checks="${escape(checksJson)}" data-reason="${escape(frame.reason || '')}" data-status="${escape(statusVal)}" data-trigger="${escape(distinctTrigger)}" data-changes="${escape(changesJson)}" data-facts="${escape(factsJson)}" data-branches="${escape(branchesJson)}" id="${stepTarget(index)}"${start ? ' data-start' : ''}>
    <div class="inspector-kicker-row"><p class="kicker" title="${escape(path.title)}">${escape(pathParts.primary)} · State ${index + 1} of ${path.frames.length}</p>${nonVerifiedBadge}</div>
    ${pathParts.detail ? `<p class="path-sub">${escape(pathParts.detail)}</p>` : ''}
    <h2 tabindex="-1">${escape(frame.title)}</h2>${chips ? `<div class="inspector-meta-chips">${chips}</div>` : ''}${distinctTrigger ? `<p class="trigger">${escape(distinctTrigger)}</p>` : ''}${outcome ? `<p>${escape(summarizeValue(outcome, { maxLen: 160 }).text)}</p>` : ''}${change ? pair(change) : ''}
    ${captureImage(imageIds, frame.image, 'Captured screen for ' + frame.title)}
    <div class="inspector-pin-list" data-step-pin-chips hidden></div>
    ${branchBlock}
    <details class="evidence"${hasFailure ? ' open' : ''}><summary>${escape(checkLabel(frame))} · Inspect evidence</summary>
      ${frame.reason ? `<p>${escape(frame.reason)}</p>` : ''}${activeFacts.length ? factRows(activeFacts) : ''}${quietBlock}
      ${checksHtml}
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
    for (const attr of ['data-from', 'data-to', 'data-track', 'data-tracks', 'data-frame', 'data-search-text', 'data-is-branch', 'data-has-narrow']) {
      if (Object.hasOwn(attrs, attr) && attrs[attr] !== '') parts.push(`${attr}="${attrs[attr]}"`);
    }
    if (Object.hasOwn(attrs, 'hidden')) parts.push('hidden');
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
    for (const attr of ['data-from', 'data-to', 'data-flow', 'data-atlas-flow', 'data-track', 'data-tracks', 'data-frame', 'data-cluster-owner', 'data-is-branch', 'data-cross-idx', 'data-cross-from', 'data-cross-to', 'data-lx-exp', 'data-ly-exp', 'data-lx-col', 'data-ly-col']) {
      if (Object.hasOwn(attrs, attr) && attrs[attr] !== '') parts.push(`${attr}="${attrs[attr]}"`);
    }
    if (Object.hasOwn(attrs, 'hidden')) parts.push('hidden');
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
    <main id="${escape(prefix + 'walkthrough')}" class="walkthrough-pane"><div class="inspector-head"><span class="inspector-label">Step inspector</span><button type="button" class="inspector-close" data-inspector-close aria-label="Hide step inspector" title="Hide step inspector">×</button></div>${paths.flatMap((path, p) =>
    path.frames.map((item, i) => framePage(path, item, p, i, path === scenario && item.id === frame.id, imageIds, {
      prefix, flowId: flow.id, flowTitle: flow.title, scenarios: paths
    }))).join('')}</main></div>`;
}

const sheet = `
:root{color-scheme:light;--font-sans:"Inter",-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;--base:#f6f6f5;--panel:#ffffff;--raised:#efefed;--hover:#e7e7e5;--dot:#d0cecb;--line:#e6e6e4;--line-strong:#d4d4d2;--ink:#111111;--muted:#666666;--subtle:#888888;--inv-bg:#111111;--inv-ink:#ffffff;--thumb-bg:#161618;--thumb-mat:#f2f2f0;--thumb-border:rgba(17,17,17,.09);--shadow-sm:0 1px 2px rgba(0,0,0,.03);--shadow-card:0 1px 3px rgba(0,0,0,.04),0 12px 28px rgba(0,0,0,.07);--shadow-selected:0 0 0 3px rgba(17,17,17,.08),0 8px 20px rgba(0,0,0,.07);--ok-ink:#047857;--ok-bg:#ecfdf5;--ok-border:#a7f3d0;--ok-dot:#10b981;--ok-ring:rgba(16,185,129,.2);--warn-ink:#b45309;--warn-bg:#fffbeb;--warn-border:#fde68a;--warn-dot:#f59e0b;--err-ink:#be123c;--err-bg:#fff1f2;--err-border:#fecdd3;--err-dot:#e11d48;--info-dot:#3b82f6;--neutral-dot:#9ca3af;font:14px/1.5 var(--font-sans);color:var(--ink);background:var(--base)}
:root[data-theme="dark"]{color-scheme:dark;--base:#0c0c0d;--panel:#151517;--raised:#1d1d20;--hover:#252529;--dot:#262629;--line:#27272a;--line-strong:#3a3a3f;--ink:#f5f5f5;--muted:#a1a1aa;--subtle:#71717a;--inv-bg:#f5f5f5;--inv-ink:#0c0c0d;--thumb-bg:#09090b;--thumb-mat:#1a1a1e;--thumb-border:rgba(255,255,255,.10);--shadow-sm:0 2px 8px rgba(0,0,0,.35);--shadow-card:0 2px 6px rgba(0,0,0,.45),0 14px 30px rgba(0,0,0,.5);--shadow-selected:0 0 0 3px rgba(255,255,255,.13),0 12px 28px rgba(0,0,0,.55);--ok-ink:#34d399;--ok-bg:rgba(16,185,129,.14);--ok-border:rgba(52,211,153,.3);--ok-dot:#34d399;--ok-ring:rgba(52,211,153,.22);--warn-ink:#fbbf24;--warn-bg:rgba(245,158,11,.14);--warn-border:rgba(251,191,36,.3);--warn-dot:#fbbf24;--err-ink:#fda4af;--err-bg:rgba(244,63,94,.16);--err-border:rgba(251,113,133,.32);--err-dot:#fb7185;--info-dot:#60a5fa;--neutral-dot:#71717a}
*{box-sizing:border-box}body{width:min(100% - 28px,1560px);height:100dvh;margin:0 auto;padding:10px 0 12px;display:flex;flex-direction:column;-webkit-font-smoothing:antialiased}a{color:inherit;text-underline-offset:3px}
body.is-canvas{width:100%;height:100dvh;margin:0;padding:0;overflow:hidden}
button,summary{cursor:pointer;font:inherit}button{padding:6px 12px;border-radius:8px;color:var(--inv-ink);background:var(--inv-bg);border:1px solid var(--inv-bg);font-size:12px;font-weight:600}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;border-bottom:1px solid var(--line);padding-bottom:10px;margin-bottom:12px;flex:none}
body.is-canvas header{position:fixed;top:0;left:0;right:0;height:48px;z-index:25;pointer-events:auto;padding:0 14px;background:color-mix(in srgb,var(--base) 92%,transparent);backdrop-filter:blur(12px);border-bottom:1px solid var(--line);margin-bottom:0;align-items:center;flex-wrap:nowrap}
.export-hud-left,.header-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px;max-width:100%}
body.is-canvas .export-hud-left{pointer-events:auto;flex-direction:row;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0}
body.is-canvas .export-hud-left .brand{gap:0;font-size:0;flex:none}
body.is-canvas .export-hud-left h1{font-size:14px;line-height:1.2;letter-spacing:-.015em;font-weight:620;margin:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:26ch}
body.is-canvas .header-actions{pointer-events:auto;flex-wrap:nowrap;gap:4px;min-width:0}
body.is-canvas .header-actions button{height:30px;padding:0 9px;border-radius:7px;font-size:12px;font-weight:550;background:transparent;color:var(--muted);border:1px solid transparent;white-space:nowrap}
body.is-canvas .header-actions button:enabled:hover{background:var(--hover);color:var(--ink)}
body.is-canvas .header-actions #play{background:var(--inv-bg);color:var(--inv-ink);border-color:var(--inv-bg);padding:0 11px;font-weight:600}
body.is-canvas .header-actions #play:enabled:hover{opacity:.88;background:var(--inv-bg);color:var(--inv-ink)}
body.is-canvas .header-actions #inspector-toggle[aria-pressed="true"]{background:var(--raised);color:var(--ink)}
body.is-canvas .header-actions #theme-toggle,#theme-toggle{width:30px;height:30px;padding:0;display:inline-grid;place-items:center;background:transparent;color:var(--muted);border:1px solid transparent}
#theme-toggle:enabled:hover{background:var(--hover);color:var(--ink)}
.hud-sep{width:1px;height:16px;background:var(--line);margin:0 2px;flex:none}
.hud-slash{color:var(--line-strong);font-size:14px;font-weight:400;padding:0 1px;user-select:none;flex:none}
.hud-select-wrap{position:relative;display:inline-flex;align-items:center;min-width:0}
#atlas-flow-select{appearance:none;border:0;background:transparent;color:var(--ink);height:30px;padding:0 22px 0 8px;border-radius:7px;font:12.5px/1.2 var(--font-sans);font-weight:550;max-width:min(220px,36vw);min-width:0;cursor:pointer;text-overflow:ellipsis}
#atlas-flow-select:hover{background:var(--hover)}
.hud-chevron{position:absolute;right:7px;pointer-events:none;font-size:10px;color:var(--muted)}
#play{display:inline-flex;align-items:center;gap:6px}
.play-ico{font-size:10px;line-height:1}
.brand{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:650;color:var(--ink)}.brand img{margin:0;border-radius:6px;display:block}
.kicker,dt,.muted,.trigger,.path p,.path-sub{color:var(--muted)}.kicker,.pair>span{font:10.5px/1.4 var(--font-mono);text-transform:uppercase;letter-spacing:.05em}
.path-sub{font-size:11.5px;margin:2px 0 4px}
h1,h2,h3,p,figure,dl,dd{margin:0}h1{font-size:clamp(15px,1.5vw,19px);line-height:1.18;letter-spacing:-.025em;font-weight:650;margin:2px 0 1px}
h2{font-size:17px;line-height:1.25;font-weight:650;letter-spacing:-.015em;margin:3px 0}p+p{margin-top:5px}
.flow-shell{position:relative;display:block;flex:1;min-height:0;width:100%;height:100%}
.navigator,#walkthrough,.walkthrough-pane{background:var(--panel);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow-sm);overflow:hidden;height:100%;display:flex;flex-direction:column}
body.is-canvas .navigator{border:0;border-radius:0;box-shadow:none;background:transparent;height:100%;width:100%}
.navigator .path{flex:1;min-height:0;display:flex;flex-direction:column}
#walkthrough,.walkthrough-pane{overflow-y:auto;scrollbar-width:thin}
body.is-canvas .walkthrough-pane{display:none!important}
.inspector-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 14px;border-bottom:1px solid var(--line);background:transparent;position:sticky;top:0;z-index:2}
.inspector-label{font:10.5px/1.3 var(--font-mono);text-transform:uppercase;letter-spacing:.05em;color:var(--subtle);font-weight:600}
.inspector-close{min-width:24px;min-height:24px;padding:0;border-radius:6px;font-size:16px;line-height:1;background:transparent;color:var(--muted);border:0}
.inspector-close:hover{background:var(--hover);color:var(--ink)}
.atlas-overview-shell{flex:1;min-height:0;display:flex;flex-direction:column;width:100%;height:100%}
.atlas-overview-shell .navigator{flex:1;min-height:0}
.atlas-flow-panel{flex:1;min-height:0;display:flex;flex-direction:column;width:100%;height:100%}
#atlas-back{width:28px;height:28px;padding:0;display:inline-grid;place-items:center;border:0;border-radius:7px;background:transparent;color:var(--muted);font-size:14px;flex:none}
#atlas-back:hover{background:var(--hover);color:var(--ink)}
.install-pill{position:fixed;top:58px;right:16px;z-index:20;display:inline-flex;align-items:center;gap:5px;height:32px;max-width:min(520px,calc(100vw - 32px));min-width:0;padding:3px 6px 3px 4px;border-radius:999px;background:color-mix(in srgb,var(--panel) 92%,transparent);backdrop-filter:blur(12px);border:1px solid var(--line);box-shadow:0 2px 10px rgba(0,0,0,.04)}
.install-tabs{display:inline-flex;gap:1px;background:var(--raised);padding:2px;border-radius:999px;border:0;flex:none}
.install-pill .install-tabs button{height:20px;padding:0 8px;border:0;border-radius:999px;background:transparent;color:var(--muted);font-size:10.5px;font-weight:600}
.install-pill .install-tabs button:hover{color:var(--ink)}
.install-pill .install-tabs button[aria-pressed="true"]{background:var(--panel);color:var(--ink);box-shadow:0 1px 2px rgba(0,0,0,.06)}
.install-pill code{font-family:var(--font-mono);font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding:0 4px;min-width:0}
.install-pill .install-copy{height:22px;padding:0 9px;border-radius:999px;font-size:11px;font-weight:560;background:var(--raised);color:var(--ink);border:0;flex:none}
.install-pill .install-copy:enabled:hover{background:var(--hover);color:var(--ink)}
.install-pill .install-close{min-width:20px;width:20px;height:20px;padding:0;border:0;border-radius:999px;background:transparent;color:var(--subtle);font-size:13px;line-height:1;flex:none}
.install-pill .install-close:enabled:hover{background:var(--hover);color:var(--ink)}
.state{padding:14px 16px 16px;overflow-wrap:anywhere}.state h2:focus{outline:0}.state.is-step-enter-next{animation:step-enter-next .18s cubic-bezier(.16,1,.3,1)}.state.is-step-enter-prev{animation:step-enter-prev .18s cubic-bezier(.16,1,.3,1)}@keyframes step-enter-next{from{opacity:0;transform:translateX(8px)}to{opacity:1;transform:none}}@keyframes step-enter-prev{from{opacity:0;transform:translateX(-8px)}to{opacity:1;transform:none}}.inspector-kicker-row{display:flex;align-items:center;justify-content:space-between;gap:8px}.inspector-status{display:inline-flex;align-items:center;gap:5px;flex:none;padding:2px 8px;border-radius:999px;font-size:10.5px;font-weight:600;border:1px solid var(--line-strong);background:var(--raised);color:var(--muted)}.inspector-status::before{content:"";width:6px;height:6px;border-radius:999px;background:var(--neutral-dot)}.inspector-status[data-status="verified"]{background:var(--ok-bg);border-color:var(--ok-border);color:var(--ok-ink)}.inspector-status[data-status="verified"]::before{background:var(--ok-dot)}.inspector-status[data-status="mismatch"]{background:var(--err-bg);border-color:var(--err-border);color:var(--err-ink)}.inspector-status[data-status="mismatch"]::before{background:var(--err-dot)}.inspector-meta-chips{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin:6px 0 4px}.inspector-chip{display:inline-flex;align-items:center;gap:4px;max-width:100%;padding:2px 7px;border-radius:6px;border:1px solid var(--line);background:var(--raised);color:var(--muted);font-family:var(--font-mono);font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.inspector-pin-list{display:flex;flex-direction:column;gap:5px;margin:6px 0}.inspector-pin-item{display:flex;align-items:center;gap:7px;width:100%;padding:6px 8px;border-radius:8px;border:1px solid var(--warn-border);background:var(--warn-bg);color:var(--ink);text-align:left;font-size:11.5px}.inspector-pin-item:hover{border-color:var(--warn-dot)}.inspector-pin-item .pin-badge{width:18px;height:18px;font-size:10px}.inspector-pin-note{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.inspector-branches{display:flex;flex-direction:column;gap:5px;margin:8px 0}.inspector-sublabel{font:10px/1.3 var(--font-mono);text-transform:uppercase;letter-spacing:.05em;color:var(--subtle);font-weight:600}.inspector-branch-list{display:flex;flex-wrap:wrap;gap:5px}.inspector-branch-btn{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:4px 9px;border-radius:8px;border:1px dashed var(--line-strong);background:var(--raised);color:var(--ink);font-size:11.5px;font-weight:550;text-decoration:none}.inspector-branch-btn:hover{border-style:solid;border-color:var(--ink);background:var(--hover)}.check-cards{display:flex;flex-direction:column;gap:6px;margin-top:8px}.check-card{padding:7px 9px;border-radius:8px;border:1px solid var(--line);background:var(--panel);font-size:11.5px;display:flex;flex-direction:column;gap:4px}.check-card.is-pass{border-color:var(--ok-border);background:var(--ok-bg);color:var(--ok-ink)}.check-card.is-fail{border-color:var(--err-border);background:var(--err-bg);color:var(--err-ink)}.check-card-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:600}.check-card-vals{display:flex;flex-wrap:wrap;gap:4px 6px;font-family:var(--font-mono);font-size:10.5px;opacity:.92}.check-card-vals code{padding:1px 5px;border-radius:4px;background:color-mix(in srgb,var(--panel) 78%,transparent);border:1px solid var(--line)}.trigger{font-size:12px;margin:8px 0 10px;padding:8px 11px;border-radius:10px;background:var(--raised);border:1px solid var(--line);color:var(--ink)}
.pair{background:var(--raised);border:1px solid var(--line);border-radius:10px;padding:8px 11px;margin:8px 0}.pair>span{display:block;color:var(--subtle);margin-bottom:4px}.pair-row{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 5px}.pair s{font-family:var(--font-mono);font-size:11px;color:var(--muted);padding:1px 6px;border-radius:5px;background:var(--panel);border:1px solid var(--line)}.pair strong{font-family:var(--font-mono);font-size:11px;color:var(--inv-ink);background:var(--inv-bg);padding:2px 7px;border-radius:5px}
.inline-toggle{display:inline-block;margin-top:6px;padding:2px 7px;border-radius:6px;border:1px solid var(--line-strong);background:var(--panel);color:var(--muted);font-size:11px;font-weight:500}.inline-toggle:hover{color:var(--ink);background:var(--hover)}
.pair-full{margin-top:8px;padding-top:8px;border-top:1px solid var(--line);display:grid;gap:6px}.pair-full small{display:block;font:10px/1.3 var(--font-mono);text-transform:uppercase;color:var(--subtle);margin-bottom:2px}.pair-full p{font-family:var(--font-mono);font-size:11px;line-height:1.45;background:var(--panel);border:1px solid var(--line);border-radius:7px;padding:6px 8px;max-height:150px;overflow-y:auto}
figure{position:relative;background:var(--thumb-mat,var(--raised));border:1px solid var(--line-strong);border-radius:12px;text-align:center;margin:10px 0;padding:6px}
figure img{border:1px solid var(--line)}
.shot-figure{cursor:zoom-in;padding:0;background:var(--panel);border-radius:10px;overflow:hidden;transition:border-color .15s ease}.shot-figure:hover{border-color:var(--ink)}.shot-figure img{border:0;border-radius:0}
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
dialog::backdrop{background:rgba(252,252,251,.86);backdrop-filter:blur(12px)}
:root[data-theme="dark"] dialog::backdrop{background:rgba(12,12,13,.84)}
.dialog-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 16px;border-bottom:1px solid var(--line)}.dialog-head h2{font-size:15px;font-weight:600;margin:0}.dialog-head button{min-width:30px;min-height:30px;padding:0;border-radius:8px;font-size:16px;background:var(--panel);color:var(--ink);border:1px solid var(--line-strong)}
dialog img{display:block;max-height:80dvh;max-width:92vw;width:auto;height:auto;margin:auto;background:var(--thumb-bg);border-radius:0}
[hidden]{display:none!important}
@media(max-width:900px){.install-pill{display:none!important}}
@media(max-width:760px){body.is-canvas{height:auto;overflow:auto;padding:10px 12px 20px;gap:10px}body.is-canvas header{position:static;height:auto;min-height:48px;pointer-events:auto;gap:6px 10px;padding:6px 0;align-items:center;flex-wrap:wrap}body.is-canvas .export-hud-left,body.is-canvas .header-actions{background:transparent;border:0;box-shadow:none;padding:0;backdrop-filter:none;border-radius:0;height:auto;min-height:0;flex-wrap:wrap}body.is-canvas .export-hud-left{flex:1 1 auto;gap:6px}body.is-canvas .export-hud-left h1{font-size:14.5px;max-width:none}body.is-canvas #atlas-flow-select{border:1px solid var(--line-strong);background:var(--panel);max-width:100%}.flow-shell{height:auto;min-height:0;display:grid;grid-template-columns:minmax(0,1fr);gap:12px}.navigator,body.is-canvas .navigator{height:auto;overflow:hidden;border:1px solid var(--line);border-radius:14px;background:var(--panel);box-shadow:var(--shadow-sm)}body.is-canvas .walkthrough-pane,#walkthrough,.walkthrough-pane{display:none!important}}
@media print{.flow-shell{display:block;height:auto}.navigator,#play,#theme-toggle,.inspector-head,.install-pill,.moves,.shot-expand-hint,.inline-toggle{display:none!important}.walkthrough-pane,.state[hidden]{display:block!important}.state,figure{break-inside:avoid}}
@keyframes ui-drawer-in{from{opacity:0;transform:translateX(16px) scale(.985)}to{opacity:1;transform:none}}
@keyframes ui-toast-in{from{opacity:0;transform:translate(-50%,8px) scale(.97)}to{opacity:1;transform:translate(-50%,0) scale(1)}}
.feedback-drawer:not([hidden]){animation:ui-drawer-in .2s cubic-bezier(.16,1,.3,1)}
#toast:not([hidden]){animation:ui-toast-in .18s cubic-bezier(.16,1,.3,1)}
::view-transition-old(root),::view-transition-new(root){animation:none;mix-blend-mode:normal}
::view-transition-old(root){z-index:1}
::view-transition-new(root){z-index:9999}
:root.theme-to-light::view-transition-old(root){z-index:9999}
:root.theme-to-light::view-transition-new(root){z-index:1}
:root.theme-transitioning,:root.theme-transitioning *,:root.theme-transitioning *::before,:root.theme-transitioning *::after{transition:none!important}
@keyframes theme-icon-pop{from{transform:rotate(-35deg) scale(.82);opacity:.65}to{transform:none;opacity:1}}
#theme-toggle svg{animation:theme-icon-pop .26s cubic-bezier(.16,1,.3,1)}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.001ms!important;animation-iteration-count:1!important;transition-duration:.001ms!important}}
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

const installBarHtml = enabled => enabled
  ? `<div class="install-pill" data-install-pill><div class="install-tabs" role="group" aria-label="Install method"><button type="button" data-install-tab="skill" aria-pressed="true">Skill</button><button type="button" data-install-tab="cli" aria-pressed="false">CLI</button></div><code data-install-code>npx skills add nicgpk/flow-atlas --skill flow-atlas</code><button type="button" class="install-copy" data-install-copy>Copy</button><button type="button" class="install-close" data-install-close aria-label="Dismiss install command" title="Dismiss">×</button></div>`
  : '';

export async function renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, feedbackFile = defaultFeedbackFile, feedbackPins = null, rootDir = project, showInstallBar = true }) {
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
  <title>${escape(title)} · Flow Atlas</title><style>${sheet}\n${offlinePinStyles}\n${mapStyles}</style></head><body class="is-canvas">
  <header><div class="export-hud-left"><div class="brand">${mark ? `<img src="${mark}" width="22" height="22" alt="">` : ''}<span>Flow Atlas</span></div><h1${time ? ` title="Captured ${escape(time)}"` : ''}>${escape(title)}</h1></div><div class="header-actions"><button id="play" type="button" aria-label="Play walkthrough" title="Play walkthrough" hidden><span class="play-ico" aria-hidden="true">▶</span><span class="play-lbl">Play</span></button><button id="feedback-btn" type="button" aria-expanded="false" aria-controls="feedback-drawer" hidden>Feedback</button><span class="hud-sep" aria-hidden="true"></span><button id="theme-toggle" type="button" aria-label="Switch to dark mode" title="Switch to dark mode" hidden></button></div></header>
  ${installBarHtml(showInstallBar)}${body}${offlinePinOverlaysMarkup}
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

export async function renderAtlasExport({ report, projectName = 'Flow Atlas', evidenceDir, seedDir, feedbackFile = defaultFeedbackFile, feedbackPins = null, rootDir = project, collapseBranchesThreshold = 0, showInstallBar = true }) {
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
    showDensityToggle: false,
    collapseBranchesThreshold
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
    '<option value="__atlas__">All flows</option>',
    ...flows.map((f, i) => `<option value="${i}">${escape(f.title)}</option>`)
  ].join('');
  const time = when(report.captured);
  const script = `(${snapshotReader.toString()})(${mountFlowMap.toString()},${createFeedbackRuntime.toString()});`.replace(/\r\n?/g, '\n');
  const scriptPolicy = "'sha256-" + createHash('sha256').update(script, 'utf8').digest('base64') + "'";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src ${scriptPolicy}; base-uri 'none'; form-action 'none'">
  ${mark ? `<link rel="icon" type="image/svg+xml" href="${mark}">` : ''}
  <title>${escape(projectName)} · Flow Atlas</title><style>${sheet}\n${offlinePinStyles}\n${mapStyles}</style></head><body class="is-canvas">
  <header><div class="export-hud-left"><button id="atlas-back" type="button" aria-label="Back to all flows" title="Back to all flows" hidden>←</button><div class="brand">${mark ? `<img src="${mark}" width="22" height="22" alt="">` : ''}<span>Flow Atlas</span></div><h1 id="export-header-title"${time ? ` title="Captured ${escape(time)}"` : ''}>${escape(projectName)}</h1><span class="hud-slash" aria-hidden="true">/</span><div class="hud-select-wrap"><select id="atlas-flow-select" aria-label="Jump to flow">${selectOptions}</select><span class="hud-chevron" aria-hidden="true">▾</span></div></div><div class="header-actions"><button id="play" type="button" aria-label="Play walkthrough" title="Play walkthrough" hidden><span class="play-ico" aria-hidden="true">▶</span><span class="play-lbl">Play</span></button><button id="feedback-btn" type="button" aria-expanded="false" aria-controls="feedback-drawer" hidden>Feedback</button><span class="hud-sep" aria-hidden="true"></span><button id="theme-toggle" type="button" aria-label="Switch to dark mode" title="Switch to dark mode" hidden></button></div></header>
  ${installBarHtml(showInstallBar)}${overviewHtml}${panelsHtml}${offlinePinOverlaysMarkup}
  <script type="application/json" id="atlas-images">${storeJson}</script><script type="application/json" id="atlas-hitmaps">${hitMapsJson}</script><script type="application/json" id="atlas-feedback">${feedbackJson}</script><script>${script}</script></body></html>`;
  return { html, defaultFilename: 'flow-atlas.html' };
}

export async function exportWalkthrough({ out, flowId, caseId, all = false, projectName = target.name, evidenceDir = evidence, seedDir = target.seed, feedbackFile = defaultFeedbackFile, featured = target.featured, rootDir = project, collapseBranchesThreshold = 0, showInstallBar = true } = {}) {
  const report = await readReportFile(evidenceDir, seedDir);
  if (!report) throw Error('No captured report found. Run flow-atlas capture first.');
  const { html, defaultFilename } = all
    ? await renderAtlasExport({ report, projectName, evidenceDir, seedDir, feedbackFile, rootDir, collapseBranchesThreshold, showInstallBar })
    : await renderWalkthrough({ report, flowId, caseId, featured, evidenceDir, seedDir, feedbackFile, rootDir, showInstallBar });
  const destination = resolve(out || defaultFilename);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, html, 'utf8');
  return destination;
}
