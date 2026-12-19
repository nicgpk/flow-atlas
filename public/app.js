import { openRecorder } from './recorder.js';
const $ = selector => document.querySelector(selector);
import { escape, safeImage, mapView, atlasView, focusFrame, primaryPath, mainOrigin, keyChange, changeStrip, checkLabel, checkContainsHint, normalizeText, summarizeValue, splitPathTitle } from './walkthrough.js';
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
let lastAgentSig = '';
let agentPopoverOpen = false;
let agentDraft = { preset: '', command: '', autoSend: false, editing: false };
let mappedFlow, mappedPath, mappedDensity, mappedAllBranches, mappedView, graph;
let mapDensity = 'screens';
let showAllBranches = null;
let viewEnterTimer = null;
const effectiveAllBranches = flow => showAllBranches !== null
  ? showAllBranches
  : ((flow?.scenarios?.length || 0) > 2 && (flow?.scenarios?.length || 0) <= 12);

function applyTheme(theme) {
  const dark = theme === 'dark';
  if (dark) document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = dark ? '#0c0c0d' : '#f6f6f5';
  const btn = $('#theme-toggle');
  if (btn) {
    btn.innerHTML = dark ? SUN_SVG : MOON_SVG;
    btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
    btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  }
}
function toggleThemeWithReveal(next, triggerEl) {
  const commit = () => {
    applyTheme(next);
    try { localStorage.setItem('flow-atlas-theme', next); } catch {}
  };
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  if (reduced || typeof document.startViewTransition !== 'function') {
    commit();
    return;
  }
  const toLight = next !== 'dark';
  const rect = triggerEl?.getBoundingClientRect?.();
  const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
  const y = rect ? rect.top + rect.height / 2 : 24;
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
}
try {
  applyTheme(localStorage.getItem('flow-atlas-theme') === 'dark' ? 'dark' : 'light');
} catch {
  applyTheme('light');
}
$('#theme-toggle')?.addEventListener('click', event => {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  toggleThemeWithReveal(next, event.currentTarget);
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
  let prevFrameId = '';
  function show() {
    const curFrame = frames[index];
    navigate(route(flow.id, scenario.id, curFrame.id), true);
    graph?.pulseStep?.(prevFrameId, curFrame.id, scenario.id);
    prevFrameId = curFrame.id;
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
  if (view === 'atlas') {
    badge.hidden = true;
    return;
  }
  if (!flow || !scenario) { badge.hidden = true; return; }
  const active = scenario.status === 'mismatch' ? 'mismatch' : scenario.status === 'unverified' ? 'unverified' : 'verified';
  const label = active === 'mismatch' ? 'Needs review' : active === 'unverified' ? 'Unverified' : 'Verified';
  const mismatches = flow.scenarios.filter(item => item.status === 'mismatch').length;
  if (active === 'verified' && mismatches === 0) {
    badge.hidden = true;
    return;
  }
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
  const isAtlas = view === 'atlas';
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
      atlasBtn.setAttribute('aria-pressed', String(isAtlas));
    }
    if (flowBtn) flowBtn.setAttribute('aria-pressed', String(!isAtlas));
  }
  $('#walkthrough').value = route(flow.id, scenario.id, focusFrame(scenario)?.id);
  const picker = $('#walkthrough')?.closest('.picker');
  if (picker) picker.hidden = true;
  updatePickerStatus(flow, scenario, view);
  $('#replay').hidden = isAtlas;
  $('#replay').disabled = isAtlas || !scenario.frames.some(item => safeImage(item.image));
  $('#replay').dataset.playing = String(playing);
  $('#play-icon').innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
  $('#play-label').textContent = playing ? 'Pause' : 'Play';
  $('#target-link').hidden = !status.connected;
  $('[data-record]').hidden = !status.recordable || !flow.surface;
  for (const btn of document.querySelectorAll('#tools [data-map-density]')) {
    btn.setAttribute('aria-pressed', String(btn.dataset.mapDensity === mapDensity));
  }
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

function outgoingBranchesFor(flow, scenario, frame) {
  if (!flow?.scenarios?.length || !frame) return [];
  const out = [];
  const seen = new Set();
  for (const alt of flow.scenarios) {
    if (alt === scenario) continue;
    const frames = alt.frames || [];
    const idx = frames.findIndex(f => f.id === frame.id);
    let nextFrame = idx >= 0 ? frames[idx + 1] : null;
    if (!nextFrame && alt.origin === frame.id && frames.length) nextFrame = frames[0];
    if (!nextFrame) continue;
    const key = `${nextFrame.id}::${normalizeText(nextFrame.trigger || nextFrame.title)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      scenarioId: alt.id,
      scenarioTitle: splitPathTitle(alt.title).primary,
      nextFrameId: nextFrame.id,
      label: normalizeText(nextFrame.trigger) || nextFrame.title
    });
  }
  return out;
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
    notify('Feedback saved locally.');
    return pin;
  }
  const res = await fetch('/api/feedback', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not save feedback.'); return null; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  if (data.agent) status = { ...status, agent: data.agent };
  syncFeedbackUI();
  notify(data.dispatched
    ? `Feedback saved and sent to ${data.agent?.label || 'agent'}.`
    : 'Feedback saved to .flow-atlas/feedback.json.');
  return data.pin;
}
async function saveAgentSettings(patch) {
  if (saved) return null;
  const res = await fetch('/api/agent/config', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify(patch)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not update agent connection.'); return null; }
  if (data.agent) {
    status = { ...status, agent: data.agent };
    lastAgentSig = JSON.stringify(data.agent);
  }
  agentDraft.editing = false;
  syncFeedbackUI();
  return data.agent;
}
async function dispatchPinsToAgent({ pinIds = null, flowId = '' } = {}) {
  if (saved) return false;
  const res = await fetch('/api/feedback/dispatch', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-flow-atlas': 'capture' },
    body: JSON.stringify({ ...(pinIds ? { pinIds } : {}), ...(flowId ? { flowId } : {}) })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not send feedback to agent.'); return false; }
  if (data.state) {
    status = { ...status, agent: data.state };
    lastAgentSig = JSON.stringify(data.state);
  }
  syncFeedbackUI();
  notify(data.accepted
    ? `Sent ${data.accepted} feedback ${data.accepted === 1 ? 'item' : 'items'} to ${status.agent?.label || 'agent'}.`
    : 'Selected feedback is already queued.');
  return true;
}
async function cancelAgentRun() {
  if (saved) return;
  const res = await fetch('/api/agent/cancel', { method: 'POST', headers: { 'x-flow-atlas': 'capture' } });
  const data = await res.json().catch(() => ({}));
  if (res.ok && data.agent) {
    status = { ...status, agent: data.agent };
    lastAgentSig = JSON.stringify(data.agent);
    syncFeedbackUI();
    notify('Agent run cancelled.');
  }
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
  if (!res.ok) { notify(data.error || 'Could not update feedback.'); return; }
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
    notify('Feedback deleted.');
    return;
  }
  const res = await fetch('/api/feedback/' + encodeURIComponent(id), {
    method: 'DELETE',
    headers: { 'x-flow-atlas': 'capture' }
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { notify(data.error || 'Could not delete feedback.'); return; }
  feedbackStore = data.feedback || feedbackStore;
  feedbackRevision = feedbackStore.updated || '';
  syncFeedbackUI();
  notify('Feedback deleted.');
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
    notify(`Imported ${added.length} feedback ${added.length === 1 ? 'item' : 'items'}.`);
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
    ? `Imported ${data.imported} feedback ${data.imported === 1 ? 'item' : 'items'}${data.skipped ? ` (${data.skipped} skipped)` : ''}.`
    : 'All feedback from link already exists.');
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
  const activePins = new Set(status.agent?.activePinIds || []);
  const activeStepKeys = new Set();
  const activeFlows = new Set();
  for (const pin of feedbackStore.pins || []) {
    if (activePins.has(pin.id)) {
      activeStepKeys.add(`${pin.flowId}::${pin.scenarioId}::${pin.stepId}`);
      activeFlows.add(pin.flowId);
    }
  }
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
      const fixing = list.some(trackId => activeStepKeys.has(`${nodeFlow}::${trackId}::${node.dataset.frame}`));
      badge.hidden = !count;
      badge.classList.toggle('is-fixing', fixing);
      badge.textContent = count ? String(count) : '';
      const label = fixing ? `Fixing ${count} feedback…` : `${count} open feedback`;
      badge.setAttribute('aria-label', label);
      badge.title = label;
    }
    for (const badge of $('#paths').querySelectorAll('[data-cluster-pin-badge]')) {
      const clusterId = badge.dataset.clusterPinBadge;
      const count = flowTotals.get(clusterId) || 0;
      const fixing = activeFlows.has(clusterId);
      badge.hidden = !count;
      badge.classList.toggle('is-fixing', fixing);
      badge.textContent = count ? String(count) : '';
      const label = fixing ? `Fixing ${count} feedback…` : `${count} open feedback`;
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
    const list = tracks.length ? tracks : [node.dataset.track];
    const count = countNodeOpenPins(counts, list, node.dataset.frame);
    const fixing = list.some(trackId => activeStepKeys.has(`${flow.id}::${trackId}::${node.dataset.frame}`));
    badge.hidden = !count;
    badge.classList.toggle('is-fixing', fixing);
    badge.textContent = count ? String(count) : '';
    const label = fixing ? `Fixing ${count} feedback…` : `${count} open feedback`;
    badge.setAttribute('aria-label', label);
    badge.title = label;
  }
}
function seedAgentDraft(agent) {
  const presets = agent?.available || [];
  if (agent?.command) {
    agentDraft.preset = agent.preset || 'custom';
    agentDraft.command = agent.command;
    agentDraft.autoSend = Boolean(agent.autoSend);
    return;
  }
  const preferred = presets.find(p => p.installed) || presets[0];
  if (preferred) {
    agentDraft.preset = preferred.id;
    agentDraft.command = preferred.defaultCommand;
  } else {
    agentDraft.preset = 'custom';
    agentDraft.command = '';
  }
  agentDraft.autoSend = false;
}
function setAgentPopover(open) {
  const pop = $('#agent-popover');
  const btn = $('#agent-btn');
  if (!pop || !btn) return;
  agentPopoverOpen = Boolean(open);
  pop.hidden = !agentPopoverOpen;
  btn.setAttribute('aria-expanded', String(agentPopoverOpen));
  if (agentPopoverOpen) {
    if ($('#tools')) $('#tools').open = false;
    setFeedbackDrawer(false);
    if (status.agent?.mode !== 'connected') {
      seedAgentDraft(status.agent);
      agentDraft.editing = false;
    }
    renderAgentUI();
    pop.querySelector('[data-agent-command]')?.focus();
  } else {
    agentDraft.editing = false;
  }
}
function renderAgentUI() {
  const menu = $('#agent-menu');
  const btn = $('#agent-btn');
  const pop = $('#agent-popover');
  const reconnectBtn = $('#feedback-agent-reconnect');
  const pinSaveBtn = $('#pin-save-btn');
  const agent = !saved ? status.agent : null;
  if (!agent) {
    if (menu) menu.hidden = true;
    if (reconnectBtn) reconnectBtn.hidden = true;
    if (pinSaveBtn) pinSaveBtn.textContent = 'Save';
    return;
  }
  if (menu) menu.hidden = false;
  const connected = agent.mode === 'connected';
  if (reconnectBtn) reconnectBtn.hidden = connected;
  if (pinSaveBtn) pinSaveBtn.textContent = connected && agent.autoSend ? 'Save & Send' : 'Save';

  if (btn) {
    btn.classList.toggle('is-connected', connected);
    btn.classList.toggle('is-running', Boolean(agent.running));
    if (connected) {
      const dotClass = agent.running ? 'is-running' : agent.lastError ? 'is-error' : 'is-ready';
      const label = agent.running ? 'Fixing…' : escape(agent.label || 'Agent');
      btn.innerHTML = `<span class="agent-dot ${dotClass}" aria-hidden="true"></span><span>${label}</span>`;
      btn.title = agent.running
        ? `Fixing ${agent.activePinIds.length || 1} feedback ${agent.activePinIds.length === 1 ? 'item' : 'items'} with ${agent.label || 'agent'}`
        : `${agent.label || 'Local agent'} connected`;
    } else {
      btn.textContent = 'Agent';
      btn.title = 'Connect a local coding agent (Codex, Herdr, Claude)';
    }
  }

  if (!pop || !agentPopoverOpen) return;
  const showSetup = !connected || agentDraft.editing;
  if (showSetup) {
    if (!agentDraft.preset && !agentDraft.command) seedAgentDraft(agent);
    const presets = agent.available || [];
    const presetButtons = [
      ...presets.map(p => `<button type="button" class="agent-preset-btn" data-agent-preset="${escape(p.id)}" aria-pressed="${agentDraft.preset === p.id}" title="${p.installed ? `${escape(p.label)} detected on PATH` : `${escape(p.label)} preset`}"><span class="agent-dot${p.installed ? ' is-ready' : ''}" aria-hidden="true"></span>${escape(p.label)}</button>`),
      `<button type="button" class="agent-preset-btn" data-agent-preset="custom" aria-pressed="${agentDraft.preset === 'custom'}">Custom</button>`
    ].join('');
    const dismissBtn = connected
      ? '<button type="button" class="text-button" data-agent-edit-cancel>Cancel</button>'
      : '<button type="button" class="text-button" data-agent-skip>Skip</button>';
    pop.innerHTML = `<div class="agent-setup-head">
        <span class="agent-setup-title">Connect a local agent</span>
        ${dismissBtn}
      </div>
      <p class="agent-setup-sub">Send feedback directly to Codex, Herdr, Claude, or any local CLI.</p>
      <div class="agent-presets" role="group" aria-label="Agent presets">${presetButtons}</div>
      <input type="text" class="agent-cmd-input" data-agent-command value="${escape(agentDraft.command)}" placeholder="e.g. codex exec -s workspace-write -i {image} -- -" aria-label="Local agent command">
      <div class="agent-setup-foot">
        <label class="agent-auto-check"><input type="checkbox" data-agent-draft-auto${agentDraft.autoSend ? ' checked' : ''}> Auto-send new feedback</label>
        <button type="button" class="primary-action" data-agent-connect>Connect</button>
      </div>`;
    return;
  }

  const openPins = (feedbackStore.pins || []).filter(p => p.status !== 'resolved');
  const dotClass = agent.running ? 'is-running' : agent.lastError ? 'is-error' : 'is-ready';
  const statusText = agent.running
    ? `Fixing ${agent.activePinIds.length || 1} open${agent.queuedCount ? ` (+${agent.queuedCount} queued)` : ''}…`
    : escape(agent.label || 'Local agent');
  const rightAction = agent.running
    ? '<button type="button" class="agent-pill-btn" data-agent-cancel>Cancel</button>'
    : `<button type="button" class="agent-pill-btn" data-agent-autosend aria-pressed="${agent.autoSend}" title="Automatically send new feedback to ${escape(agent.label || 'agent')}">Auto</button>`;
  const detailLine = agent.running && agent.lastLine
    ? `<div class="agent-live-line" title="${escape(agent.lastLine)}">${escape(agent.lastLine)}</div>`
    : agent.lastError
      ? `<div class="agent-live-line is-error" title="${escape(agent.lastError)}">${escape(agent.lastError)}</div>`
      : '';
  const sendAction = !agent.running && openPins.length
    ? `<button type="button" class="primary-action agent-send-btn" data-agent-send-open>${agent.lastError ? `Retry open feedback (${openPins.length})` : `Send open feedback (${openPins.length})`}</button>`
    : '';
  pop.innerHTML = `<div class="agent-conn-row">
      <span class="agent-conn-left"><span class="agent-dot ${dotClass}" aria-hidden="true"></span><span>${statusText}</span></span>
      <span class="agent-conn-actions">${rightAction}</span>
    </div>
    ${detailLine}
    ${sendAction}
    <div class="agent-popover-foot">
      <span class="agent-setup-sub">${openPins.length ? `${openPins.length} open` : 'Ready for feedback'}</span>
      <span class="agent-popover-links">
        <button type="button" class="text-button" data-agent-edit>Change</button>
        <button type="button" class="text-button" data-agent-disconnect>Disconnect</button>
      </span>
    </div>`;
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
  renderAgentUI();
  const agent = !saved ? status.agent : null;
  const agentConnected = agent?.mode === 'connected';
  const activePinSet = new Set(agent?.activePinIds || []);
  $('#feedback-drawer-sub').textContent = `${isAtlas ? (status.project || 'All flows') : flow.title} · ${openPins.length} open`;
  $('#feedback-tab-open').textContent = `Open (${openPins.length})`;
  $('#feedback-tab-open').setAttribute('aria-pressed', String(feedbackFilter === 'open'));
  $('#feedback-tab-resolved').textContent = `Resolved (${resolvedPins.length})`;
  $('#feedback-tab-resolved').setAttribute('aria-pressed', String(feedbackFilter === 'resolved'));
  const sendAllBtn = $('#feedback-send-all');
  const copyAllBtn = $('#feedback-copy-all');
  if (sendAllBtn) {
    sendAllBtn.hidden = !agentConnected;
    sendAllBtn.disabled = openPins.length === 0 || Boolean(agent?.running);
    sendAllBtn.textContent = agent?.running
      ? 'Fixing…'
      : openPins.length
        ? `Send to ${agent?.label || 'Agent'} (${openPins.length})`
        : `Send to ${agent?.label || 'Agent'}`;
  }
  if (copyAllBtn) {
    copyAllBtn.className = agentConnected ? 'text-button' : 'primary-action';
    copyAllBtn.disabled = openPins.length === 0;
    copyAllBtn.textContent = agentConnected
      ? 'Copy'
      : openPins.length ? `Copy for Agent (${openPins.length})` : 'Copy for Agent';
  }
  $('#feedback-download-json').disabled = pins.length === 0;
  const shown = feedbackFilter === 'resolved' ? resolvedPins : openPins;
  const list = $('#feedback-drawer-list');
  if (!shown.length) {
    list.innerHTML = feedbackFilter === 'resolved'
      ? '<p class="pin-empty">No resolved feedback yet.</p>'
      : '<p class="pin-empty">No open feedback on this flow. Open any step screenshot to click an element and leave feedback.</p>';
    return;
  }
  list.innerHTML = shown.map((pin, idx) => {
    const brief = pin.element ? formatElementBrief(pin.element) : `(${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`;
    const isResolved = pin.status === 'resolved';
    const isFixing = activePinSet.has(pin.id);
    const pathMeta = isAtlas && pin.flowTitle ? `${pin.flowTitle} · ${pin.pathTitle || pin.scenarioId}` : (pin.pathTitle || pin.scenarioId);
    const sendBtn = agentConnected && !isResolved
      ? `<button type="button" class="pin-mini-btn" data-drawer-send="${escape(pin.id)}"${isFixing ? ' disabled' : ''}>${isFixing ? 'Fixing…' : 'Send'}</button>`
      : '';
    const resolutionHtml = isResolved && pin.resolution
      ? `<p class="drawer-pin-resolution">${escape(pin.resolution)}</p>`
      : '';
    return `<article class="drawer-pin-card${isResolved ? ' is-resolved' : ''}">
      <button type="button" class="drawer-pin-jump" data-drawer-jump="${escape(pin.id)}">
        <div class="drawer-pin-meta">
          <span class="pin-badge">${idx + 1}</span>
          <strong>${escape(pin.stepTitle || pin.stepId)}</strong>
          <span class="drawer-pin-path">${escape(pathMeta)}</span>
        </div>
        <p class="drawer-pin-note">${escape(pin.note)}</p>
        ${resolutionHtml}
        <span class="pin-el-pill">${escape(brief)}</span>
      </button>
      <div class="pin-card-actions">
        ${sendBtn}
        <button type="button" class="pin-mini-btn" data-drawer-toggle="${escape(pin.id)}">${isResolved ? 'Reopen' : 'Resolve'}</button>
        <button type="button" class="pin-mini-btn" data-drawer-copy="${escape(pin.id)}">Copy</button>
        <button type="button" class="pin-mini-btn is-danger" data-drawer-delete="${escape(pin.id)}">Delete</button>
      </div>
    </article>`;
  }).join('');
}
function syncFeedbackUI() {
  const { flow, view } = selected();
  renderFeedbackDrawer();
  if (flow) syncNodePinBadges(flow, view);
  pinLightbox?.refresh();
}
function setFeedbackDrawer(open) {
  const drawer = $('#feedback-drawer');
  const btn = $('#feedback-btn');
  if (!drawer || !btn) return;
  drawer.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) {
    if (agentPopoverOpen) setAgentPopover(false);
    renderFeedbackDrawer();
  }
}

function syncActiveScenarioInMap(flow, scenario, frame) {
  const pathsEl = $('#paths');
  if (!pathsEl) return;
  const enc = encodeURIComponent(scenario.id);
  const hasTrack = el => {
    const list = (el.dataset.tracks || '').split(/\s+/).filter(Boolean);
    return list.includes(enc) || list.includes(scenario.id);
  };
  const firstTrack = el => {
    const first = (el.dataset.tracks || '').split(/\s+/).find(Boolean);
    if (!first) return '';
    try { return decodeURIComponent(first); } catch { return first; }
  };
  for (const v of pathsEl.querySelectorAll('.vertex[data-node-idx]')) {
    const onActive = hasTrack(v);
    v.classList.toggle('is-dim', !onActive);
    const btn = v.querySelector('.node');
    if (btn) {
      btn.dataset.track = onActive ? scenario.id : (firstTrack(btn) || btn.dataset.track);
      btn.setAttribute('aria-pressed', String(onActive && btn.dataset.frame === frame.id));
    }
    const qz = v.querySelector('.node-quick-zoom');
    if (qz) qz.dataset.quickTrack = onActive ? scenario.id : (firstTrack(v) || qz.dataset.quickTrack);
  }
  for (const edge of pathsEl.querySelectorAll('.route-edge')) {
    const onActive = hasTrack(edge);
    edge.classList.toggle('edge-active', onActive);
    edge.classList.toggle('edge-other', !onActive);
    const marker = edge.getAttribute('marker-end');
    if (marker) edge.setAttribute('marker-end', marker.replace(/-(active|other)\)$/, `-${onActive ? 'active' : 'other'})`));
  }
  for (const port of pathsEl.querySelectorAll('.port')) {
    const onActive = hasTrack(port);
    port.classList.toggle('port-active', onActive);
    port.classList.toggle('port-other', !onActive);
  }
  for (const pill of pathsEl.querySelectorAll('.edge-pill')) {
    const onActive = hasTrack(pill);
    pill.classList.toggle('edge-pill-active', onActive);
    pill.classList.toggle('edge-pill-other', !onActive);
    pill.dataset.track = onActive ? scenario.id : (firstTrack(pill) || pill.dataset.track);
  }
  const main = primaryPath(flow);
  const forkBar = pathsEl.querySelector('.fork-options');
  if (forkBar) {
    for (const btn of forkBar.querySelectorAll('.fork-choice[data-case]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset.case === scenario.id));
    }
    const mainBtn = forkBar.querySelector(`.text-button[data-case="${CSS.escape(main.id)}"]`);
    if (mainBtn) mainBtn.hidden = scenario === main;
    const trigger = forkBar.querySelector('.path-menu-trigger');
    if (trigger) {
      const scenarios = flow.scenarios || [];
      const activeIdx = Math.max(0, scenarios.indexOf(scenario));
      const prevScenario = scenarios[(activeIdx - 1 + scenarios.length) % scenarios.length];
      const nextScenario = scenarios[(activeIdx + 1) % scenarios.length];
      const dot = trigger.querySelector('.path-status-dot');
      if (dot) dot.dataset.status = scenario.status === 'mismatch' ? 'mismatch' : scenario.status === 'unverified' ? 'unverified' : 'verified';
      const lbl = trigger.querySelector('.path-trigger-label');
      if (lbl) lbl.textContent = splitPathTitle(scenario.title).primary;
      const cnt = trigger.querySelector('.path-count');
      if (cnt) cnt.textContent = `${activeIdx + 1}/${scenarios.length}`;
      trigger.title = scenario.title;
      const navBtns = forkBar.querySelectorAll('.path-nav-btn[data-case]');
      if (navBtns[0] && prevScenario) {
        navBtns[0].dataset.case = prevScenario.id;
        navBtns[0].title = 'Previous path: ' + prevScenario.title;
        navBtns[0].setAttribute('aria-label', 'Previous path: ' + prevScenario.title);
      }
      if (navBtns[1] && nextScenario) {
        navBtns[1].dataset.case = nextScenario.id;
        navBtns[1].title = 'Next path: ' + nextScenario.title;
        navBtns[1].setAttribute('aria-label', 'Next path: ' + nextScenario.title);
      }
    }
  }
  mappedPath = scenario;
  syncNodePinBadges(flow, 'map');
}

function triggerViewEnter() {
  const mapEl = $('#journey-map');
  if (!mapEl) return;
  clearTimeout(viewEnterTimer);
  mapEl.classList.remove('is-view-entering');
  void mapEl.offsetWidth;
  mapEl.classList.add('is-view-entering');
  viewEnterTimer = setTimeout(() => mapEl.classList.remove('is-view-entering'), 240);
}

function render() {
  const { flow, scenario, frame, view } = selected();
  if (!flow || !scenario || !frame) {
    updatePickerStatus(null, null);
    $('#map-panel').hidden = true;
    $('#review').classList.remove('view-map');
    $('#app').hidden = false;
    $('#app').innerHTML = '<div class="notice"><h2>Waiting for the first capture</h2><p>Keep your app running. Its flow will appear here when capture finishes.</p></div>';
    return;
  }
  const isAtlas = view === 'atlas';
  const prevMappedView = mappedView;
  document.title = (isAtlas ? (status.project || 'Flow Atlas') + ' · Atlas' : flow.title + ' · Flow Atlas');
  renderControls(flow, scenario, view);
  $('#flow-title').textContent = isAtlas ? (status.project || 'Flow Atlas') : flow.title;
  $('#share').disabled = isAtlas
    ? !(report?.flows?.some(f => f.scenarios?.some(s => s.frames?.length)))
    : !scenario.frames.length;
  const review = $('#review');
  const active = document.activeElement;
  const attr = review.contains(active) && active.getAttributeNames().find(name =>
    ['id', 'data-frame', 'data-case', 'data-atlas-flow', 'data-move', 'data-map-zoom', 'data-map-density', 'data-map-branches'].includes(name));
  const focusTarget = attr && '[' + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]' + (active.dataset.track ? '[data-track="' + CSS.escape(active.dataset.track) + '"]' : '');
  $('#map-panel').hidden = false;
  review.classList.add('view-map');
  $('#main')?.classList.add('mode-map');
  $('#app').innerHTML = '';
  $('#app').hidden = true;

  if (isAtlas) {
    if (mappedView !== 'atlas' || mappedFlow !== report || mapDensity !== mappedDensity) {
      graph?.dispose();
      $('#paths').innerHTML = atlasView(report, { flowId: flow.id, scenarioId: scenario.id, frameId: frame.id }, 'journey-map', {
        assetURL,
        density: mapDensity,
        showDensityToggle: false,
        allPinCounts: allFlowPinCounts(feedbackStore.pins)
      });
      graph = mountFlowMap($('#journey-map'));
      mappedView = 'atlas';
      mappedFlow = report;
      mappedPath = null;
      mappedDensity = mapDensity;
      if (prevMappedView && prevMappedView !== 'atlas') triggerViewEnter();
    } else {
      syncNodePinBadges(flow, 'atlas');
    }
    graph.reveal();
  } else {
    if (mappedView !== 'map' || flow !== mappedFlow) showAllBranches = null;
    const allBranches = effectiveAllBranches(flow);
    const canUpdateInPlace = mappedView === 'map' && flow === mappedFlow && mapDensity === mappedDensity &&
      allBranches === mappedAllBranches && (scenario === mappedPath || allBranches);
    if (!canUpdateInPlace) {
      graph?.dispose();
      $('#paths').innerHTML = mapView(flow, scenario, frame, 'journey-map', {
        assetURL,
        density: mapDensity,
        showDensityToggle: false,
        showAllBranches: allBranches,
        pinCounts: pinCountMap(feedbackStore.pins, flow.id)
      });
      graph = mountFlowMap($('#journey-map'));
      mappedView = 'map';
      mappedFlow = flow; mappedPath = scenario; mappedDensity = mapDensity; mappedAllBranches = allBranches;
      if (prevMappedView && prevMappedView !== 'map') triggerViewEnter();
    } else if (scenario !== mappedPath) {
      syncActiveScenarioInMap(flow, scenario, frame);
    } else {
      for (const node of $('#paths').querySelectorAll('.node')) {
        node.setAttribute('aria-pressed', String(node.dataset.track === scenario.id && node.dataset.frame === frame.id));
      }
      syncNodePinBadges(flow, 'map');
    }
    $('#journey-map')?.classList.toggle('is-playing', playing);
    graph.syncSelected?.();
    graph.reveal({ smooth: mappedView === 'map' && prevMappedView === 'map' });
  }
  renderFeedbackDrawer();
  if (focusTarget) {
    const target = review.querySelector(focusTarget);
    (target && !target.disabled ? target : review).focus({ preventScroll: true });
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
  getAgentState() {
    return !saved ? status.agent : null;
  },
  onCreatePin: payload => createPin(payload),
  onUpdatePin: (id, patch) => patchPin(id, patch),
  onDeletePin: id => removePin(id),
  onSendPin: pin => dispatchPinsToAgent({ pinIds: [pin.id] }),
  onSendFlow: ctx => dispatchPinsToAgent({ flowId: ctx?.flowId || '' }),
  onCopyPin: pin => copyText(formatFeedbackMarkdown([pin], { includeResolved: true, ...flowMarkdownOptions() }), 'Feedback copied for Agent.'),
  onCopyFlow: ctx => copyText(formatFeedbackMarkdown(flowPins(ctx.flowId), flowMarkdownOptions()), 'Open feedback copied for Agent.'),
  onBranchJump(branch, ctx) {
    const targetFlow = report?.flows.find(f => f.id === ctx.flowId);
    const targetScenario = targetFlow?.scenarios.find(s => s.id === branch.scenarioId);
    const targetFrame = targetScenario?.frames.find(f => f.id === branch.nextFrameId);
    if (!targetFlow || !targetScenario || !targetFrame) return;
    navigate(route(targetFlow.id, targetScenario.id, targetFrame.id, 'map'), true);
    zoom(targetFrame.image, targetFrame.title, { flow: targetFlow, scenario: targetScenario, frame: targetFrame, pinMode: true });
  },
  onStepMove(delta, ctx) {
    const targetFlow = report?.flows.find(f => f.id === ctx.flowId);
    const targetScenario = targetFlow?.scenarios.find(s => s.id === ctx.scenarioId);
    if (!targetFlow || !targetScenario) return;
    const idx = targetScenario.frames.findIndex(f => f.id === ctx.stepId);
    const next = targetScenario.frames[idx + delta];
    if (!next) return;
    if (selected().view === 'map') navigate(route(targetFlow.id, targetScenario.id, next.id, 'map'), true);
    zoom(next.image, next.title, { flow: targetFlow, scenario: targetScenario, frame: next, pinMode: true });
  }
});

function zoom(src, title, context = null) {
  const imgSrc = safeImage(src) ? assetURL(src) : '';
  if (!imgSrc && context?.pinnable === false) return;
  if (playing) { stopReplay(); render(); }
  const { flow, scenario, frame } = context?.flow ? context : selected();
  const targetFlow = context?.flow || flow;
  const targetScenario = context?.scenario || scenario;
  const targetFrame = context?.frame || frame;
  const pinnable = Boolean(targetFlow && targetScenario && targetFrame && context?.pinnable !== false);
  const useHitMap = context?.side !== 'before';
  const stepIndex = targetScenario && targetFrame ? targetScenario.frames.findIndex(f => f.id === targetFrame.id) : -1;
  const prevFrame = stepIndex > 0 ? targetScenario.frames[stepIndex - 1] : null;
  const rawChanges = !context?.side ? changedFacts(prevFrame, targetFrame).slice(0, 2) : [];
  const changes = rawChanges.map(d => ({
    name: d.name,
    from: summarizeValue(d.from, { maxLen: 48 }).text,
    to: summarizeValue(d.to, { maxLen: 48, matchHint: d.hint || '' }).text
  }));
  const rawTrigger = normalizeText(targetFrame?.trigger);
  const distinctTrigger = !context?.side && rawTrigger && rawTrigger !== normalizeText(targetFrame?.title) && rawTrigger !== normalizeText(targetScenario?.title) ? rawTrigger : '';
  const branches = !context?.side && targetFlow && targetScenario && targetFrame
    ? outgoingBranchesFor(targetFlow, targetScenario, targetFrame)
    : [];
  const facts = !context?.side
    ? Object.entries(targetFrame?.facts || {}).filter(([, value]) => normalizeText(value) !== '')
        .map(([k, v]) => [k, summarizeValue(v, { maxLen: 120 }).text])
    : [];
  pinLightbox.open({
    src: imgSrc,
    title: title || targetFrame?.title || 'State capture',
    pinnable,
    pinMode: Boolean(imgSrc) && (context?.pinMode ?? true),
    focusPinId: context?.focusPinId || null,
    stepIndex: context?.side ? -1 : stepIndex,
    stepTotal: context?.side ? 0 : (targetScenario?.frames?.length || 0),
    flowId: targetFlow?.id || '',
    flowTitle: targetFlow?.title || '',
    scenarioId: targetScenario?.id || '',
    pathTitle: targetScenario?.title || '',
    stepId: targetFrame?.id || '',
    stepTitle: targetFrame?.title || title,
    status: context?.side ? '' : (targetFrame?.status || 'verified'),
    trigger: distinctTrigger,
    changes,
    branches,
    facts,
    pageUrl: targetFrame?.pageUrl || targetFlow?.path || '',
    viewport: targetFrame?.viewport || null,
    repro: buildReproSteps(targetScenario, targetFrame),
    checks: Array.isArray(targetFrame?.checks) ? targetFrame.checks : [],
    reason: targetFrame?.reason || '',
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
$('#agent-btn')?.addEventListener('click', event => {
  event.stopPropagation();
  setAgentPopover(!agentPopoverOpen);
});
$('#agent-popover')?.addEventListener('click', async event => {
  event.stopPropagation();
  const presetBtn = event.target.closest('[data-agent-preset]');
  if (presetBtn) {
    const id = presetBtn.dataset.agentPreset;
    const match = (status.agent?.available || []).find(p => p.id === id);
    agentDraft.preset = id;
    if (match) agentDraft.command = match.defaultCommand;
    renderAgentUI();
    $('#agent-popover [data-agent-command]')?.focus();
    return;
  }
  if (event.target.closest('[data-agent-connect]')) {
    const cmdInput = $('#agent-popover [data-agent-command]');
    const autoInput = $('#agent-popover [data-agent-draft-auto]');
    const command = cmdInput ? cmdInput.value.trim() : agentDraft.command;
    const autoSend = autoInput ? autoInput.checked : agentDraft.autoSend;
    const savedAgent = await saveAgentSettings({ mode: 'connected', preset: agentDraft.preset || 'custom', command, autoSend });
    if (savedAgent) notify(`Connected ${savedAgent.label || 'local agent'}.`);
    return;
  }
  if (event.target.closest('[data-agent-skip]')) {
    await saveAgentSettings({ mode: 'skipped' });
    setAgentPopover(false);
    return;
  }
  if (event.target.closest('[data-agent-edit]')) {
    seedAgentDraft(status.agent);
    agentDraft.editing = true;
    renderAgentUI();
    $('#agent-popover [data-agent-command]')?.focus();
    return;
  }
  if (event.target.closest('[data-agent-edit-cancel]')) {
    agentDraft.editing = false;
    renderAgentUI();
    return;
  }
  if (event.target.closest('[data-agent-disconnect]')) {
    await saveAgentSettings({ mode: 'skipped' });
    setAgentPopover(false);
    notify('Agent disconnected. You can reconnect anytime.');
    return;
  }
  if (event.target.closest('[data-agent-autosend]')) {
    const nextAuto = !status.agent?.autoSend;
    await saveAgentSettings({ mode: 'connected', autoSend: nextAuto });
    notify(nextAuto ? 'Auto-send enabled for new pins.' : 'Auto-send turned off.');
    return;
  }
  if (event.target.closest('[data-agent-cancel]')) {
    await cancelAgentRun();
    return;
  }
  if (event.target.closest('[data-agent-send-open]')) {
    await dispatchPinsToAgent({});
  }
});
$('#agent-popover')?.addEventListener('input', event => {
  if (event.target.matches('[data-agent-command]')) agentDraft.command = event.target.value;
});
$('#agent-popover')?.addEventListener('change', event => {
  if (event.target.matches('[data-agent-draft-auto]')) agentDraft.autoSend = event.target.checked;
});
document.addEventListener('click', event => {
  const path = event.composedPath?.() || [];
  const insideMenu = path.includes($('#agent-menu')) || Boolean(event.target.closest?.('#agent-menu'));
  const onReconnect = path.includes($('#feedback-agent-reconnect')) || Boolean(event.target.closest?.('#feedback-agent-reconnect'));
  if (agentPopoverOpen && !insideMenu && !onReconnect) {
    setAgentPopover(false);
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && agentPopoverOpen) {
    setAgentPopover(false);
    $('#agent-btn')?.focus();
  }
});
$('#tools')?.addEventListener('toggle', () => {
  if ($('#tools')?.open && agentPopoverOpen) setAgentPopover(false);
});
$('#feedback-btn')?.addEventListener('click', () => {
  setFeedbackDrawer($('#feedback-drawer')?.hidden);
});
$('#feedback-drawer-close')?.addEventListener('click', () => setFeedbackDrawer(false));
$('#feedback-drawer')?.addEventListener('click', async event => {
  const sendBtn = event.target.closest('[data-drawer-send]');
  if (sendBtn) {
    await dispatchPinsToAgent({ pinIds: [sendBtn.dataset.drawerSend] });
    return;
  }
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
    if (pin) await copyText(formatFeedbackMarkdown([pin], { includeResolved: true, ...flowMarkdownOptions() }), 'Feedback copied for Agent.');
    return;
  }
  const delBtn = event.target.closest('[data-drawer-delete]');
  if (delBtn) await removePin(delBtn.dataset.drawerDelete);
});
$('#feedback-send-all')?.addEventListener('click', () => {
  const { flow, view } = selected();
  if (!flow) return;
  void dispatchPinsToAgent({ flowId: view === 'atlas' ? '' : flow.id });
});
$('#feedback-agent-reconnect')?.addEventListener('click', () => {
  setAgentPopover(true);
});
$('#feedback-copy-all')?.addEventListener('click', () => {
  const { flow, view } = selected();
  if (!flow) return;
  const pins = view === 'atlas' ? (feedbackStore.pins || []) : flowPins(flow.id);
  const md = formatFeedbackMarkdown(pins, flowMarkdownOptions());
  void copyText(md, 'Open feedback copied for Agent.');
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
$('#tools')?.addEventListener('click', event => {
  const btn = event.target.closest('[data-map-density]');
  if (!btn) return;
  const nextDensity = btn.dataset.mapDensity;
  if (nextDensity && nextDensity !== mapDensity) {
    mapDensity = nextDensity;
    render();
  }
  $('#tools').open = false;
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
  if (event.key === 'Escape' && $('#tools')?.open) { $('#tools').open = false; return; }
  if (event.key === 'Escape' && $('#feedback-drawer') && !$('#feedback-drawer').hidden && !$('#lightbox')?.open) {
    setFeedbackDrawer(false);
    $('#feedback-btn')?.focus();
    return;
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
    const targetFlow = data.flow ? report.flows.find(f => f.id === data.flow) : flow;
    const trackId = data.track || (targetFlow ? primaryPath(targetFlow).id : scenario.id);
    if (targetFlow) {
      navigate(route(targetFlow.id, trackId, data.frame));
      const track = targetFlow.scenarios.find(p => p.id === trackId) || primaryPath(targetFlow);
      const target = track?.frames.find(f => f.id === data.frame);
      if (target) zoom(target.image, target.title, { flow: targetFlow, scenario: track, frame: target, pinMode: true });
    }
    return;
  }
  if (data.case) selectScenario(data.case);
  if (button.hasAttribute('data-zoom') || button.hasAttribute('data-zoom-pin')) {
    zoom(frame.image, frame.title, { flow, scenario, frame, pinMode: true });
  }
});
window.addEventListener('popstate', () => { stopReplay(); render(); });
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
  lastAgentSig = JSON.stringify(current?.agent || null);
  render();
}
async function poll() {
  try {
    const data = await fetch('/api/status').then(r => r.json());
    if (!loaded || (data.revision && data.revision !== report?.id)) await load();
    else {
      showStatus(data);
      const nextAgentSig = JSON.stringify(data.agent || null);
      if (nextAgentSig !== lastAgentSig) {
        lastAgentSig = nextAgentSig;
        const pop = $('#agent-popover');
        const editingPop = agentDraft.editing || Boolean(pop && pop.contains(document.activeElement));
        if (!editingPop) syncFeedbackUI();
      }
      if ((data.feedbackRevision || '') !== feedbackRevision) await loadFeedbackOnly();
    }
  } catch {
    $('#progress').hidden = false; $('#progress').textContent = 'Connection interrupted. Reconnecting to Flow Atlas…';
  } finally { setTimeout(poll, status.agent?.running ? 600 : 1500); }
}
try {
  await load();
} catch { $('#app').innerHTML = '<p class="notice">Waiting for the local capture server…</p>'; }
if (!saved) poll();
