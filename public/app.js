import { openRecorder } from './recorder.js';
const $ = selector => document.querySelector(selector);
import { escape, safeImage, mapView, focusFrame, primaryPath, mainOrigin, keyChange, changeStrip, checkLabel, checkContainsHint, normalizeText, summarizeValue } from './walkthrough.js';
import { openShare } from './snapshot.js';
import { mountFlowMap } from './graph-controls.js';

const formatTime = value => value ? new Date(value).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const saved = JSON.parse(document.querySelector('#saved-captures')?.textContent || 'null');
const assetURL = path => saved?.assets[path] || path;

const PLAY_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><polygon points="6,4 20,12 6,20"/></svg>';
const PAUSE_SVG = '<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>';
const PREV_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>';
const NEXT_SVG = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>';
const ZOOM_SVG = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>';
const MOON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
const SUN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';

let report, example, controlsFlow, loaded = false, startingCapture = false, updatingBaseline = false;
let status = {}, playing = false, timer, toastTimer;
let mappedFlow, mappedPath, mappedDensity, mappedAllBranches, graph;
let mapDensity = 'screens';
let showAllBranches = false;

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
function updatePickerStatus(flow, scenario) {
  const badge = ensurePickerStatus();
  if (!badge) return;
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
  $('#play-icon').innerHTML = playing ? PAUSE_SVG : PLAY_SVG;
  $('#play-label').textContent = playing ? 'Pause' : 'Play';
  $('#compare').disabled = false;
  $('#target-link').hidden = !status.connected;
  $('[data-record]').hidden = !status.recordable || !flow.surface;
}

function imageButton(src, title, alt, current = false) {
  if (!safeImage(src)) return '<p class="notice">No screenshot captured for this state.</p>';
  const action = current ? 'data-zoom' : `data-image="${escape(src)}" data-image-title="${escape(title)}"`;
  return `<button class="shot" type="button" ${action} aria-label="${current ? 'Enlarge captured screen' : 'Enlarge ' + escape(title)}">
    <img src="${escape(assetURL(src))}" alt="${escape(alt)}"><span class="enlarge" aria-hidden="true">${ZOOM_SVG} Expand</span></button>`;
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
  const expandBtn = safeImage(frame.image)
    ? `<button class="shot dock-zoom-btn" type="button" data-zoom aria-label="Enlarge captured screen" title="Open fullscreen (double-click any card)">${ZOOM_SVG}<span>Expand</span></button>`
    : '';
  const distinctTrigger = normalizeText(frame.trigger) && normalizeText(frame.trigger) !== normalizeText(frame.title) ? normalizeText(frame.trigger) : '';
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

function comparisonSide(label, content, after = false) {
  return `<div class="comparison-side"><div class="band${after ? ' inverse' : ''}">${label}</div>${content}</div>`;
}

function visualDiffBlock(beforeLabel, beforeSrc, afterLabel, afterSrc, targetTitle) {
  const safeBefore = safeImage(beforeSrc);
  const safeAfter = safeImage(afterSrc);
  if (safeBefore && safeAfter) {
    const bUrl = escape(assetURL(safeBefore));
    const aUrl = escape(assetURL(safeAfter));
    const bLabel = escape(beforeLabel);
    const aLabel = escape(afterLabel);
    const t = escape(targetTitle);
    return `<div class="visual-diff" data-diff-widget data-diff-mode="sbs">
      <div class="diff-toolbar">
        <div class="diff-seg" role="group" aria-label="Visual comparison mode">
          <button type="button" data-diff-mode-btn="sbs" aria-pressed="true">Side-by-side</button>
          <button type="button" data-diff-mode-btn="slider" aria-pressed="false">Swipe</button>
        </div>
      </div>
      <div class="diff-pane" data-diff-pane="sbs">
        <div class="comparison change-shots">
          ${comparisonSide(beforeLabel, imageButton(safeBefore, `${beforeLabel} — ${targetTitle}`, `${beforeLabel} of ${targetTitle}`), false)}
          ${comparisonSide(afterLabel, imageButton(safeAfter, `${afterLabel} — ${targetTitle}`, `${afterLabel} of ${targetTitle}`), true)}
        </div>
      </div>
      <div class="diff-pane" data-diff-pane="slider" hidden>
        <div class="diff-stage">
          <div class="swipe-frame" data-swipe-frame>
            <span class="diff-tag before">${bLabel}</span>
            <span class="diff-tag after">${aLabel}</span>
            <img src="${bUrl}" alt="${bLabel} of ${t}">
            <div class="swipe-after" data-swipe-after style="clip-path:inset(0 0 0 50%)">
              <img src="${aUrl}" alt="${aLabel} of ${t}">
            </div>
            <div class="swipe-line" data-swipe-line style="left:50%"></div>
            <div class="swipe-handle" data-swipe-handle style="left:50%" aria-hidden="true">↔</div>
          </div>
          <p class="diff-hint">Drag handle to compare ${bLabel} and ${aLabel}.</p>
        </div>
      </div>
    </div>`;
  }
  const sides = [
    [beforeLabel, safeBefore, false],
    [afterLabel, safeAfter, true]
  ].filter(([, src]) => src);
  if (!sides.length) return '';
  return `<div class="comparison change-shots${sides.length === 1 ? ' single' : ''}">${sides.map(([label, src, after]) =>
    comparisonSide(label, imageButton(src, `${label} — ${targetTitle}`, `${label} of ${targetTitle}`), after)
  ).join('')}</div>`;
}

function mountDiffWidgets(root) {
  for (const widget of root.querySelectorAll('[data-diff-widget]')) {
    const modeButtons = [...widget.querySelectorAll('[data-diff-mode-btn]')];
    const panes = [...widget.querySelectorAll('[data-diff-pane]')];
    for (const btn of modeButtons) {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.diffModeBtn;
        widget.dataset.diffMode = mode;
        for (const b of modeButtons) b.setAttribute('aria-pressed', String(b === btn));
        for (const p of panes) p.hidden = p.dataset.diffPane !== mode;
      });
    }
    const frame = widget.querySelector('[data-swipe-frame]');
    if (frame) {
      const after = frame.querySelector('[data-swipe-after]');
      const line = frame.querySelector('[data-swipe-line]');
      const handle = frame.querySelector('[data-swipe-handle]');
      let dragging = false;
      const setSplit = clientX => {
        const rect = frame.getBoundingClientRect();
        if (!rect.width) return;
        const pct = Math.max(4, Math.min(96, ((clientX - rect.left) / rect.width) * 100));
        after.style.clipPath = `inset(0 0 0 ${pct}%)`;
        line.style.left = pct + '%';
        handle.style.left = pct + '%';
      };
      frame.addEventListener('pointerdown', e => {
        dragging = true;
        frame.setPointerCapture?.(e.pointerId);
        setSplit(e.clientX);
      });
      frame.addEventListener('pointermove', e => { if (dragging) setSplit(e.clientX); });
      frame.addEventListener('pointerup', () => { dragging = false; });
      frame.addEventListener('pointercancel', () => { dragging = false; });
    }
  }
}

