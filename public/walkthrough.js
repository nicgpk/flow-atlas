import { flowGraph, graphLayouts, routeLine } from './flow-graph.js';

export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
export const safeImage = value => /^\/(?:evidence\/images|examples)\/[a-f0-9]{24}\.jpg$/.test(value || '') ? value : '';

export function primaryPath(flow) {
  return flow.scenarios.find(item => item.id === 'main') || flow.scenarios[0];
}
export function focusFrame(path) {
  return path.frames.find(frame => frame.id === path.focus) || path.frames[0];
}
export function sharedPrefix(main, path) {
  let length = 0;
  while (length < path.frames.length && path.frames[length].id === main.frames[length]?.id) length++;
  return length;
}
export function mainOrigin(main, path) {
  return main.frames[sharedPrefix(main, path) - 1] || main.frames.find(frame => frame.id === path.origin);
}
export function checkLabel(frame) {
  if (frame.status === 'unverified') return 'Unverified state';
  if (frame.checks?.length) return `Matched ${frame.checks.filter(check => check.passed).length} of ${frame.checks.length} checks`;
  return frame.status === 'mismatch' ? 'Needs review' : 'Observed in browser';
}
export function keyChange(previous, current) {
  if (!previous || !current || current.status === 'unverified' || previous.status === 'unverified') return null;
  const facts = current.facts || {}, prior = previous.facts || {};
  const keys = ['Action', ...(current.checks || []).map(check => check.label), ...Object.keys(facts)];
  const key = keys.find(name => name !== 'Feedback' && Object.hasOwn(facts, name) && Object.hasOwn(prior, name) && facts[name] !== prior[name]);
  return key ? { name: key === 'Action' ? 'Available action' : key, from: prior[key], to: facts[key] } : null;
}
export function changeStrip(change) {
  if (!change) return '';
  return `<div class="change-strip"><span>${escape(change.name)}</span><div><s aria-label="Before">${escape(change.from || 'Empty')}</s><span aria-hidden="true">→</span><strong aria-label="After">${escape(change.to || 'Empty')}</strong></div></div>`;
}

const cueLabels = {
  start: 'Starting step', progress: 'Intermediate step', alternate: 'Alternate path entry',
  finish: 'Verified finish', mismatch: 'Needs review', unverified: 'Unverified'
};

function stateCue(status, index, length, entersBranch) {
  if (status === 'mismatch') return 'mismatch';
  if (status !== 'verified') return 'unverified';
  if (index === length - 1) return 'finish';
  if (entersBranch) return 'alternate';
  return index === 0 ? 'start' : 'progress';
}

export function mapView(flow, path, frame, mapId = 'journey-map') {
  const main = primaryPath(flow);
  const alternatives = flow.scenarios.filter(item => item !== main);
  const branch = path === main ? alternatives[0] : path;
  const model = flowGraph(main, branch);
  const {wide, narrow, compact} = graphLayouts(model);
  function wires(geometry, direction) {
    const id = mapId + '-' + direction;
    const heads = ['active', 'other'].map(kind => `<marker id="${id}-${kind}" markerWidth="7" markerHeight="7" refX="7" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
      <path class="arrow-${kind}" d="M0,0 L7,3.5 L0,7 L2,3.5 Z"/></marker>`).join('');
    const paths = model.edges.map((edge, i) => {
      const kind = (path === main ? edge.main : edge.branch) ? 'active' : 'other';
      return `<path class="route-edge edge-${kind}" data-from="${edge.from}" data-to="${edge.to}"
        d="${routeLine(geometry.edges[i])}" marker-end="url(#${id}-${kind})"/>`;
    }).join('');
    return `<svg class="wires wires-${direction}" viewBox="0 0 ${geometry.width} ${geometry.height}" aria-hidden="true" focusable="false"><defs>${heads}</defs>${paths}</svg>`;
  }
  const position = (node, prefix) => ['x','y','width','height'].map(k => '--' + prefix + k + ':' + node[k] + 'px').join(';');
  const nodes = model.nodes.map((point, i) => {
    const onBranch = point.branchIndex !== undefined && (path !== main || point.mainIndex === undefined);
    const track = onBranch ? branch : main;
    const index = onBranch ? point.branchIndex : point.mainIndex;
    const state = track.frames[index];
    const enters = point.mainIndex === undefined && index === model.prefix;
    const cue = stateCue(state.status, index, track.frames.length, enters);
    const label = cueLabels[cue], title = escape(state.title);
    const note = cue === 'mismatch' || cue === 'unverified' ? '<small>' + label + '</small>' : '';
    return `<li class="vertex${point.mainIndex === undefined ? ' branch-node' : ''}" style="${position(wide.nodes[i], '')};${position(narrow.nodes[i], 'n-')};${position(compact.nodes[i], 'c-')}">
      <button class="node" type="button" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" aria-pressed="${track === path && state.id === frame.id}"
        title="${label}" aria-label="Inspect step ${index + 1}, ${title}, ${label}"><span class="state-mark" data-cue="${cue}" aria-hidden="true"></span><span>${title}${note}</span></button></li>`;
  }).join('');
  const style = `--wide-width:${wide.width}px;--wide-height:${wide.height}px;--narrow-width:${narrow.width}px;--narrow-height:${narrow.height}px;--compact-width:${compact.width}px;--compact-height:${compact.height}px`;
  return `<section class="map" id="${mapId}" aria-label="Flow map">
    <div class="path-head"><h2>Flow map</h2><div class="map-tools"><span class="minor">Main path · ${main.frames.length} steps</span>
      <div class="map-zoom" role="group" aria-label="Map zoom"><button type="button" data-map-zoom="out" aria-label="Zoom out">−</button><button type="button" data-map-zoom="fit" aria-label="Fit map to view">Fit</button><button type="button" data-map-zoom="in" aria-label="Zoom in">+</button></div></div></div>
    <div class="plot" tabindex="0" aria-label="Scrollable flow map"><div class="graph-stage" style="${style}"><div class="diagram">
      ${wires(wide, 'wide')}${wires(narrow, 'narrow')}${wires(compact, 'compact')}<ol class="map-steps" role="list" aria-label="Flow steps">${nodes}</ol>
    </div></div></div>
    ${alternatives.length ? `<div class="fork-options"><span class="minor">${alternatives.length === 1 ? 'Alternate path' : 'Alternate paths'}</span>${alternatives.map(item =>
      `<button class="fork-choice" type="button" data-case="${escape(item.id)}" aria-pressed="${item === path}"><span aria-hidden="true">↳</span> ${escape(item.title)}</button>`).join('')}
      ${path !== main ? `<button type="button" class="text-button" data-case="${escape(main.id)}">Back to main path</button>` : ''}</div>` : ''}
    ${branch && (model.origin || model.join) ? `<p class="route-note">${model.origin ? 'Branches at ' + escape(model.origin.title) : ''}${model.origin && model.join ? ' · ' : ''}${model.join ? 'Rejoins at ' + escape(model.join.title) : ''}</p>` : ''}
  </section>`;
}
