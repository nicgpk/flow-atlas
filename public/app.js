import { describe } from './observations.js';
import { openRecorder } from './recorder.js';
const $ = selector => document.querySelector(selector);
import { escape, safeImage, mapView, focusFrame, questionFor, keyChange, changeStrip, checkLabel } from './walkthrough.js';
import { openShare } from './snapshot.js';
const formatTime = value => value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
let report, example, controlsFlow, loaded = false, startingCapture = false;
let status = {}, playing = false, timer, toastTimer;

function selected() {
  const q = new URLSearchParams(location.search);
  const landing = !['flow','case','step','view'].some(key => q.has(key));
  const flow = report?.flows.find(f => f.id === (landing ? 'activation' : q.get('flow'))) || report?.flows[0];
  const scenario = flow?.scenarios.find(s => s.id === (landing ? 'edit-review' : q.get('case'))) || flow?.scenarios[0];
  const frame = scenario?.frames.find(f => f.id === q.get('step')) || (landing && scenario ? focusFrame(scenario) : scenario?.frames[0]);
  const view = q.get('view');
  return { flow, scenario, frame, view: view === 'example' && example?.flow === flow?.id ? 'example' : view === 'changes' ? 'changes' : 'map' };
}
function route(flow, scenario, step, view = 'map') {
  const query = new URLSearchParams({ flow });
  if (scenario) query.set('case', scenario);
  if (step) query.set('step', step);
  if (view !== 'map') query.set('view', view);
  return '?' + query;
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
function renderControls(flow, scenario) {
  if (flow !== controlsFlow) {
    $('#source-title').textContent = `Source branches (${flow.source.rules.length})`;
    $('#source-panel').hidden = !flow.source.rules.length;
    $('#rules').innerHTML = flow.source.rules.map(rule => {
      const linked = flow.scenarios.some(item => rule.covers.includes(item.id) && item.status === 'verified');
      return `<div class="rule"><p>${escape(rule.label)}</p><code>${escape(rule.file)}:${escape(rule.line)}</code>
        <small>${linked ? 'Linked to a verified scenario' : 'Source only · unverified'}</small></div>`;
    }).join('');
    $('#portfolio-link').href = '/portfolio/' + flow.path;
    const verified = flow.scenarios.filter(item => item.status === 'verified').length;
    $('#capture-note').textContent = `${verified} of ${flow.scenarios.length} paths matched their checks · Captured ${formatTime(flow.captured)}`;
    $('#capture-note').hidden = false;
    controlsFlow = flow;
  }
  $('#walkthrough').value = route(flow.id, scenario.id, focusFrame(scenario)?.id);
  $('#replay').disabled = !scenario.frames.some(item => safeImage(item.image));
  $('#play-icon').textContent = playing ? '[‖]' : '[>]';
  $('#play-label').textContent = playing ? 'Pause walkthrough' : 'Play walkthrough';
  $('#compare').disabled = false;
  $('#portfolio-link').hidden = !status.connected;
  $('[data-record]').hidden = !status.connected || !flow.surface;
}

function imageButton(src, title, alt, current = false) {
  if (!safeImage(src)) return '<p class="notice">No screenshot captured for this state.</p>';
  const action = current ? 'data-zoom' : `data-image="${src}" data-image-title="${escape(title)}"`;
  return `<button class="shot" ${action} aria-label="${current ? 'Enlarge captured screen' : 'Enlarge ' + escape(title)}">
    <img src="${src}" alt="${escape(alt)}"><span class="enlarge" aria-hidden="true">[+]</span></button>`;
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
    <div class="state-head"><h2>${escape(frame.title)}</h2>
      <div class="step-controls"><button data-move="-1" aria-label="Previous state" ${index === 0 ? 'disabled' : ''}>&lt;-</button>
        <span aria-live="polite">Step ${index + 1} of ${scenario.frames.length}</span>
        <button data-move="1" aria-label="Next state" ${index === scenario.frames.length - 1 ? 'disabled' : ''}>-&gt;</button></div>
    </div>
    ${changeStrip(change)}
    ${imageButton(frame.image, frame.title, 'Portfolio capture of ' + frame.title, true)}
    ${frame.status === 'mismatch' ? '<p class="reason">This step needs review.</p>' : ''}
    <details class="inspection"><summary>Inspect evidence</summary>
      <p class="result-status">${escape(checkLabel(frame))}</p>
      ${frame.reason ? `<p class="reason">${escape(frame.reason)}</p>` : ''}
      <dl class="facts">${facts.map(([name, value]) => `<div><dt>${escape(name)}</dt><dd>${escape(value)}</dd></div>`).join('')}</dl>
      ${frame.checks.length ? `<ul class="checks">${frame.checks.map(c =>
        `<li><strong>${c.passed ? '[x]' : '[!]'} ${escape(c.label)}</strong> · Expected ${escape(c.expected)} · Observed ${escape(c.actual || 'empty')}</li>`).join('')}</ul>` : ''}
    </details>
  </section>`;
}

function comparisonSide(label, content, after = false) {
  return `<div class="comparison-side"><div class="band${after ? ' inverse' : ''}"><span aria-hidden="true">${after ? '[+]' : '[-]'}</span> ${label}</div>${content}</div>`;
}

function changesView(flow, changes) {
  const previous = 'previous' in flow ? flow.previous : report.previous;
  const exampleLink = example?.flow === flow.id ? '<button class="example-link" data-view="example">View tested example -&gt;</button>' : '';
  if (!changes.length) {
    return `<section class="notice"><h3>${previous ? 'No behavior changes' : 'First capture recorded'}</h3>
      <p>${previous ? `Observed values and transitions match the capture from ${escape(formatTime(previous))}.` :
      'Run this journey again to compare its observed values and transitions.'}</p>${exampleLink}</section>`;
  }
  return `<section class="changes" aria-label="Changes since the previous capture">
    <p class="minor">${escape(formatTime(previous))} → ${escape(formatTime(flow.captured))}</p>
    ${changes.map(change => `<article><p class="eyebrow">${escape(change.label)}</p>
      <h3>${escape(change.title)}${change.state ? ' / ' + escape(change.state) : ''}</h3>
      ${change.fields.map(field => `<h4 class="change-field">${escape(field.name)}</h4><div class="comparison change-grid">
        ${comparisonSide('Before', `<p>${escape(field.from || 'empty')}</p>`)}
        ${comparisonSide('Now', `<p>${escape(field.to || 'empty')}</p>`, true)}</div>`).join('')}
      <div class="change-actions">${[['Previous capture', change.beforeImage], ['Current capture', change.afterImage]].filter(([, src]) => safeImage(src))
        .map(([title, src]) => `<button data-image="${src}" data-image-title="${title}">${title}</button>`).join('')}</div>
    </article>`).join('')}${exampleLink}</section>`;
}

function exampleView() {
  return `<section class="changes example"><div class="path-head"><span class="eyebrow">Isolated portfolio test</span>
    <button class="text-button" data-view="changes">Current changes</button></div>
    <h3>${escape(example.title)}</h3><p>${escape(example.action)} In the modified copy, editing the audience leaves confirmation enabled.</p>
    <div class="comparison">${['before', 'after'].map(key => {
      const after = key === 'after';
      const title = after ? 'Modified copy' : 'Portfolio baseline';
      const action = example.fields[0][after ? 'to' : 'from'];
      return comparisonSide(title, `<p class="example-action"><small>Available action</small><strong>${escape(action)}</strong></p>` +
        imageButton(example[key + 'Image'], title, title + ' showing ' + action), after);
    }).join('')}</div></section>`;
}

function render() {
  const { flow, scenario, frame, view } = selected();
  if (!flow) {
    $('#tools').open = true;
    $('#app').innerHTML = '<div class="notice"><h2>No walkthroughs yet</h2><p>Choose Recheck live app to record the first capture.</p></div>';
    return;
  }
  document.title = flow.title + ' · Flow Atlas';
  renderControls(flow, scenario);
  const previousFrame = scenario.frames[scenario.frames.indexOf(frame) - 1];
  $('#hero-question').textContent = view === 'map' ? questionFor(flow, scenario) : flow.title;
  const answer = view === 'map' ? describe(flow.id, frame, previousFrame) || frame.reason : '';
  $('#hero-answer').textContent = answer || '';
  $('#hero-answer').hidden = !answer;
  $('#share').disabled = !scenario.frames.length;
  const review = $('#review');
  const active = document.activeElement;
  const attr = review.contains(active) && active.getAttributeNames().find(name =>
    ['id', 'data-frame', 'data-case', 'data-view', 'data-move', 'data-zoom', 'data-image'].includes(name));
  const focusTarget = attr && '[' + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]' + (active.dataset.track ? '[data-track="' + CSS.escape(active.dataset.track) + '"]' : '');
  const offsets = [...review.querySelectorAll('.plot')].map(plot => plot.scrollLeft);
  const changes = report.changes.filter(change => change.flow === flow.id);
  const inspected = $('.inspection')?.open;
  $('#map-panel').hidden = view !== 'map';
  if (view === 'map') {
    $('#app').innerHTML = evidenceView(scenario, frame);
    $('.inspection').open = Boolean(inspected);
    $('#paths').innerHTML = mapView(flow, scenario, frame);
    if ($('#map-panel').open) revealSelectedNode(offsets);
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
function revealSelectedNode(offsets = []) {
  for (const [index, plot] of document.querySelectorAll('#paths .plot').entries()) {
    if (offsets[index] !== undefined) plot.scrollLeft = offsets[index];
    const node = plot.querySelector('.node[aria-pressed="true"]')?.getBoundingClientRect();
    const bounds = plot.getBoundingClientRect();
    if (node && (node.right > bounds.right || node.left < bounds.left)) plot.scrollLeft += node.left - bounds.left - 4;
  }
}
$('#map-panel').addEventListener('toggle', event => { if (event.currentTarget.open) revealSelectedNode(); });

function zoom(src, title) {
  if (!safeImage(src)) return;
  if (playing) { stopReplay(); render(); }
  $('#large-image').src = src; $('#large-image').alt = title; $('#dialog-title').textContent = title;
  $('#lightbox').showModal(); $('#close-dialog').focus();
}
function selectScenario(id) {
  const { flow, scenario } = selected();
  const next = flow.scenarios.find(item => item.id === id);
  if (!next) return;
  const step = (id === 'main' && scenario.origin) || focusFrame(next)?.id;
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
  openRecorder(flow, (id, step) => {
    navigate(route(flow.id, id, step));
    notify('Scenario saved. Verifying in a fresh browser.');
  });
};
$('#review').addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !report) return;
  const { flow, scenario, frame } = selected();
  const data = button.dataset;
  if (data.frame) navigate(route(flow.id, data.track || scenario.id, data.frame));
  if (data.case) selectScenario(data.case);
  if ((data.case || data.frame) && $('#review').clientWidth <= 680) {
    const evidence = $('#state-evidence');
    evidence.focus({ preventScroll:true });
    evidence.scrollIntoView({block:'start'});
  }
  if (data.view) navigate(route(flow.id, scenario.id, frame.id, data.view));
  if (data.move) {
    const next = scenario.frames[scenario.frames.indexOf(frame) + Number(data.move)];
    if (next) navigate(route(flow.id, scenario.id, next.id));
  }
  if (button.hasAttribute('data-zoom')) zoom(frame.image, frame.title);
  if (data.image) zoom(data.image, data.imageTitle);
});
window.addEventListener('popstate', () => { stopReplay(); render(); });
$('#close-dialog').onclick = () => $('#lightbox').close();
$('#lightbox').addEventListener('click', event => { if (event.target === $('#lightbox')) $('#lightbox').close(); });
$('#share').onclick = () => {
  if (playing) { stopReplay(); render(); }
  const selection = selected();
  openShare({ ...selection, example, changes: report.changes.filter(item => item.flow === selection.flow.id),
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
  $('#connection').textContent = data.watching ? 'Watching portfolio' : data.connected ? 'Portfolio connected' : 'Saved captures';
  $('#capture').disabled = startingCapture || data.running || !data.connected;
  $('#capture').textContent = data.running ? 'Rechecking…' : 'Recheck live app';
  const bar = $('#progress');
  bar.hidden = !(data.running || data.error || !data.connected);
  const message = data.error || (data.running ? 'Capturing · ' + (data.progress || 'Opening browser') : !data.connected ? 'Viewing saved evidence. Connect the portfolio checkout to capture again.' : '');
  if (bar.textContent !== message) bar.textContent = message;
}
async function load() {
  const [data, current] = await Promise.all([fetch('/api/report').then(r=>r.json()), fetch('/api/status').then(r=>r.json())]);
  stopReplay();
  report = data;
  loaded = true;
  const groups = (report?.flows || []).map(flow => {
    const group = document.createElement('optgroup');
    group.label = flow.title;
    for (const scenario of flow.scenarios) {
      group.append(new Option(scenario.title, route(flow.id, scenario.id, focusFrame(scenario)?.id)));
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
  const response = await fetch('/examples/activation-review.json');
  if (response.ok) example = await response.json();
  await load();
} catch { $('#app').innerHTML = '<p class="notice">Waiting for the local capture server…</p>'; }
poll();