function changeShots(change, pinned = false) {
  const target = change.state || change.title;
  const beforeLabel = pinned ? 'Baseline' : 'Previous';
  const afterLabel = 'Latest';
  return visualDiffBlock(beforeLabel, change.beforeImage, afterLabel, change.afterImage, target);
}

function baselineBar(flow) {
  const pinned = 'baseline' in flow ? flow.baseline : report?.baseline;
  const previous = 'previous' in flow ? flow.previous : report?.previous;
  const latestTime = formatTime(flow?.captured || report?.captured);
  const anchorText = pinned
    ? `<span class="compare-pill is-pinned">Baseline</span> <span>${escape(formatTime(pinned))}</span> <span class="compare-arrow" aria-hidden="true">→</span> <strong>Latest${latestTime ? ' · ' + escape(latestTime) : ''}</strong>`
    : previous
      ? `<span class="compare-pill">Previous run</span> <span>${escape(formatTime(previous))}</span> <span class="compare-arrow" aria-hidden="true">→</span> <strong>Latest${latestTime ? ' · ' + escape(latestTime) : ''}</strong>`
      : `<span class="compare-pill">Latest</span> <span>${escape(latestTime || 'Current capture')}</span> <span class="minor">· No baseline saved yet</span>`;
  if (saved) {
    return `<div class="baseline-bar" role="region" aria-label="Baseline comparison"><div class="compare-summary">${anchorText}</div></div>`;
  }
  const baseDisabled = updatingBaseline || status.running ? ' disabled' : '';
  const recheckDisabled = startingCapture || status.running || !status.connected ? ' disabled' : '';
  const recheckBtn = status.connected
    ? `<button type="button" class="primary-action" data-recheck${recheckDisabled}>${status.running ? 'Rechecking…' : 'Recheck now'}</button>`
    : '';
  const baselineButtons = pinned
    ? `<button type="button" data-baseline="pin"${baseDisabled}>Update baseline</button><button type="button" class="text-button" data-baseline="clear"${baseDisabled}>Clear baseline</button>`
    : `<button type="button" data-baseline="pin"${baseDisabled}>Save as baseline</button>`;
  return `<div class="baseline-bar" role="region" aria-label="Baseline comparison"><div class="compare-summary">${anchorText}</div><div class="baseline-actions">${recheckBtn}${baselineButtons}</div></div>`;
}

