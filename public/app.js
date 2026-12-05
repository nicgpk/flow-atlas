import { openRecorder } from './recorder.js';
const $ = selector => document.querySelector(selector);
import { escape, safeImage, mapView, focusFrame, primaryPath, mainOrigin, keyChange, changeStrip, checkLabel } from './walkthrough.js';
import { openShare } from './snapshot.js';
import { mountFlowMap } from './graph-controls.js';
const formatTime = value => value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const saved = JSON.parse(document.querySelector('#saved-captures')?.textContent || 'null');
const assetURL = path => saved?.assets[path] || path;
let report, example, controlsFlow, loaded = false, startingCapture = false, updatingBaseline = false;
let status = {}, playing = false, timer, toastTimer;
let mappedFlow, mappedPath, graph;

function selected() {
  const q = new URLSearchParams(saved ? location.hash.slice(1) : location.search);
  const landing = !['flow','case','step','view'].some(key => q.has(key));
  const flow = report?.flows.find(f => f.id === (landing ? status.featured?.flow : q.get('flow'))) || report?.flows[0];
  const scenario = flow?.scenarios.find(s => s.id === (landing ? status.featured?.path : q.get('case'))) || (flow && primaryPath(flow));
  const frame = scenario?.frames.find(f => f.id === q.get('step')) || (landing && scenario ? focusFrame(scenario) : scenario?.frames[0]);
  const view = q.get('view');
  return { flow, scenario, frame, view: view === 'example' && example?.flow === flow?.id ? 'example' : view === 'changes' ? 'changes' : 'map' };
}
function route(flow, scenario, step, view = 'map') {
  const query = new URLSearchParams({ flow });
  if (scenario) query.set('case', scenario);
  if (step) query.set('step', step);
  if (view !== 'map') query.set('view', view);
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
const scenarioPrefix = value => value === 'mismatch' ? '[!] ' : value === 'unverified' ? '[?] ' : '';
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
function updatePickerStatus(flow, scenario) {
  const badge = ensurePickerStatus();
  if (!badge) return;
  if (!flow || !scenario) { badge.hidden = true; return; }
  const active = scenario.status === 'mismatch' ? 'mismatch' : scenario.status === 'unverified' ? 'unverified' : 'verified';
  const label = active === 'mismatch' ? '[!] Needs review' : active === 'unverified' ? '[?] Unverified' : '[x] Verified';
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
function renderControls(flow, scenario) {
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
  $('#walkthrough').value = route(flow.id, scenario.id, focusFrame(scenario)?.id);
  updatePickerStatus(flow, scenario);
  $('#replay').disabled = !scenario.frames.some(item => safeImage(item.image));
  $('#play-icon').textContent = playing ? '[‖]' : '[>]';
  $('#play-label').textContent = playing ? 'Pause walkthrough' : 'Play walkthrough';
  $('#compare').disabled = false;
  $('#target-link').hidden = !status.connected;
  $('[data-record]').hidden = !status.recordable || !flow.surface;
}

function imageButton(src, title, alt, current = false) {
  if (!safeImage(src)) return '<p class="notice">No screenshot captured for this state.</p>';
  const action = current ? 'data-zoom' : `data-image="${escape(src)}" data-image-title="${escape(title)}"`;
  return `<button class="shot" type="button" ${action} aria-label="${current ? 'Enlarge captured screen' : 'Enlarge ' + escape(title)}">
    <img src="${escape(assetURL(src))}" alt="${escape(alt)}"><span class="enlarge" aria-hidden="true">[+]</span></button>`;
}

function evidenceView(scenario, frame) {
  const index = scenario.frames.indexOf(frame);
  const previous = scenario.frames[index - 1];
  const facts = Object.entries(frame.facts).filter(([, value]) => value !== '');
  if (previous) {
    const changed = key => Number(previous.facts[key] !== frame.facts[key]);
    facts.sort(([a], [b]) => changed(b) - changed(a));
  }
  const change = keyChange(previous, frame);
  return `<section class="evidence" id="state-evidence" tabindex="-1" aria-label="State evidence">
    <div class="proof-info"><div class="state-head"><h2>${escape(frame.title)}</h2>
      <div class="step-controls"><button data-move="-1" aria-label="Previous state" ${index === 0 ? 'disabled' : ''}>&lt;-</button>
        <span aria-live="polite">Step ${index + 1} of ${scenario.frames.length}</span>
        <button data-move="1" aria-label="Next state" ${index === scenario.frames.length - 1 ? 'disabled' : ''}>-&gt;</button></div>
    </div>
    <p class="trigger">Action · ${escape(frame.trigger)}</p>
    ${changeStrip(change)}
    ${frame.status === 'mismatch' ? '<p class="reason">This step needs review.</p>' : ''}
    <details class="inspection"><summary>Inspect evidence</summary>
      <p class="result-status">${escape(checkLabel(frame))}</p>
      ${frame.reason ? `<p class="reason">${escape(frame.reason)}</p>` : ''}
      <dl class="facts">${facts.map(([name, value]) => `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
      ${frame.checks.length ? `<ul class="checks">${frame.checks.map(c =>
        `<li><strong>${c.passed ? '[x]' : '[!]'} ${escape(c.label)}</strong> · Expected ${escape(c.expected)} · Observed ${escape(c.actual || 'empty')}</li>`).join('')}</ul>` : ''}
    </details></div>
    ${imageButton(frame.image, frame.title, 'Captured screen for ' + frame.title, true)}
  </section>`;
}

function comparisonSide(label, content, after = false) {
  return `<div class="comparison-side"><div class="band${after ? ' inverse' : ''}"><span aria-hidden="true">${after ? '[+]' : '[-]'}</span> ${label}</div>${content}</div>`;
}

function changeShots(change, fields, pinned = false) {
  const target = change.state || change.title;
  const sides = [
    [pinned ? 'Pinned baseline' : 'Previous capture', change.beforeImage, false],
    ['Current capture', change.afterImage, true]
  ].filter(([, src]) => safeImage(src));
  if (!sides.length) return '';
  const heading = fields.length ? '<h4 class="change-field">Screenshots</h4>' : '';
  return `${heading}<div class="comparison change-shots${sides.length === 1 ? ' single' : ''}">${sides.map(([label, src, after]) =>
    comparisonSide(label, imageButton(src, `${label} — ${target}`, `${label} of ${target}`), after)
  ).join('')}</div>`;
}

function baselineBar() {
  const pinned = report?.baseline;
  if (saved) {
    return pinned ? `<div class="baseline-bar" role="region" aria-label="Baseline comparison"><span class="minor">Pinned baseline · ${escape(formatTime(pinned))}</span></div>` : '';
  }
  const label = pinned ? `Pinned baseline · ${escape(formatTime(pinned))}` : 'Comparing with previous run';
  const disabled = updatingBaseline || status.running ? ' disabled' : '';
  const buttons = pinned
    ? `<button type="button" data-baseline="pin"${disabled}>Update baseline</button><button type="button" data-baseline="clear"${disabled}>Clear baseline</button>`
    : `<button type="button" data-baseline="pin"${disabled}>Pin current as baseline</button>`;
  return `<div class="baseline-bar" role="region" aria-label="Baseline comparison"><span class="minor">${label}</span><div class="baseline-actions">${buttons}</div></div>`;
}

function changesView(flow, changes) {
  const previous = 'previous' in flow ? flow.previous : report.previous;
  const pinned = 'baseline' in flow ? flow.baseline : report?.baseline;
  const exampleLink = example?.flow === flow.id ? '<button class="example-link" data-view="example">View tested example -&gt;</button>' : '';
  const bar = baselineBar();
  if (!changes.length) {
    return `${bar}<section class="notice"><h3>${previous ? 'No behavior changes' : 'First capture recorded'}</h3>
      <p>${previous ? `Observed values and transitions match the ${pinned ? 'pinned baseline' : 'capture'} from ${escape(formatTime(previous))}.` :
      'Run this journey again to compare its observed values and transitions.'}</p>${exampleLink}</section>`;
  }
  const heading = pinned ? 'Changes since the pinned baseline' : 'Changes since the previous capture';
  return `${bar}<section class="changes" aria-label="${heading}">
    <p class="minor">${escape(formatTime(previous))} → ${escape(formatTime(flow.captured))}</p>
    ${changes.map(change => {
      const fields = change.fields || [];
      const eyebrow = change.visualChanged && fields.length ? `${change.label} · Visual change` : change.label;
      return `<article><p class="eyebrow">${escape(eyebrow)}</p>
        <h3>${escape(change.title)}${change.state ? ' / ' + escape(change.state) : ''}</h3>
        ${fields.map(field => `<h4 class="change-field">${escape(field.name)}</h4><div class="comparison change-grid">
          ${comparisonSide('Before', `<p>${escape(field.from || 'empty')}</p>`)}
          ${comparisonSide('Now', `<p>${escape(field.to || 'empty')}</p>`, true)}</div>`).join('')}
        ${changeShots(change, fields, Boolean(pinned))}
      </article>`;
    }).join('')}${exampleLink}</section>`;
}

function exampleView() {
  return `<section class="changes example"><div class="path-head"><span class="eyebrow">Tested comparison</span>
    <button class="text-button" data-view="changes">Current changes</button></div>
    <h3>${escape(example.title)}</h3><p>${escape(example.action)}</p>
    <div class="comparison">${['before', 'after'].map(key => {
      const after = key === 'after';
      const title = after ? 'Modified copy' : 'Baseline';
      const action = example.fields[0][after ? 'to' : 'from'];
      return comparisonSide(title, `<p class="example-action"><small>${escape(example.fields[0].name)}</small><strong>${escape(action)}</strong></p>` +
        imageButton(example[key + 'Image'], title, title + ' showing ' + action), after);
    }).join('')}</div></section>`;
}

function render() {
  const { flow, scenario, frame, view } = selected();
  if (!flow || !scenario || !frame) {
    updatePickerStatus(null, null);
    $('#map-panel').hidden = true;
    $('#app').innerHTML = '<div class="notice"><h2>Waiting for the first capture</h2><p>Keep your app running. Its flow will appear here when capture finishes.</p></div>';
    return;
  }
  document.title = flow.title + ' · Flow Atlas';
  renderControls(flow, scenario);
  $('#flow-title').textContent = flow.title;
  $('#share').disabled = !scenario.frames.length;
  const review = $('#review');
  const active = document.activeElement;
  const attr = review.contains(active) && active.getAttributeNames().find(name =>
    ['id', 'data-frame', 'data-case', 'data-view', 'data-move', 'data-zoom', 'data-image', 'data-map-zoom', 'data-baseline'].includes(name));
  const focusTarget = attr && '[' + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]' + (active.dataset.track ? '[data-track="' + CSS.escape(active.dataset.track) + '"]' : '');
  const changes = (report.changes || []).filter(change => change.flow === flow.id);
  const inspected = $('.inspection')?.open;
  $('#map-panel').hidden = view !== 'map';
  if (view === 'map') {
    $('#app').innerHTML = evidenceView(scenario, frame);
    $('.inspection').open = Boolean(inspected);
    if (flow !== mappedFlow || scenario !== mappedPath) {
      graph?.dispose();
      $('#paths').innerHTML = mapView(flow, scenario, frame);
      graph = mountFlowMap($('#journey-map'));
      mappedFlow = flow; mappedPath = scenario;
    } else {
      for (const node of $('#paths').querySelectorAll('.node')) {
        node.setAttribute('aria-pressed', String(node.dataset.track === scenario.id && node.dataset.frame === frame.id));
      }
    }
    graph.reveal();
  } else {
    $('#app').innerHTML = `<header class="review-head"><h2 class="section-heading">Capture comparison</h2>
      <button class="text-button" data-view="map">Back to walkthrough</button></header>` +
      (view === 'example' ? exampleView() : changesView(flow, changes));
  }
  if (focusTarget) {
    const target = review.querySelector(focusTarget);
    (target && !target.disabled ? target : $('#state-evidence') || review).focus({ preventScroll: true });
  }
}

function zoom(src, title) {
  if (!safeImage(src)) return;
  if (playing) { stopReplay(); render(); }
  $('#large-image').src = assetURL(src); $('#large-image').alt = title; $('#dialog-title').textContent = title;
  $('#lightbox').showModal(); $('#close-dialog').focus();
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
$('#compare').onclick = () => {
  const { flow, scenario, frame } = selected();
  navigate(route(flow.id, scenario.id, frame.id, 'changes'));
  $('#review').focus();
};
$('[data-record]').onclick = () => {
  const { flow } = selected();
  if (playing) { stopReplay(); render(); }
  openRecorder(flow, $('#target-link').href, (id, step) => {
    navigate(route(flow.id, id, step));
    notify('Scenario saved. Verifying in a fresh browser.');
  });
};
async function updateBaseline(action) {
  if (updatingBaseline || saved) return;
  const restoreFocus = $('#review').contains(document.activeElement);
  updatingBaseline = true;
  for (const button of $('#review').querySelectorAll('[data-baseline]')) button.disabled = true;
  try {
    const method = action === 'clear' ? 'DELETE' : 'POST';
    const res = await fetch('/api/baseline', { method, headers: { 'x-flow-atlas': 'capture' } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Error(data.error || 'Could not update baseline.');
    updatingBaseline = false;
    await load();
    if (restoreFocus) {
      const next = $('#review').querySelector(`[data-baseline="${action}"]`) || $('#review').querySelector('[data-baseline]') || $('#review');
      if (next && !next.disabled) next.focus({ preventScroll: true });
    }
    notify(action === 'clear' ? 'Baseline cleared. Comparing with previous run.' : 'Baseline pinned.');
  } catch (e) {
    updatingBaseline = false;
    notify(e.message);
    for (const button of $('#review').querySelectorAll('[data-baseline]')) button.disabled = Boolean(status.running);
    if (restoreFocus) {
      const next = $('#review').querySelector(`[data-baseline="${action}"]`) || $('#review').querySelector('[data-baseline]');
      if (next && !next.disabled) next.focus({ preventScroll: true });
    }
  } finally {
    updatingBaseline = false;
  }
}
$('#review').addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || !report) return;
  const { flow, scenario, frame } = selected();
  const data = button.dataset;
  if (data.frame) navigate(route(flow.id, data.track || scenario.id, data.frame));
  if (data.case) selectScenario(data.case);
  if (data.view) navigate(route(flow.id, scenario.id, frame.id, data.view));
  if (data.move) {
    const next = scenario.frames[scenario.frames.indexOf(frame) + Number(data.move)];
    if (next) navigate(route(flow.id, scenario.id, next.id));
  }
  if (button.hasAttribute('data-zoom')) zoom(frame.image, frame.title);
  if (data.image) zoom(data.image, data.imageTitle);
  if (data.baseline) await updateBaseline(data.baseline);
});
window.addEventListener('popstate', () => { stopReplay(); render(); });
$('#paths').addEventListener('keydown', event => {
  const node = event.target.closest('.node');
  if (!node || !['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const { flow } = selected();
  const track = flow.scenarios.find(p => p.id === node.dataset.track);
  const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const next = track.frames[track.frames.findIndex(f => f.id === node.dataset.frame) + delta];
  if (!next) return;
  navigate(route(flow.id, track.id, next.id));
  $('#paths .node[aria-pressed=true]').focus({preventScroll:true});
});
$('#close-dialog').onclick = () => $('#lightbox').close();
$('#lightbox').addEventListener('click', event => { if (event.target === $('#lightbox')) $('#lightbox').close(); });
$('#share').onclick = () => {
  if (playing) { stopReplay(); render(); }
  const selection = selected();
  openShare({ ...selection, example, assetURL, changes: (report.changes || []).filter(item => item.flow === selection.flow.id),
    previous: 'previous' in selection.flow ? selection.flow.previous : report.previous,
    href: new URL(route(selection.flow.id, selection.scenario.id, selection.frame.id, selection.view), location.href).href });
};
$('#capture').onclick = async () => {
  startingCapture = true;
  $('#capture').disabled = true;
  try {
    const id = selected().flow?.id;
    const res = await fetch('/api/capture' + (id ? '?flow=' + encodeURIComponent(id) : ''), { method: 'POST', headers: { 'x-flow-atlas': 'capture' } });
    const data = await res.json(); if (!res.ok) throw Error(data.error || 'Could not start capture.');
    status = data;
  } catch (e) { notify(e.message); }
  finally { startingCapture = false; showStatus(status); }
};
function showStatus(data) {
  status = data;
  $('.workspace').textContent = data.project || 'Flows';
  $('#connection').textContent = data.watching ? 'Watching project files' : data.connected ? 'Project configured' : 'Saved captures';
  $('#capture').disabled = startingCapture || data.running || !data.connected;
  $('#capture').textContent = data.running ? 'Rechecking…' : 'Recheck live app';
  for (const button of $('#review').querySelectorAll('[data-baseline]')) {
    button.disabled = updatingBaseline || Boolean(data.running);
  }
  const bar = $('#progress');
  bar.hidden = Boolean(saved) || !(data.running || data.error || !data.connected);
  const message = data.error || (data.running ? 'Capturing · ' + (data.progress || 'Opening browser') : !data.connected ? 'Viewing saved evidence. Connect a project to capture again.' : '');
  if (bar.textContent !== message) bar.textContent = message;
}
async function load() {
  const [data, current] = saved ? [saved.report, saved.status] :
    await Promise.all([fetch('/api/report').then(r=>r.json()), fetch('/api/status').then(r=>r.json())]);
  stopReplay();
  report = data;
  if (current.demo && !example) {
    const response = await fetch('/examples/activation-review.json');
    if (response.ok) example = await response.json();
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
    else showStatus(data);
  } catch {
    $('#progress').hidden = false; $('#progress').textContent = 'Connection interrupted. Reconnecting to Flow Atlas…';
  } finally { setTimeout(poll, 1500); }
}
try {
  await load();
} catch { $('#app').innerHTML = '<p class="notice">Waiting for the local capture server…</p>'; }
if (!saved) poll();
