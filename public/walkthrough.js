import { flowGraph, flowGraphAll, graphLayouts, smoothEdge } from './flow-graph.js';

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

export function mapView(flow, path, frame, mapId = 'journey-map', options = {}) {
  const main = primaryPath(flow);
  const alternatives = flow.scenarios.filter(item => item !== main);
  const branch = path === main ? alternatives[0] : path;
  const multi = Boolean(options.showAllBranches && alternatives.length > 1);
  const model = multi ? flowGraphAll(main, flow.scenarios) : flowGraph(main, branch);
  const scenarioById = new Map(flow.scenarios.map(item => [item.id, item]));
  const nodeMeta = point => {
    if (multi) {
      const hasActive = Object.hasOwn(point.tracks, path.id);
      if (hasActive) {
        const idx = point.tracks[path.id];
        return { track: path, index: idx, state: path.frames[idx], onActivePath: true, tracks: Object.keys(point.tracks), enters: Boolean(point.isEntry) };
      }
      const fallbackId = point.mainIndex !== undefined ? main.id : point.branchId;
      const track = scenarioById.get(fallbackId) || main;
      const idx = point.mainIndex !== undefined ? point.mainIndex : point.branchIndex;
      return { track, index: idx, state: track.frames[idx], onActivePath: false, tracks: Object.keys(point.tracks), enters: Boolean(point.isEntry) };
    }
    const onBranch = point.branchIndex !== undefined && (path !== main || point.mainIndex === undefined);
    const track = onBranch ? branch : main;
    const index = onBranch ? point.branchIndex : point.mainIndex;
    const tracks = [];
    if (point.mainIndex !== undefined) tracks.push(main.id);
    if (point.branchIndex !== undefined && branch) tracks.push(branch.id);
    const onActivePath = path === main ? point.mainIndex !== undefined : point.branchIndex !== undefined;
    return { track, index, state: track.frames[index], onActivePath, tracks, enters: point.mainIndex === undefined && index === model.prefix };
  };
  const edgeTracks = edge => {
    if (multi) return edge.tracks;
    const ids = [];
    if (edge.main) ids.push(main.id);
    if (edge.branch && branch) ids.push(branch.id);
    return ids;
  };
  const isEdgeActive = edge => multi ? edge.tracks.includes(path.id) : (path === main ? edge.main : edge.branch);
  const resolveAsset = typeof options.assetURL === 'function' ? options.assetURL : null;
  const hasThumbs = Boolean(resolveAsset && model.nodes.some(point => {
    const { state } = nodeMeta(point);
    return Boolean(safeImage(state?.image) && resolveAsset(state.image));
  }));
  const density = hasThumbs && options.density !== 'compact' ? 'screens' : 'compact';
  const showThumbs = density === 'screens';
  const {wide, narrow, compact} = graphLayouts(model, { thumbnails: showThumbs });
  const encodeTracks = list => escape(list.map(id => encodeURIComponent(id)).join(' '));
  function wires(geometry, direction) {
    const id = mapId + '-' + direction;
    const vertical = direction !== 'wide';
    const heads = ['active', 'other'].map(kind => `<marker id="${id}-${kind}" markerWidth="8" markerHeight="8" refX="6.5" refY="4" orient="auto" markerUnits="userSpaceOnUse">
      <path class="arrow-${kind}" d="M1,1.2 L6.8,4 L1,6.8 L2.4,4 Z"/></marker>`).join('');
    const rendered = model.edges.map((edge, i) => {
      const kind = isEdgeActive(edge) ? 'active' : 'other';
      const tracksAttr = encodeTracks(edgeTracks(edge));
      const geom = smoothEdge(geometry.edges[i], geometry.nodes[edge.from], geometry.nodes[edge.to], vertical, geometry.nodes);
      const port = geom.start ? `<circle class="port port-${kind}" data-from="${edge.from}" data-to="${edge.to}" data-tracks="${tracksAttr}" cx="${geom.start.x}" cy="${geom.start.y}" r="3"/>` : '';
      return `<path class="route-edge edge-${kind}" data-from="${edge.from}" data-to="${edge.to}" data-tracks="${tracksAttr}"
        d="${geom.d}" marker-end="url(#${id}-${kind})"/>${port}`;
    }).join('');
    return `<svg class="wires wires-${direction}" viewBox="0 0 ${geometry.width} ${geometry.height}" aria-hidden="true" focusable="false"><defs>${heads}</defs>${rendered}</svg>`;
  }
  const edgeLabels = model.edges.map((edge, i) => {
    const tracks = edgeTracks(edge);
    const targetPoint = model.nodes[edge.to];
    const targetInfo = nodeMeta(targetPoint);
    const preferredTrackId = tracks.includes(path.id) ? path.id : (tracks[0] || targetInfo.track.id);
    const preferredTrack = scenarioById.get(preferredTrackId) || targetInfo.track;
    const targetIdx = multi ? targetPoint.tracks[preferredTrack.id] : (preferredTrack === branch ? targetPoint.branchIndex : targetPoint.mainIndex);
    const targetFrame = preferredTrack.frames[targetIdx] || targetInfo.state;
    const trigger = targetFrame?.trigger;
    if (!trigger) return '';
    const kind = isEdgeActive(edge) ? 'active' : 'other';
    const { mid } = smoothEdge(wide.edges[i], wide.nodes[edge.from], wide.nodes[edge.to], false, wide.nodes);
    return `<button class="edge-pill edge-pill-${kind}" type="button" data-from="${edge.from}" data-to="${edge.to}" data-frame="${escape(targetFrame.id)}" data-track="${escape(preferredTrack.id)}" data-tracks="${encodeTracks(tracks)}" style="left:${mid.x}px;top:${mid.y}px" title="${escape(trigger)}" aria-label="Jump via ${escape(trigger)} to ${escape(targetFrame.title)}">${escape(trigger)}</button>`;
  }).filter(Boolean).join('');
  const position = (node, prefix) => ['x','y','width','height'].map(k => '--' + prefix + k + ':' + node[k] + 'px').join(';');
  const nodes = model.nodes.map((point, i) => {
    const { track, index, state, onActivePath, tracks, enters } = nodeMeta(point);
    const cue = stateCue(state.status, index, track.frames.length, enters);
    const label = cueLabels[cue], title = escape(state.title);
    const note = cue === 'mismatch' || cue === 'unverified' ? '<small class="node-note">' + label + '</small>' : '';
    const src = showThumbs && safeImage(state.image) ? resolveAsset(state.image) : '';
    const stepNum = String(index + 1).padStart(2, '0');
    const thumb = showThumbs ? `<span class="node-thumb${src ? '' : ' is-empty'}" aria-hidden="true">${src ? `<img src="${escape(src)}" alt="" loading="lazy" draggable="false">` : '<span class="thumb-placeholder">No screen</span>'}</span>` : '';
    const branchChip = showThumbs && point.mainIndex === undefined ? '<span class="branch-pill" aria-hidden="true">Branch</span>' : '';
    const numTag = showThumbs ? `<span class="node-num" aria-hidden="true">${stepNum}</span>` : '';
    return `<li class="vertex${point.mainIndex === undefined ? ' branch-node' : ''}${onActivePath ? '' : ' is-dim'}" data-node-idx="${i}" data-tracks="${encodeTracks(tracks)}" style="${position(wide.nodes[i], '')};${position(narrow.nodes[i], 'n-')};${position(compact.nodes[i], 'c-')}">
      <button class="node" type="button" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" data-tracks="${encodeTracks(tracks)}" aria-pressed="${track === path && state.id === frame.id}"
        title="${label}" aria-label="Inspect step ${index + 1}, ${title}, ${label}">${thumb}<span class="node-meta"><span class="state-mark" data-cue="${cue}" aria-hidden="true"></span><span class="node-title">${title}${note}</span><span class="node-right">${branchChip}${numTag}</span></span></button></li>`;
  }).join('');
  const style = `--wide-width:${wide.width}px;--wide-height:${wide.height}px;--narrow-width:${narrow.width}px;--narrow-height:${narrow.height}px;--compact-width:${compact.width}px;--compact-height:${compact.height}px`;
  const densityToggle = hasThumbs && options.showDensityToggle !== false ? `<div class="density-toggle" role="group" aria-label="Card density"><button type="button" data-map-density="screens" aria-pressed="${showThumbs}">Screens</button><button type="button" data-map-density="compact" aria-pressed="${!showThumbs}">Compact</button></div>` : '';
  const allToggle = alternatives.length > 1 && options.showAllToggle !== false ? `<button type="button" class="fork-choice all-branches-btn" data-map-branches="toggle" aria-pressed="${multi}">All (${flow.scenarios.length})</button>` : '';
  const branchBar = alternatives.length ? `<div class="fork-options">${allToggle}${alternatives.map(item =>
      `<button class="fork-choice" type="button" data-case="${escape(item.id)}" aria-pressed="${item === path}"><span aria-hidden="true">↳</span> ${escape(item.title)}</button>`).join('')}
      ${path !== main ? `<button type="button" class="text-button" data-case="${escape(main.id)}">Main path</button>` : ''}</div>` : '';
  return `<section class="map${showThumbs ? ' map-screens' : ' map-compact'}${multi ? ' map-multi' : ''}" id="${mapId}" aria-label="Flow map">
    ${branchBar}
    ${densityToggle ? `<div class="canvas-float-tr">${densityToggle}</div>` : ''}
    <div class="canvas-float-bl">
      <div class="map-zoom" role="group" aria-label="Map zoom"><button type="button" data-map-zoom="out" aria-label="Zoom out" title="Zoom out (−)">−</button><button type="button" class="zoom-pct" data-map-zoom="actual" data-zoom-pct title="Reset to 100% (1)">100%</button><button type="button" data-map-zoom="in" aria-label="Zoom in" title="Zoom in (+)">+</button><button type="button" data-map-zoom="fit" aria-label="Fit map to view" title="Fit to view (0)">Fit</button><button type="button" data-map-reset aria-label="Reset node positions" title="Reset moved cards" hidden>Reset</button><button type="button" class="zoom-help-btn" data-zoom-help aria-label="Keyboard shortcuts" aria-expanded="false" title="Pan &amp; zoom shortcuts">?</button></div>
      <div class="zoom-help-pop" data-zoom-help-pop hidden>
        <div class="shortcut-row"><span>Move card</span><kbd>Drag card</kbd></div>
        <div class="shortcut-row"><span>Snap to grid</span><kbd>Shift</kbd>+<kbd>Drag</kbd></div>
        <div class="shortcut-row"><span>Pan canvas</span><kbd>Drag</kbd> / <kbd>Space+Drag</kbd></div>
        <div class="shortcut-row"><span>Pan keys</span><kbd>Shift</kbd>+<kbd>Arrows</kbd></div>
        <div class="shortcut-row"><span>Zoom</span><kbd>+</kbd> <kbd>−</kbd> / <kbd>Ctrl+Scroll</kbd></div>
        <div class="shortcut-row"><span>Fit / 100%</span><kbd>0</kbd> / <kbd>1</kbd></div>
        <div class="shortcut-row"><span>Step prev/next</span><kbd>←</kbd> <kbd>→</kbd></div>
      </div>
    </div>
    <div class="plot" tabindex="0" aria-label="Scrollable flow map"><div class="graph-stage" style="${style}"><div class="diagram">
      ${wires(wide, 'wide')}${wires(narrow, 'narrow')}${wires(compact, 'compact')}${edgeLabels ? `<div class="edge-labels">${edgeLabels}</div>` : ''}<ol class="map-steps" role="list" aria-label="Flow steps">${nodes}</ol>
    </div></div></div>
    ${!multi && branch && (model.origin || model.join) ? `<p class="route-note sr-only">${model.origin ? 'Branches at ' + escape(model.origin.title) : ''}${model.origin && model.join ? ' · ' : ''}${model.join ? 'Rejoins at ' + escape(model.join.title) : ''}</p>` : ''}
  </section>`;
}