function compareGuide(pinned) {
  if (saved) return '';
  return `<ol class="compare-steps" aria-label="How comparison works">
    <li class="${pinned ? 'is-done' : 'is-active'}"><span class="step-idx">1</span><div><strong>${pinned ? 'Baseline saved' : 'Save a baseline'}</strong><p>${pinned ? 'Future rechecks stay anchored to this snapshot.' : 'Lock this capture as your reference snapshot.'}</p></div></li>
    <li class="${pinned ? 'is-active' : ''}"><span class="step-idx">2</span><div><strong>Change your app</strong><p>Edit behavior, copy, or states in your project.</p></div></li>
    <li><span class="step-idx">3</span><div><strong>Recheck now</strong><p>Capture again to review before-and-after diffs here.</p></div></li>
  </ol>`;
}

function changesView(flow, changes) {
  const previous = 'previous' in flow ? flow.previous : report.previous;
  const pinned = 'baseline' in flow ? flow.baseline : report?.baseline;
  const exampleLink = example?.flow === flow.id ? '<button class="example-link" data-view="example">View tested example →</button>' : '';
  const bar = baselineBar(flow);
  if (!changes.length) {
    const heading = previous ? 'No changes detected' : 'Ready to compare';
    const copy = pinned
      ? `Latest capture matches your saved baseline from ${escape(formatTime(pinned))}. Edit your app and click Recheck now to catch regressions.`
      : previous
        ? `Observed values and transitions match the previous run from ${escape(formatTime(previous))}.`
        : 'Save this capture as a baseline, make a change in your app, and click Recheck now.';
    return `${bar}<section class="notice compare-empty"><h3>${heading}</h3><p>${copy}</p>${compareGuide(Boolean(pinned))}${exampleLink}</section>`;
  }
  const heading = pinned ? 'Changes since the pinned baseline' : 'Changes since the previous capture';
  return `${bar}<section class="changes" aria-label="${heading}">
    ${changes.map(change => {
      const fields = change.fields || [];
      const eyebrow = change.visualChanged && fields.length ? `${change.label} · Visual change` : change.label;
      const shots = changeShots(change, Boolean(pinned));
      const fieldsMarkup = fields.length ? `<div class="diff-fields">${fields.map(field => `<div class="diff-field-row">
          <h4 class="change-field">${escape(field.name)}</h4>
          <div class="comparison change-grid">
            ${comparisonSide('Before', `<p>${escape(field.from || 'empty')}</p>`)}
            ${comparisonSide('Now', `<p>${escape(field.to || 'empty')}</p>`, true)}
          </div>
        </div>`).join('')}</div>` : '';
      return `<article class="change-card">
        <div class="change-card-head">
          <p class="eyebrow">${escape(eyebrow)}</p>
          <h3>${escape(change.title)}${change.state ? ' / ' + escape(change.state) : ''}</h3>
        </div>
        ${fieldsMarkup}
        ${shots ? `<div class="diff-visual">${shots}</div>` : ''}
      </article>`;
    }).join('')}${exampleLink}</section>`;
}

