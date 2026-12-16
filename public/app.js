import { openRecorder } from './recorder.js';
const $ = selector => document.querySelector(selector);
import { escape, safeImage, mapView, atlasView, focusFrame, primaryPath, mainOrigin, keyChange, changeStrip, checkLabel, checkContainsHint, normalizeText, summarizeValue } from './walkthrough.js';
import { openShare } from './snapshot.js';
import { mountFlowMap } from './graph-controls.js';
import { buildReproSteps, countNodeOpenPins, decodePinsToken, formatElementBrief, formatFeedbackMarkdown, mountPinLightbox, pinCountMap } from './feedback.js';

const formatTime = value => value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const saved = JSON.parse(document.querySelector('#saved-captures')?.textContent || 'null');
const assetURL = path => saved?.assets[path] || path;

const PLAY_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>';
const PAUSE_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
const PREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>';
const NEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
const ZOOM_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
const PIN_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s-6-5.33-6-10a6 6 0 1 1 12 0c0 4.67-6 10-6 10z"/><circle cx="12" cy="11" r="2.2"/></svg>';
const MOON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const SUN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

let report, controlsFlow, loaded = false, startingCapture = false;
let status = {}, playing = false, timer, toastTimer;
let feedbackStore = { version: 1, updated: null, pins: [] };
let feedbackFilter = 'open';
let feedbackRevision = '';
let mappedFlow, mappedPath, mappedDensity, mappedAllBranches, mappedView, graph;
let mapDensity = 'screens';
let showAllBranches = null;
const effectiveAllBranches = flow => showAllBranches !== null
  ? showAllBranches
  : ((flow?.scenarios?.length || 0) > 2 && (flow?.scenarios?.length || 0) <= 12);

function applyTheme(theme) {
  const dark = theme === 'dark';
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#0c0c0d' : '#f5f5f4';
  const btn = $('#theme-toggle');
  if (btn) {
    btn.innerHTML = dark ? SUN_SVG : MOON_SVG;
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }
}
try {
  applyTheme(localStorage.getItem('flow-atlas-theme') === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}
$('#theme-toggle')?.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  try { localStorage.setItem('flow-atlas-theme', next); } catch {}
});

function selected() {
  const q = new URLSearchParams(saved ? location.hash.slice(1) : location.search);
  const landing = !['flow', 'case', 'step', 'view'].some(key => q.has(key));
  const hasMultiFlows = (report?.flows?.length || 0) > 1;
  const view = hasMultiFlows && (q.get('view') === 'atlas' || (landing && !status.featured)) ? 'atlas' : 'map';
  const flow = report?.flows.find(f => f.id === (landing ? status.featured?.flow : q.get('flow'))) || report?.flows[0];
  const scenario = flow?.scenarios.find(s => s.id === (landing ? status.featured?.path : q.get('case'))) || (flow && primaryPath(flow));
  const frame = scenario?.frames.find(f => f.id === q.get('step')) || (landing && scenario ? focusFrame(scenario) : scenario?.frames[0]);
  return { flow, scenario, frame, view };
}
function route(flow, scenario, step, view = 'map') {
  const query = view === 'atlas' ? new URLSearchParams({ view: 'atlas' }) : new URLSearchParams({ flow });
  if (view === 'atlas') {
    if (flow) query.set('flow', flow);
  } else {
    if (scenario) query.set('case', scenario);
    if (step) query.set('step', step);
  }
  return (saved ? '#' : '?') + query;
}
function navigate(href, replace = false) {
  if (!replace) stopReplay();
  history[replace ? 'replaceState' : 'pushState'](null, '', href);
  render();
}
function notify(text) {
  $('#toast').textContent = text; $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 2200);
}
function stopReplay() { clearTimeout(timer); playing = false; }
function replay() {
  if (playing) { stopReplay(); render(); return; }
  const { flow, scenario } = selected();
  const frames = scenario.frames.filter(f => safeImage(f.image));
  if (!frames.length) return;
  playing = true;
  let index = 0;
  function show() {
    navigate(route(flow.id, scenario.id, frames[index].id), true);
    index++;
    if (index < frames.length) timer = setTimeout(show, 1500);
    else { stopReplay(); render(); }
  }
  show();
}
const scenarioPrefix = value => value === 'mismatch' ? '⚠ ' : value === 'unverified' ? '○ ' : '';
function ensurePickerStatus() {
  let badge = $('#picker-status');
  if (badge) return badge;
  const selectWrap = $('#walkthrough')?.closest('.select-wrap');
  if (!selectWrap) return null;
  const row = document.createElement('div');
  row.className = 'picker-row';
  selectWrap.replaceWith(row);
  badge = document.createElement('span');
  badge.id = 'picker-status';
  badge.className = 'status-badge';
  badge.setAttribute('aria-live', 'polite');
  badge.hidden = true;
  row.append(selectWrap, badge);
  return badge;
}
function updatePickerStatus(flow, scenario, view = 'map') {
  const badge = ensurePickerStatus();
  if (!badge) return;
  if (view === 'atlas' && report?.flows?.length) {
    const flows = report.flows;
    const mismatchFlows = flows.filter(f => f.scenarios?.some(s => s.status === 'mismatch')).length;
    const allVerified = flows.every(f => f.scenarios?.every(s => s.status === 'verified'));
    const active = mismatchFlows > 0 ? 'mismatch' : allVerified ? 'verified' : 'unverified';
    badge.dataset.status = active;
    if (mismatchFlows > 0) badge.dataset.alerts = 'true';
    else delete badge.dataset.alerts;
    badge.textContent = mismatchFlows > 0
      ? `${mismatchFlows} ${mismatchFlows === 1 ? 'flow needs' : 'flows need'} review`
      : allVerified ? 'All verified' : 'Unverified';
    badge.hidden = false;
    return;
  }
  if (!flow || !scenario) { badge.hidden = true; return; }
  const active = scenario.status === 'mismatch' ? 'mismatch' : scenario.status === 'unverified' ? 'unverified' : 'verified';
  const label = active === 'mismatch' ? 'Needs review' : active === 'unverified' ? 'Unverified' : 'Verified';
  const mismatches = flow.scenarios.filter(item => item.status === 'mismatch').length;
  let text = label;
  if (mismatches > 0) {
    text = active === 'mismatch'
      ? (mismatches > 1 ? `${label} · ${mismatches} paths` : label)
      : `${label} · ${mismatches} need${mismatches === 1 ? 's' : ''} review`;
  }
  badge.dataset.status = active;
  if (mismatches > 0) badge.dataset.alerts = 'true';
  else delete badge.dataset.alerts;
  badge.textContent = text;
  badge.hidden = false;
}
function renderControls(flow, scenario, view = 'map') {
  if (flow !== controlsFlow) {
    $('#source-title').textContent = `Source branches (${flow.source.rules.length})`;
    $('#source-panel').hidden = !flow.source.rules.length;
    $('#rules').innerHTML = flow.source.rules.map(rule => {
      const linked = flow.scenarios.some(item => rule.covers.includes(item.id) && item.status === 'verified');
      return `<div class="rule"><p>${escape(rule.label)}</p><code>${escape(rule.file)}:${escape(rule.line)}</code>
        <small>${linked ? 'Linked to a verified scenario' : 'Source only · unverified'}</small></div>`;
    }).join('');
    $('#target-link').href = new URL(flow.path, new URL(status.targetBase, location.href)).href;
    const verified = flow.scenarios.filter(item => item.status === 'verified').length;
    $('#capture-note').textContent = `${verified} of ${flow.scenarios.length} paths matched their checks · Captured ${formatTime(flow.captured)}`;
    $('#capture-note').hidden = false;
    controlsFlow = flow;
  }
  const viewSwitch = $('#view-switch');
  if (viewSwitch) {
    const multiFlows = (report?.flows?.length || 0) > 1;
    viewSwitch.hidden = !multiFlows;
    const atlasBtn = viewSwitch.querySelector('[data-view="atlas"]');
    const flowBtn = viewSwitch.querySelector('[data-view="map"]');
    if (atlasBtn) {
      atlasBtn.textContent = `Atlas (${report?.flows?.length || 0})`;
      atlasBtn.setAttribute('aria-pressed', String(view === 'atlas'));
    }
    if (flowBtn) flowBtn.setAttribute('aria-pressed', String(view === 'map'));
  }
  $('#walkthrough').value = route(flow.id, scenario.id, focusFrame(scenario)?.id);
  const selectWrap = $('#walkthrough')?.closest('.select-wrap');
  if (selectWrap) selectWrap.hidden = (report?.flows?.length || 0) <= 1;
  updatePickerStatus(flow, scenario, view);
  $('#replay').disabled = view === 'atlas' || !scenario.frames.some(item => safeImage(item.image));
  $('#replay').dataset.playing = String(playing);
  $('#play-icon').innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
  $('#play-label').textContent = playing ? 'Pause' : 'Play';
  $('#target-link').hidden = !status.connected;
  $('[data-record]').hidden = !status.recordable || !flow.surface;
}

function changedFacts(previous, current) {
  if (!previous || !current || current.status === 'unverified' || previous.status === 'unverified') return [];
  const facts = current.facts || {}, prior = previous.facts || {};
  const ordered = ['Action', ...(current.checks || []).map(c => c.label), ...Object.keys(facts)];
  const seen = new Set(), out = [];
  for (const name of ordered) {
    if (seen.has(name) || name === 'Feedback') continue;
    seen.add(name);
    if (Object.hasOwn(facts, name) && Object.hasOwn(prior, name) && facts[name] !== prior[name]) {
      out.push({ name: name === 'Action' ? 'Available action' : name, from: prior[name], to: facts[name], hint: checkContainsHint(current, name) });
    }
  }
  return out;
}

function evidenceView(scenario, frame) {
  const index = scenario.frames.indexOf(frame);
  const previous = scenario.frames[index - 1];
  const deltas = changedFacts(previous, frame);
  const primaryChange = deltas[0] || keyChange(previous, frame);
  const allDeltas = deltas.length ? deltas.slice(0, 2) : (primaryChange ? [primaryChange] : []);
  const failedChecks = (frame.checks || []).filter(c => !c.passed);
  const hasFailure = frame.status === 'mismatch' || Boolean(frame.reason) || failedChecks.length > 0;
  const changeCard = allDeltas.length === 1
    ? changeStrip(allDeltas[0], 48)
    : allDeltas.length > 1
      ? `<div class="change-strip">${allDeltas.map(d => {
          const from = summarizeValue(d.from, { maxLen: 36 });
          const to = summarizeValue(d.to, { maxLen: 36, matchHint: d.hint || '' });
          return `<div class="change-item"><small>${escape(d.name)}</small><div><s aria-label="Before"${from.truncated ? ` title="${escape(from.full)}"` : ''}>${escape(from.text)}</s><span aria-hidden="true">→</span><strong aria-label="After"${to.truncated ? ` title="${escape(to.full)}"` : ''}>${escape(to.text)}</strong></div></div>`;
        }).join('')}</div>`
      : '';
  const failureBlock = hasFailure ? `<div class="failure-card" role="alert">
    <div class="failure-card-head"><span>Needs review</span><span>${escape(checkLabel(frame))}</span></div>
    ${frame.reason ? `<p class="reason">${escape(frame.reason)}</p>` : ''}
    ${failedChecks.length ? `<ul class="checks">${failedChecks.map(c =>
      `<li class="is-fail"><strong>! ${escape(c.label)}</strong> · Expected ${escape(c.expected)} · Observed ${escape(summarizeValue(c.actual || 'empty', { maxLen: 120 }).text)}</li>`).join('')}</ul>` : ''}
  </div>` : '';
  const stepOpenPins = countStepOpenPins(selected().flow?.id, scenario.id, frame.id);
  const expandBtn = safeImage(frame.image)
    ? `<button class="shot dock-zoom-btn${stepOpenPins ? ' has-pins' : ''}" type="button" data-zoom aria-label="Enlarge captured screen" title="Open fullscreen & drop feedback pins (double-click any card)">${ZOOM_SVG}<span>${stepOpenPins ? `Expand · ${stepOpenPins} ${stepOpenPins === 1 ? 'pin' : 'pins'}` : 'Expand'}</span></button>`
    : '';
  const rawTrigger = normalizeText(frame.trigger);
  const distinctTrigger = rawTrigger && rawTrigger !== normalizeText(frame.title) && rawTrigger !== normalizeText(scenario.title) ? rawTrigger : '';
  return `<section class="evidence" id="state-evidence" tabindex="-1" aria-label="State evidence">
    <div class="dock-row">
      <div class="dock-main">
        <div class="step-controls"><button data-move="-1" aria-label="Previous state" ${index === 0 ? 'disabled' : ''}>${PREV_SVG}</button>
          <span aria-live="polite">${index + 1}/${scenario.frames.length}</span>
          <button data-move="1" aria-label="Next state" ${index === scenario.frames.length - 1 ? 'disabled' : ''}>${NEXT_SVG}</button></div>
        <div class="dock-title-group">
          <h2 title="${escape(frame.title)}">${escape(frame.title)}</h2>
          ${distinctTrigger ? `<span class="dock-dot" aria-hidden="true">·</span><span class="dock-trigger" title="${escape(distinctTrigger)}">${escape(distinctTrigger)}</span>` : ''}
        </div>
        ${changeCard ? `<div class="dock-changes">${changeCard}</div>` : ''}
      </div>
      ${expandBtn ? `<div class="dock-actions">${expandBtn}</div>` : ''}
    </div>
    ${failureBlock}
  </section>`;
}