function exampleView() {
  const field = example.fields[0];
  return `<section class="changes example">
    <div class="path-head"><span class="eyebrow">Tested comparison</span>
      <button class="text-button" data-view="changes">← Back to Compare</button></div>
    <article class="change-card">
      <div class="change-card-head">
        <h3>${escape(example.title)}</h3>
        <p class="minor">${escape(example.action)}</p>
      </div>
      <div class="diff-fields">
        <div class="diff-field-row">
          <h4 class="change-field">${escape(field.name)}</h4>
          <div class="comparison change-grid">
            ${comparisonSide('Baseline', `<p class="example-action"><small>${escape(field.name)}</small><strong>${escape(field.from)}</strong></p>`)}
            ${comparisonSide('Modified copy', `<p class="example-action"><small>${escape(field.name)}</small><strong>${escape(field.to)}</strong></p>`, true)}
          </div>
        </div>
      </div>
      <div class="diff-visual">${visualDiffBlock('Baseline', example.beforeImage, 'Modified copy', example.afterImage, example.title)}</div>
    </article>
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
  document.title = flow.title + ' · Flow Atlas';
  renderControls(flow, scenario);
  $('#flow-title').textContent = flow.title;
  $('#share').disabled = !scenario.frames.length;
  const review = $('#review');
  const active = document.activeElement;
  const attr = review.contains(active) && active.getAttributeNames().find(name =>
    ['id', 'data-frame', 'data-case', 'data-view', 'data-move', 'data-zoom', 'data-image', 'data-map-zoom', 'data-map-density', 'data-map-branches', 'data-baseline', 'data-recheck'].includes(name));
  const focusTarget = attr && '[' + attr + '="' + CSS.escape(active.getAttribute(attr)) + '"]' + (active.dataset.track ? '[data-track="' + CSS.escape(active.dataset.track) + '"]' : '');
  const changes = (report.changes || []).filter(change => change.flow === flow.id);
  const inCompare = view !== 'map';
  $('#view-flow')?.setAttribute('aria-pressed', String(!inCompare));
  $('#compare').setAttribute('aria-pressed', String(inCompare));
  $('#compare').innerHTML = changes.length ? `Compare <span class="diff-count">${changes.length}</span>` : 'Compare';
  $('#map-panel').hidden = inCompare;
  review.classList.toggle('view-map', !inCompare);
  review.classList.toggle('view-compare', inCompare);
  $('#main')?.classList.toggle('mode-map', !inCompare);
  $('#main')?.classList.toggle('mode-compare', inCompare);
  if (!inCompare) {
    $('#app').innerHTML = evidenceView(scenario, frame);
    if (flow !== mappedFlow || scenario !== mappedPath || mapDensity !== mappedDensity || showAllBranches !== mappedAllBranches) {
      graph?.dispose();
      $('#paths').innerHTML = mapView(flow, scenario, frame, 'journey-map', { assetURL, density: mapDensity, showAllBranches });
      graph = mountFlowMap($('#journey-map'));
      mappedFlow = flow; mappedPath = scenario; mappedDensity = mapDensity; mappedAllBranches = showAllBranches;
    } else {
      for (const node of $('#paths').querySelectorAll('.node')) {
        node.setAttribute('aria-pressed', String(node.dataset.track === scenario.id && node.dataset.frame === frame.id));
      }
    }
    $('#journey-map')?.classList.toggle('is-playing', playing);
    graph.reveal();
  } else {
    $('#app').innerHTML = view === 'example' ? exampleView() : changesView(flow, changes);
    mountDiffWidgets($('#app'));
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
$('#view-flow')?.addEventListener('click', () => {
  const { flow, scenario, frame } = selected();
  if (flow && scenario) navigate(route(flow.id, scenario.id, frame?.id, 'map'));
});
$('#compare').onclick = () => {
  const { flow, scenario, frame } = selected();
  navigate(route(flow.id, scenario.id, frame.id, 'changes'));
  $('#review').focus();
};
document.addEventListener('click', event => {
  const menu = $('#tools');
  if (menu?.open && !menu.contains(event.target)) menu.open = false;
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && $('#tools')?.open) $('#tools').open = false;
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
  if (data.mapDensity && data.mapDensity !== mapDensity) {
    mapDensity = data.mapDensity;
    render();
    return;
  }
  if (data.mapBranches === 'toggle') {
    showAllBranches = !showAllBranches;
    render();
    return;
  }
  if (data.frame) navigate(route(flow.id, data.track || scenario.id, data.frame));
  if (data.case) selectScenario(data.case);
  if (data.view) navigate(route(flow.id, scenario.id, frame.id, data.view));
  if (data.move) {
    const next = scenario.frames[scenario.frames.indexOf(frame) + Number(data.move)];
    if (next) navigate(route(flow.id, scenario.id, next.id));
  }
  if (button.hasAttribute('data-zoom')) zoom(frame.image, frame.title);
  if (data.image) zoom(data.image, data.imageTitle);
  if (button.hasAttribute('data-recheck')) await triggerRecheck();
  if (data.baseline) await updateBaseline(data.baseline);
});
window.addEventListener('popstate', () => { stopReplay(); render(); });
$('#paths').addEventListener('dblclick', event => {
  const node = event.target.closest('.node');
  if (!node || !report) return;
  const { flow } = selected();
  const track = flow?.scenarios.find(p => p.id === node.dataset.track);
  const target = track?.frames.find(f => f.id === node.dataset.frame);
  if (target?.image) zoom(target.image, target.title);
});
$('#paths').addEventListener('keydown', event => {
  const node = event.target.closest('.node');
  if (!node || !['ArrowLeft', 'ArrowUp', 'ArrowRight', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const { flow } = selected();
  const track = flow.scenarios.find(p => p.id === node.dataset.track);
  const delta = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
  const next = track.frames[track.frames.findIndex(f => f.id === node.dataset.frame) + delta];
  if (!next) return;
  navigate(route(flow.id, track.id, next.id));
  $('#paths .node[aria-pressed=true]').focus({ preventScroll: true });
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
async function triggerRecheck() {
  if (startingCapture || status.running || !status.connected) return;
  if ($('#tools')) $('#tools').open = false;
  startingCapture = true;
  showStatus(status);
  try {
    const id = selected().flow?.id;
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
  for (const button of $('#review').querySelectorAll('[data-recheck]')) {
    button.disabled = captureDisabled;
    button.textContent = data.running ? 'Rechecking…' : 'Recheck now';
  }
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
    await Promise.all([fetch('/api/report').then(r => r.json()), fetch('/api/status').then(r => r.json())]);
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