function savedFeedbackKey() {
  return 'flow-atlas-feedback:' + (report?.id || 'saved');
}
function loadSavedFeedback() {
  try {
    const raw = JSON.parse(localStorage.getItem(savedFeedbackKey()) || 'null');
    if (raw && Array.isArray(raw.pins)) return raw;
  } catch {}
  return { version: 1, updated: null, pins: Array.isArray(saved?.feedback?.pins) ? saved.feedback.pins : [] };
}
function persistSavedFeedback() {
  try { localStorage.setItem(savedFeedbackKey(), JSON.stringify(feedbackStore)); } catch {}
}
function flowPins(flowId) {
  return (feedbackStore.pins || []).filter(pin => !flowId || pin.flowId === flowId);
}
function countStepOpenPins(flowId, scenarioId, stepId) {
  if (!flowId || !stepId) return 0;
  return (feedbackStore.pins || []).filter(pin =>
    pin.status !== 'resolved' && pin.flowId === flowId && pin.scenarioId === scenarioId && pin.stepId === stepId
  ).length;
}
async function copyText(text, message) {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    notify(message || 'Copied to clipboard.');
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    notify(ok ? (message || 'Copied to clipboard.') : 'Could not copy automatically.');
    return ok;
  }
}
function downloadFeedbackFile(flow) {
  const pins = flow ? flowPins(flow.id) : (feedbackStore.pins || []);
  const blob = new Blob([JSON.stringify({ version: 1, updated: feedbackStore.updated || new Date().toISOString(), pins }, null, 2) + '\n'], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: (flow?.id || 'flow-atlas') + '-feedback.json' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify('Feedback JSON downloaded.');
}
async function createPin(payload) {
  if (saved) {
    const now = new Date().toISOString();
    const pin = {
      id: 'pin_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4),
      ...payload,
      status: 'open',
      resolution: '',
      createdAt: now,
      updatedAt: now
    };
    feedbackStore = { version: 1, updated: now, pins: [...(feedbackStore.pins || []), pin] };
    persistSavedFeedback();
    syncFeedbackUI();
    notify('Pin saved locally.');
    return pin;
  }
  const res = await fetch('/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not save pin.'); return null; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  syncFeedbackUI();
  notify('Pin saved to .flow-atlas/feedback.json.');
  return data.pin;
}
async function patchPin(id, patch) {
  if (saved) {
    const now = new Date().toISOString();
    const pins = (feedbackStore.pins || []).map(item => item.id === id ? { ...item, ...patch, updatedAt: now } : item);
    feedbackStore = { version: 1, updated: now, pins };
    persistSavedFeedback();
    syncFeedbackUI();
    return;
  }
  const res = await fetch('/api/feedback/' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify(patch)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not update pin.'); return; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  syncFeedbackUI();
}
async function removePin(id) {
  if (saved) {
    const now = new Date().toISOString();
    feedbackStore = { version: 1, updated: now, pins: (feedbackStore.pins || []).filter(item => item.id !== id) };
    persistSavedFeedback();
    syncFeedbackUI();
    notify('Pin deleted.');
    return;
  }
  const res = await fetch('/api/feedback/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'x-flow-atlas': 'capture' }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not delete pin.'); return; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  syncFeedbackUI();
  notify('Pin deleted.');
}
async function importFeedbackSource(source) {
  const value = String(source || '').trim();
  if (!value) {
    notify('Paste a review link or token first.');
    return false;
  }
  if (saved) {
    const incoming = await decodePinsToken(value);
    if (!incoming) { notify('Invalid review link or token.'); return false; }
    const existingIds = new Set((feedbackStore.pins || []).map(p => p.id));
    const added = incoming.filter(p => p && !existingIds.has(p.id));
    const now = new Date().toISOString();
    feedbackStore = { version: 1, updated: now, pins: [...(feedbackStore.pins || []), ...added] };
    persistSavedFeedback();
    syncFeedbackUI();
    notify(`Imported ${added.length} ${added.length === 1 ? 'pin' : 'pins'}.`);
    return true;
  }
  const res = await fetch('/api/feedback/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify({ source: value })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not import feedback link.'); return false; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  syncFeedbackUI();
  notify(data.imported
    ? `Imported ${data.imported} ${data.imported === 1 ? 'pin' : 'pins'}${data.skipped ? ` (${data.skipped} skipped)` : ''}.`
    : 'All pins from link already exist.');
  return true;
}
function flowMarkdownOptions() {
  const flows = report?.flows || [];
  return {
    flowTitles: Object.fromEntries(flows.map(f => [f.id, f.title])),
    flowSources: Object.fromEntries(flows.filter(f => Array.isArray(f.source?.files) && f.source.files.length).map(f => [f.id, f.source.files]))
  };
}
function allFlowPinCounts(pins) {
  const map = new Map();
  for (const pin of pins || []) {
    if (pin?.status === 'resolved' || !pin?.flowId || !pin?.scenarioId || !pin?.stepId) continue;
    const key = `${pin.flowId}::${pin.scenarioId}::${pin.stepId}`;
    map.set(key, (map.get(key) || 0) + 1);
  }
  return map;
}
function syncNodePinBadges(flow, view = 'map') {
  if (view === 'atlas') {
    const allCounts = allFlowPinCounts(feedbackStore.pins);
    const flowTotals = new Map();
    for (const [key, count] of allCounts) {
      const flowId = key.split('::')[0];
      flowTotals.set(flowId, (flowTotals.get(flowId) || 0) + count);
    }
    for (const node of $('#paths').querySelectorAll('.node[data-flow]')) {
      const badge = node.querySelector('[data-pin-badge]');
      if (!badge) continue;
      const nodeFlow = node.dataset.flow;
      const tracks = (node.dataset.tracks || '').split(/\s+/).filter(Boolean).map(id => {
        try {
          const decoded = decodeURIComponent(id);
          const prefix = nodeFlow + '::';
          return decoded.startsWith(prefix) ? decoded.slice(prefix.length) : decoded;
        } catch { return id; }
      });
      const list = tracks.length ? tracks : [node.dataset.track];
      const count = list.reduce((sum, trackId) => sum + (allCounts.get(`${nodeFlow}::${trackId}::${node.dataset.frame}`) || 0), 0);
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const label = `${count} open ${count === 1 ? 'pin' : 'pins'}`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
    for (const badge of $('#paths').querySelectorAll('[data-cluster-pin-badge]')) {
      const count = flowTotals.get(badge.dataset.clusterPinBadge) || 0;
      badge.hidden = !count;
      badge.textContent = count ? String(count) : '';
      const label = `${count} open ${count === 1 ? 'pin' : 'pins'}`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
    return;
  }
  if (!flow) return;
  const counts = pinCountMap(feedbackStore.pins, flow.id);
  for (const node of $('#paths').querySelectorAll('.node')) {
    const badge = node.querySelector('[data-pin-badge]');
    if (!badge) continue;
    const tracks = (node.dataset.tracks || '').split(/\s+/).filter(Boolean).map(id => {
      try { return decodeURIComponent(id); } catch { return id; }
    });
    const count = countNodeOpenPins(counts, tracks.length ? tracks : [node.dataset.track], node.dataset.frame);
    badge.hidden = !count;
    badge.textContent = count ? String(count) : '';
    const label = `${count} open ${count === 1 ? 'pin' : 'pins'}`;
    badge.setAttribute('aria-label', label);
    badge.title = label;
  }
}
function renderFeedbackDrawer() {
  const { flow, view } = selected();
  const btn = $('#feedback-btn');
  const drawer = $('#feedback-drawer');
  if (!flow) {
    if (btn) btn.disabled = true;
    return;
  }
  const isAtlas = view === 'atlas';
  const pins = isAtlas ? (feedbackStore.pins || []) : flowPins(flow.id);
  const openPins = pins.filter(p => p.status !== 'resolved');
  const resolvedPins = pins.filter(p => p.status === 'resolved');
  if (btn) {
    btn.disabled = false;
    btn.innerHTML = openPins.length ? `Feedback <span class="pin-count-pill">${openPins.length}</span>` : 'Feedback';
  }
  if (!drawer) return;
  $('#feedback-drawer-sub').textContent = `${isAtlas ? (status.project || 'All flows') : flow.title} · ${openPins.length} open`;
  $('#feedback-tab-open').textContent = `Open (${openPins.length})`;
  $('#feedback-tab-open').setAttribute('aria-pressed', String(feedbackFilter === 'open'));
  $('#feedback-tab-resolved').textContent = `Resolved (${resolvedPins.length})`;
  $('#feedback-tab-resolved').setAttribute('aria-pressed', String(feedbackFilter === 'resolved'));
  $('#feedback-copy-all').disabled = openPins.length === 0;
  $('#feedback-copy-all').textContent = openPins.length ? `Copy for Agent (${openPins.length})` : 'Copy for Agent';
  $('#feedback-download-json').disabled = pins.length === 0;
  const shown = feedbackFilter === 'resolved' ? resolvedPins : openPins;
  const list = $('#feedback-drawer-list');
  if (!shown.length) {
    list.innerHTML = feedbackFilter === 'resolved'
      ? '<p class="pin-empty">No resolved pins yet.</p>'
      : '<p class="pin-empty">No open pins on this flow. Expand any step screenshot (or double-click a card) to drop pins on specific elements.</p>';
    return;
  }
  list.innerHTML = shown.map((pin, idx) => {
    const brief = pin.element ? formatElementBrief(pin.element) : `(${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`;
    const isResolved = pin.status === 'resolved';
    const pathMeta = isAtlas && pin.flowTitle ? `${pin.flowTitle} · ${pin.pathTitle || pin.scenarioId}` : (pin.pathTitle || pin.scenarioId);
    return `<article class="drawer-pin-card${isResolved ? ' is-resolved' : ''}">
      <button type="button" class="drawer-pin-jump" data-drawer-jump="${escape(pin.id)}">
        <div class="drawer-pin-meta">
          <span class="pin-badge">${idx + 1}</span>
          <strong>${escape(pin.stepTitle || pin.stepId)}</strong>
          <span class="drawer-pin-path">${escape(pathMeta)}</span>
        </div>
        <p class="drawer-pin-note">${escape(pin.note)}</p>
        <span class="pin-el-pill">${escape(brief)}</span>
      </button>
      <div class="pin-card-actions">
        <button type="button" class="pin-mini-btn" data-drawer-toggle="${escape(pin.id)}">${isResolved ? 'Reopen' : 'Resolve'}</button>
        <button type="button" class="pin-mini-btn" data-drawer-copy="${escape(pin.id)}">Copy</button>
        <button type="button" class="pin-mini-btn is-danger" data-drawer-delete="${escape(pin.id)}">Delete</button>
      </div>
    </article>`;
  }).join('');
}
function syncFeedbackUI() {
  const { flow, scenario, frame, view } = selected();
  renderFeedbackDrawer();
  if (flow) {
    syncNodePinBadges(flow, view);
    const dockZoomBtn = $('#app').querySelector('[data-zoom]');
    if (dockZoomBtn && scenario && frame) {
      const count = countStepOpenPins(flow.id, scenario.id, frame.id);
      dockZoomBtn.classList.toggle('has-pins', count > 0);
      const span = dockZoomBtn.querySelector('span');
      if (span) span.textContent = count ? `Expand · ${count} ${count === 1 ? 'pin' : 'pins'}` : 'Expand';
    }
  }
  pinLightbox?.refresh();
}
function setFeedbackDrawer(open) {
  const drawer = $('#feedback-drawer');
  const btn = $('#feedback-btn');
  if (!drawer || !btn) return;
  drawer.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) renderFeedbackDrawer();
}

function atlasEvidenceView(rep) {
  const flows = rep?.flows || [];
  const scenarios = flows.flatMap(f => f.scenarios || []);
  const verified = scenarios.filter(s => s.status === 'verified').length;
  const mismatches = scenarios.filter(s => s.status === 'mismatch').length;
  const summary = `${flows.length} flows · ${verified} of ${scenarios.length} paths verified`;
  return `<section class="evidence atlas-dock" id="state-evidence" tabindex="-1" aria-label="Atlas overview">
    <div class="dock-row">
      <div class="dock-main">
        <div class="dock-title-group">
          <h2>${escape(status.project || 'Flow Atlas')}</h2>
          <span class="dock-dot" aria-hidden="true">·</span>
          <span class="dock-trigger">${escape(summary)}${mismatches ? ` · ${mismatches} need${mismatches === 1 ? 's' : ''} review` : ''}</span>
        </div>
      </div>
      <span class="atlas-dock-hint">Select any flow or screen</span>
    </div>
  </section>`;
}

function render() {
  const { flow, scenario, frame, view } = selected();
  if (!flow || !scenario || !frame) {
    updatePickerStatus(null, null);
    $('#map-panel').hidden = true;
    $('#review').classList.remove('view-map');
    $('#app').innerHTML = '<div class="notice"><h2>Waiting for the first capture</h2><p>Keep your app running. Its flow will appear here when capture finishes.</p></div>';
    return;
  }
  const isAtlas = view === 'atlas';
  document.title = (isAtlas ? (status.project || 'Flow Atlas') + ' · Atlas' : flow.title + ' · Flow Atlas');
  renderControls(flow, scenario, view);
  $('#flow-title').textContent = isAtlas ? (status.project || 'Flow Atlas') : flow.title;
  $('#share').disabled = isAtlas
    ? !(report?.flows?.some(f => f.scenarios?.some(s => s.frames?.length)))
    : !scenario.frames.length;
  const review = $('#review');
  const active = document.activeElement;
  const attr = review.contains(active) && active.getAttributeNames().find(name =>
    ['id', 'data-frame', 'data-case', 'data-atlas-flow', 'data-move', 'data-zoom', 'data-zoom-pin', 'data-map-zoom', 'data-map-density', 'data-map-branches'].includes(name));
  const focusTarget = attr && '[' + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]' + (active.dataset.track ? '[data-track="' + CSS.escape(active.dataset.track) + '"]' : '');
  $('#map-panel').hidden = false;
  review.classList.add('view-map');
  $('#main')?.classList.add('mode-map');

  if (isAtlas) {
    $('#app').innerHTML = atlasEvidenceView(report);
    if (mappedView !== 'atlas' || mappedFlow !== report || mapDensity !== mappedDensity) {
      graph?.dispose();
      $('#paths').innerHTML = atlasView(report, { flowId: flow.id, scenarioId: scenario.id, frameId: frame.id }, 'journey-map', {
        assetURL,
        density: mapDensity,
        allPinCounts: allFlowPinCounts(feedbackStore.pins)
      });
      graph = mountFlowMap($('#journey-map'));
      mappedView = 'atlas';
      mappedFlow = report;
      mappedPath = null;
      mappedDensity = mapDensity;
    } else {
      syncNodePinBadges(flow, 'atlas');
    }
    graph.reveal();
  } else {
    if (mappedView !== 'map' || flow !== mappedFlow) showAllBranches = null;
    const allBranches = effectiveAllBranches(flow);
    $('#app').innerHTML = evidenceView(scenario, frame);
    if (mappedView !== 'map' || flow !== mappedFlow || scenario !== mappedPath || mapDensity !== mappedDensity || allBranches !== mappedAllBranches) {
      graph?.dispose();
      $('#paths').innerHTML = mapView(flow, scenario, frame, 'journey-map', {
        assetURL,
        density: mapDensity,
        showAllBranches: allBranches,
        pinCounts: pinCountMap(feedbackStore.pins, flow.id)
      });
      graph = mountFlowMap($('#journey-map'));
      mappedView = 'map';
      mappedFlow = flow; mappedPath = scenario; mappedDensity = mapDensity; mappedAllBranches = allBranches;
    } else {
      for (const node of $('#paths').querySelectorAll('.node')) {
        node.setAttribute('aria-pressed', String(node.dataset.track === scenario.id && node.dataset.frame === frame.id));
      }
      syncNodePinBadges(flow, 'map');
    }
    $('#journey-map')?.classList.toggle('is-playing', playing);
    graph.reveal();
  }
  renderFeedbackDrawer();
  if (focusTarget) {
    const target = review.querySelector(focusTarget);
    (target && !target.disabled ? target : $('#state-evidence') || review).focus({ preventScroll: true });
  }
}

const pinLightbox = mountPinLightbox($('#lightbox'), {
  getPins(ctx) {
    return (feedbackStore.pins || []).filter(pin =>
      pin.flowId === ctx.flowId && pin.scenarioId === ctx.scenarioId && pin.stepId === ctx.stepId
    );
  },
  getFlowOpenCount(ctx) {
    return flowPins(ctx?.flowId).filter(p => p.status !== 'resolved').length;
  },
  onCreatePin: payload => createPin(payload),
  onUpdatePin: (id, patch) => patchPin(id, patch),
  onDeletePin: id => removePin(id),
  onCopyPin: pin => copyText(formatFeedbackMarkdown([pin], { includeResolved: true, ...flowMarkdownOptions() }), 'Pin copied for Agent.'),
  onCopyFlow: ctx => copyText(formatFeedbackMarkdown(flowPins(ctx.flowId), flowMarkdownOptions()), 'Open pins copied for Agent.'),
  onStepMove(delta, ctx) {
    const targetFlow = report?.flows.find(f => f.id === ctx.flowId);
    const targetScenario = targetFlow?.scenarios.find(s => s.id === ctx.scenarioId);
    if (!targetFlow || !targetScenario) return;
    const idx = targetScenario.frames.findIndex(f => f.id === ctx.stepId);
    const next = targetScenario.frames[idx + delta];
    if (!next?.image) return;
    if (selected().view === 'map') navigate(route(targetFlow.id, targetScenario.id, next.id, 'map'), true);
    zoom(next.image, next.title, { flow: targetFlow, scenario: targetScenario, frame: next, pinMode: true });
  }
});

function zoom(src, title, context = null) {
  if (!safeImage(src)) return;
  if (playing) { stopReplay(); render(); }
  const { flow, scenario, frame } = context?.flow ? context : selected();
  const targetFlow = context?.flow || flow;
  const targetScenario = context?.scenario || scenario;
  const targetFrame = context?.frame || frame;
  const pinnable = Boolean(targetFlow && targetScenario && targetFrame && context?.pinnable !== false);
  const useHitMap = context?.side !== 'before';
  const stepIndex = targetScenario && targetFrame ? targetScenario.frames.findIndex(f => f.id === targetFrame.id) : -1;
  pinLightbox.open({
    src: assetURL(src),
    title,
    pinnable,
    pinMode: context?.pinMode ?? true,
    focusPinId: context?.focusPinId || null,
    stepIndex: context?.side ? -1 : stepIndex,
    stepTotal: context?.side ? 0 : (targetScenario?.frames?.length || 0),
    flowId: targetFlow?.id || '',
    flowTitle: targetFlow?.title || '',
    scenarioId: targetScenario?.id || '',
    pathTitle: targetScenario?.title || '',
    stepId: targetFrame?.id || '',
    stepTitle: targetFrame?.title || title,
    pageUrl: targetFrame?.pageUrl || targetFlow?.path || '',
    viewport: targetFrame?.viewport || null,
    repro: buildReproSteps(targetScenario, targetFrame),
    elements: useHitMap && Array.isArray(targetFrame?.elements) ? targetFrame.elements : []
  });
}
function selectScenario(id) {
  const { flow, scenario } = selected();
  const next = flow.scenarios.find(item => item.id === id);
  if (!next) return;
  const step = (next === primaryPath(flow) && mainOrigin(next, scenario)?.id) || focusFrame(next)?.id;
  navigate(route(flow.id, id, step));
}
$('#walkthrough').addEventListener('change', event => navigate(event.target.value));
$('#replay').onclick = replay;
$('#feedback-btn')?.addEventListener('click', () => {
  setFeedbackDrawer($('#feedback-drawer')?.hidden);
});
$('#feedback-drawer-close')?.addEventListener('click', () => setFeedbackDrawer(false));
$('#feedback-drawer')?.addEventListener('click', async event => {
  const filterBtn = event.target.closest('[data-feedback-filter]');
  if (filterBtn) {
    feedbackFilter = filterBtn.dataset.feedbackFilter;
    renderFeedbackDrawer();
    return;
  }
  const jumpBtn = event.target.closest('[data-drawer-jump]');
  if (jumpBtn) {
    const pin = (feedbackStore.pins || []).find(p => p.id === jumpBtn.dataset.drawerJump);
    if (!pin || !report) return;
    const targetFlow = report.flows.find(f => f.id === pin.flowId) || selected().flow;
    const targetScenario = targetFlow?.scenarios.find(s => s.id === pin.scenarioId) || selected().scenario;
    const targetFrame = targetScenario?.frames.find(f => f.id === pin.stepId) || selected().frame;
    if (targetFlow && targetScenario && targetFrame) {
      setFeedbackDrawer(false);
      navigate(route(targetFlow.id, targetScenario.id, targetFrame.id, 'map'));
      if (targetFrame.image) {
        zoom(targetFrame.image, targetFrame.title, {
          flow: targetFlow, scenario: targetScenario, frame: targetFrame, focusPinId: pin.id, pinMode: true
        });
      }
    }
    return;
  }
  const toggleBtn = event.target.closest('[data-drawer-toggle]');
  if (toggleBtn) {
    const pin = (feedbackStore.pins || []).find(p => p.id === toggleBtn.dataset.drawerToggle);
    if (pin) await patchPin(pin.id, { status: pin.status === 'resolved' ? 'open' : 'resolved' });
    return;
  }
  const copyBtn = event.target.closest('[data-drawer-copy]');
  if (copyBtn) {
    const pin = (feedbackStore.pins || []).find(p => p.id === copyBtn.dataset.drawerCopy);
    if (pin) await copyText(formatFeedbackMarkdown([pin], { includeResolved: true, ...flowMarkdownOptions() }), 'Pin copied for Agent.');
    return;
  }
  const delBtn = event.target.closest('[data-drawer-delete]');
  if (delBtn) await removePin(delBtn.dataset.drawerDelete);
});
$('#feedback-copy-all')?.addEventListener('click', () => {
  const { flow, view } = selected();
  if (!flow) return;
  const pins = view === 'atlas' ? (feedbackStore.pins || []) : flowPins(flow.id);
  const md = formatFeedbackMarkdown(pins, flowMarkdownOptions());
  void copyText(md, 'Open pins copied for Agent.');
});
$('#feedback-download-json')?.addEventListener('click', () => {
  const { flow, view } = selected();
  downloadFeedbackFile(view === 'atlas' ? null : flow);
});
$('#view-switch')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-view]');
  if (!btn || !report) return;
  const { flow, scenario, frame, view } = selected();
  const targetView = btn.dataset.view;
  if (targetView === view) return;
  if (targetView === 'atlas') navigate(route(flow?.id, null, null, 'atlas'));
  else if (flow && scenario && frame) navigate(route(flow.id, scenario.id, frame.id));
});
function setImportBox(open) {
  const box = $('#feedback-import-box');
  const input = $('#feedback-import-input');
  if (!box) return;
  box.hidden = !open;
  if (open) {
    input?.focus();
    input?.select();
  } else if (input) {
    input.value = '';
  }
}
async function submitImportBox() {
  const input = $('#feedback-import-input');
  if (!input) return;
  if (await importFeedbackSource(input.value)) setImportBox(false);
}
$('#feedback-import-btn')?.addEventListener('click', () => {
  setImportBox($('#feedback-import-box')?.hidden);
});
$('#feedback-import-cancel')?.addEventListener('click', () => setImportBox(false));
$('#feedback-import-submit')?.addEventListener('click', () => { void submitImportBox(); });
$('#feedback-import-input')?.addEventListener('keydown', event => {
  if (event.key === 'Enter') {
    event.preventDefault();
    void submitImportBox();
  } else if (event.key === 'Escape') {
    event.stopPropagation();
    setImportBox(false);
  }
});
document.addEventListener('click', event => {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const inside = el => Boolean(el && (el.contains(event.target) || path.includes(el)));
  const menu = $('#tools');
  if (menu?.open && !inside(menu)) menu.open = false;
  const drawer = $('#feedback-drawer');
  if (drawer && !drawer.hidden && !inside(drawer) && !inside($('#feedback-btn')) && !inside($('#theme-toggle')) && !$('#lightbox')?.open) {
    setFeedbackDrawer(false);
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#tools')?.open) $('#tools').open = false;
  if (event.key === 'Escape' && $('#feedback-drawer') && !$('#feedback-drawer').hidden && !$('#lightbox')?.open) {
    setFeedbackDrawer(false);
    $('#feedback-btn')?.focus();
  }
  if (event.defaultPrevented || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  if (event.target.closest('input, textarea, select, [contenteditable], dialog[open], .node')) return;
  const { flow, scenario, frame, view } = selected();
  if (!flow || !scenario || !frame || view !== 'map') return;
  const delta = event.key === 'ArrowLeft' ? -1 : 1;
  const next = scenario.frames[scenario.frames.indexOf(frame) + delta];
  if (next) {
    event.preventDefault();
    navigate(route(flow.id, scenario.id, next.id));
  }
});
$('[data-record]').onclick = () => {
  const { flow } = selected();
  if ($('#tools')) $('#tools').open = false;
  if (playing) { stopReplay(); render(); }
  openRecorder(flow, $('#target-link').href, (id, step) => {
    navigate(route(flow.id, id, step));
    notify('Scenario saved. Verifying in a fresh browser.');
  });
};
$('#review').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !report) return;
  const { flow, scenario, frame } = selected();
  const data = button.dataset;
  if (data.mapDensity && data.mapDensity !== mapDensity) {
    mapDensity = data.mapDensity;
    render();
    return;
  }
  if (data.mapBranches === 'toggle') {
    showAllBranches = !effectiveAllBranches(flow);
    render();
    return;
  }
  if (data.atlasFlow) {
    const targetFlow = report.flows.find(f => f.id === data.atlasFlow);
    if (targetFlow) {
      const main = primaryPath(targetFlow);
      navigate(route(targetFlow.id, main.id, focusFrame(main)?.id));
    }
    return;
  }
  if (data.frame) {
    const clickedBadge = Boolean(event.target.closest('[data-pin-badge]'));
    const targetFlow = data.flow ? report.flows.find(f => f.id === data.flow) : flow;
    const trackId = data.track || (targetFlow ? primaryPath(targetFlow).id : scenario.id);
    if (targetFlow) {
      navigate(route(targetFlow.id, trackId, data.frame));
      if (clickedBadge) {
        const track = targetFlow.scenarios.find(p => p.id === trackId) || primaryPath(targetFlow);
        const target = track?.frames.find(f => f.id === data.frame);
        if (target?.image) zoom(target.image, target.title, { flow: targetFlow, scenario: track, frame: target, pinMode: true });
      }
    }
    return;
  }
  if (data.case) selectScenario(data.case);
  if (data.move) {
    const next = scenario.frames[scenario.frames.indexOf(frame) + Number(data.move)];
    if (next) navigate(route(flow.id, scenario.id, next.id));
  }
  if (button.hasAttribute('data-zoom') || button.hasAttribute('data-zoom-pin')) {
    zoom(frame.image, frame.title, { flow, scenario, frame, pinMode: true });
  }
});
window.addEventListener('popstate', () => { stopReplay(); render(); });
$('#paths').addEventListener('dblclick', event => {
  const node = event.target.closest('.node');
  if (!node || !report) return;
  const targetFlow = node.dataset.flow ? report.flows.find(f => f.id === node.dataset.flow) : selected().flow;
  const track = targetFlow?.scenarios.find(p => p.id === node.dataset.track);
  const target = track?.frames.find(f => f.id === node.dataset.frame);
  if (target?.image) zoom(target.image, target.title, { flow: targetFlow, scenario: track, frame: target, pinMode: true });
});
$('#paths').addEventListener('keydown', event => {
  const node = event.target.closest('.node');
  if (!node || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const targetFlow = node.dataset.flow ? report.flows.find(f => f.id === node.dataset.flow) : selected().flow;
  const track = targetFlow?.scenarios.find(p => p.id === node.dataset.track);
  if (!targetFlow || !track) return;
  const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const next = track.frames[track.frames.findIndex(f => f.id === node.dataset.frame) + delta];
  if (!next) return;
  navigate(route(targetFlow.id, track.id, next.id));
  $('#paths .node[aria-pressed=true]')?.focus({ preventScroll: true });
});
$('#share').onclick = () => {
  if (playing) { stopReplay(); render(); }
  const selection = selected();
  openShare({ ...selection, report, projectName: status.project, assetURL, feedback: feedbackStore,
    changes: (report.changes || []).filter(item => item.flow === selection.flow.id),
    previous: 'previous' in selection.flow ? selection.flow.previous : report.previous,
    href: selection.view === 'atlas'
      ? new URL(route(selection.flow?.id, null, null, 'atlas'), location.href).href
      : new URL(route(selection.flow.id, selection.scenario.id, selection.frame.id), location.href).href });
};
async function triggerRecheck() {
  if (startingCapture || status.running || !status.connected) return;
  if ($('#tools')) $('#tools').open = false;
  startingCapture = true;
  showStatus(status);
  try {
    const sel = selected();
    const id = sel.view === 'atlas' ? '' : sel.flow?.id;
    const res = await fetch('/api/capture' + (id ? '?flow=' + encodeURIComponent(id) : ''), { method: 'POST', headers: { 'x-flow-atlas': 'capture' } });
    const data = await res.json(); if (!res.ok) throw Error(data.error || 'Could not start capture.');
    status = data;
  } catch (e) { notify(e.message); }
  finally { startingCapture = false; showStatus(status); }
}
$('#capture').onclick = triggerRecheck;
function showStatus(data) {
  status = data;
  $('.workspace').textContent = data.project || 'Flows';
  $('#connection').textContent = data.watching ? 'Watching project files' : data.connected ? 'Project configured' : 'Saved captures';
  const captureDisabled = startingCapture || data.running || !data.connected;
  $('#capture').disabled = captureDisabled;
  $('#capture').textContent = data.running ? 'Rechecking…' : 'Recheck live app';
  const bar = $('#progress');
  bar.hidden = Boolean(saved) || !(data.running || data.error || !data.connected);
  const message = data.error || (data.running ? 'Capturing · ' + (data.progress || 'Opening browser') : !data.connected ? 'Viewing saved evidence. Connect a project to capture again.' : '');
  if (bar.textContent !== message) bar.textContent = message;
}
async function loadFeedbackOnly() {
  if (saved) return;
  try {
    const fb = await fetch('/api/feedback').then(r => r.json());
    if (fb && Array.isArray(fb.pins)) {
      feedbackStore = fb;
      feedbackRevision = fb.updated || '';
      syncFeedbackUI();
    }
  } catch {}
}
async function load() {
  const [data, current, fb] = saved
    ? [saved.report, saved.status, null]
    : await Promise.all([
        fetch('/api/report').then(r => r.json()),
        fetch('/api/status').then(r => r.json()),
        fetch('/api/feedback').then(r => r.ok ? r.json() : null).catch(() => null)
      ]);
  stopReplay();
  report = data;
  if (saved) {
    feedbackStore = loadSavedFeedback();
  } else if (fb && Array.isArray(fb.pins)) {
    feedbackStore = fb;
    feedbackRevision = fb.updated || '';
  }
  loaded = true;
  const groups = (report?.flows || []).map(flow => {
    const group = document.createElement('optgroup');
    group.label = saved && flow.product ? flow.product + ' · ' + flow.title : flow.title;
    for (const scenario of flow.scenarios) {
      group.append(new Option(scenarioPrefix(scenario.status) + scenario.title, route(flow.id, scenario.id, focusFrame(scenario)?.id)));
    }
    return group;
  });
  $('#walkthrough').replaceChildren(...groups);
  $('#walkthrough').disabled = !groups.length;
  showStatus(current);
  render();
}
async function poll() {
  try {
    const data = await fetch('/api/status').then(r => r.json());
    if (!loaded || (data.revision && data.revision !== report?.id)) await load();
    else {
      showStatus(data);
      if ((data.feedbackRevision || '') !== feedbackRevision) await loadFeedbackOnly();
    }
  } catch {
    $('#progress').hidden = false; $('#progress').textContent = 'Connection interrupted. Reconnecting to Flow Atlas…';
  } finally { setTimeout(poll, 1500); }
}
try {
  await load();
} catch { $('#app').innerHTML = '<p class="notice">Waiting for the local capture server…</p>'; }
if (!saved) poll();
