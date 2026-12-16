import { atlasGraph, atlasLayouts, computeEdgePorts, flowGraph, flowGraphAll, graphLayouts, smoothEdge } from './flow-graph.js';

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
export function normalizeText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}
export function checkContainsHint(frame, label) {
  const match = (frame?.checks || []).find(c => c.label === label && typeof c.expected === 'string');
  const quoted = match?.expected.match(/^contains "(.+)"$/);
  return quoted ? quoted[1] : '';
}
export function summarizeValue(value, { maxLen = 88, matchHint = '' } = {}) {
  const clean = normalizeText(value);
  if (!clean) return { text: 'Empty', full: '', truncated: false };
  if (clean.length <= maxLen) return { text: clean, full: clean, truncated: false };
  const hint = normalizeText(matchHint);
  if (hint) {
    const idx = clean.toLowerCase().indexOf(hint.toLowerCase());
    if (idx >= 0) {
      if (hint.length >= maxLen - 4) {
        return { text: '…' + hint.slice(0, maxLen - 2).trimEnd() + '…', full: clean, truncated: true };
      }
      const pad = Math.floor((maxLen - hint.length) / 2);
      let start = Math.max(0, idx - pad);
      let end = Math.min(clean.length, start + maxLen);
      if (end - start < maxLen) start = Math.max(0, end - maxLen);
      let slice = clean.slice(start, end).trim();
      if (start > 0) slice = '…' + slice;
      if (end < clean.length) slice = slice + '…';
      return { text: slice, full: clean, truncated: true };
    }
  }
  const cut = clean.slice(0, maxLen);
  const space = cut.lastIndexOf(' ');
  const clipped = (space > maxLen * 0.55 ? cut.slice(0, space) : cut).trimEnd();
  return { text: clipped + '…', full: clean, truncated: true };
}
export function splitPathTitle(title) {
  const clean = normalizeText(title);
  const sep = clean.indexOf(' · ');
  if (sep > 0 && sep < clean.length - 3) {
    return { primary: clean.slice(0, sep), detail: clean.slice(sep + 3) };
  }
  return { primary: clean, detail: '' };
}
export function keyChange(previous, current) {
  if (!previous || !current || current.status === 'unverified' || previous.status === 'unverified') return null;
  const facts = current.facts || {}, prior = previous.facts || {};
  const keys = ['Action', ...(current.checks || []).map(check => check.label), ...Object.keys(facts)];
  const key = keys.find(name => name !== 'Feedback' && Object.hasOwn(facts, name) && Object.hasOwn(prior, name) && facts[name] !== prior[name]);
  return key ? { name: key === 'Action' ? 'Available action' : key, from: prior[key], to: facts[key], hint: checkContainsHint(current, key) } : null;
}
export function changeStrip(change, maxLen = 56) {
  if (!change) return '';
  const from = summarizeValue(change.from, { maxLen });
  const to = summarizeValue(change.to, { maxLen, matchHint: change.hint || '' });
  const fromTitle = from.truncated ? ` title="${escape(from.full)}"` : '';
  const toTitle = to.truncated ? ` title="${escape(to.full)}"` : '';
  return `<div class="change-strip"><span>${escape(change.name)}</span><div><s aria-label="Before"${fromTitle}>${escape(from.text)}</s><span aria-hidden="true">→</span><strong aria-label="After"${toTitle}>${escape(to.text)}</strong></div></div>`;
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

function deconflictPills(items, nodeBoxes = [], bounds = null) {
  if (!items.length) return items;
  const boxes = nodeBoxes.filter(Boolean);
  const pillBox = (item, y) => {
    const w = Math.min(148, Math.max(58, (item.text?.length || 8) * 6.5 + 18));
    const h = 24;
    return { x: item.x, y, width: w, height: h };
  };
  const overlapsBox = (a, b, pad = 4) =>
    Math.abs(a.x - b.x) < (a.width + b.width) / 2 + pad &&
    Math.abs(a.y - b.y) < (a.height + b.height) / 2 + pad;
  const placed = [];
  for (const item of items) {
    let bestY = item.y;
    const scoreY = candY => {
      const box = pillBox(item, candY);
      let hits = 0;
      for (const n of boxes) if (overlapsBox(box, n, 4)) hits += 2;
      for (const p of placed) if (overlapsBox(box, p, 4)) hits += 1;
      if (bounds && (candY - box.height / 2 < bounds.minY || candY + box.height / 2 > bounds.maxY)) hits += 3;
      return hits;
    };
    let bestScore = scoreY(bestY);
    for (let pass = 0; pass < 2 && bestScore > 0; pass++) {
      const step = 26 * (pass + 1);
      for (const dy of [-step, step]) {
        const candY = item.y + dy;
        const s = scoreY(candY);
        if (s < bestScore) {
          bestScore = s;
          bestY = candY;
        }
      }
    }
    item.y = Math.round(bestY * 10) / 10;
    placed.push(pillBox(item, item.y));
  }
  return items;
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
  const resolveImageRef = typeof options.imageRef === 'function' ? options.imageRef : null;
  const hasThumbs = Boolean((resolveAsset || resolveImageRef) && model.nodes.some(point => {
    const { state } = nodeMeta(point);
    return Boolean(safeImage(state?.image) && (resolveImageRef ? resolveImageRef(state.image) : resolveAsset(state.image)));
  }));
  const density = hasThumbs && options.density !== 'compact' ? 'screens' : 'compact';
  const showThumbs = density === 'screens';
  const {wide, narrow, compact} = graphLayouts(model, { thumbnails: showThumbs });
  const encodeTracks = list => escape(list.map(id => encodeURIComponent(id)).join(' '));
  function wires(geometry, direction) {
    const id = mapId + '-' + direction;
    const vertical = direction !== 'wide';
    const ports = computeEdgePorts(model.edges, geometry.nodes, vertical);
    const heads = ['active', 'other'].map(kind => `<marker id="${id}-${kind}" markerWidth="8" markerHeight="8" refX="6.5" refY="4" orient="auto" markerUnits="userSpaceOnUse">
      <path class="arrow-${kind}" d="M1,1.2 L6.8,4 L1,6.8 L2.4,4 Z"/></marker>`).join('');
    const rendered = model.edges.map((edge, i) => {
      const kind = isEdgeActive(edge) ? 'active' : 'other';
      const tracksAttr = encodeTracks(edgeTracks(edge));
      const branchAttr = multi && !edge.main ? ' data-is-branch="true"' : '';
      const geom = smoothEdge(geometry.edges[i], geometry.nodes[edge.from], geometry.nodes[edge.to], vertical, geometry.nodes, ports[i]);
      const port = geom.start ? `<circle class="port port-${kind}" data-from="${edge.from}" data-to="${edge.to}" data-tracks="${tracksAttr}"${branchAttr} cx="${geom.start.x}" cy="${geom.start.y}" r="3"/>` : '';
      return `<path class="route-edge edge-${kind}" data-from="${edge.from}" data-to="${edge.to}" data-tracks="${tracksAttr}"${branchAttr}
        d="${geom.d}" marker-end="url(#${id}-${kind})"/>${port}`;
    }).join('');
    return `<svg class="wires wires-${direction}" viewBox="0 0 ${geometry.width} ${geometry.height}" aria-hidden="true" focusable="false"><defs>${heads}</defs>${rendered}</svg>`;
  }
  const widePorts = computeEdgePorts(model.edges, wide.nodes, false);
  const rawPillItems = model.edges.map((edge, i) => {
    const tracks = edgeTracks(edge);
    const targetPoint = model.nodes[edge.to];
    const targetInfo = nodeMeta(targetPoint);
    const preferredTrackId = tracks.includes(path.id) ? path.id : (tracks[0] || targetInfo.track.id);
    const preferredTrack = scenarioById.get(preferredTrackId) || targetInfo.track;
    const targetIdx = multi ? targetPoint.tracks[preferredTrack.id] : (preferredTrack === branch ? targetPoint.branchIndex : targetPoint.mainIndex);
    const targetFrame = preferredTrack.frames[targetIdx] || targetInfo.state;
    const trigger = normalizeText(targetFrame?.trigger);
    if (!trigger || trigger === normalizeText(targetFrame?.title)) return null;
    const kind = isEdgeActive(edge) ? 'active' : 'other';
    const branchAttr = multi && !edge.main ? ' data-is-branch="true"' : '';
    const { mid } = smoothEdge(wide.edges[i], wide.nodes[edge.from], wide.nodes[edge.to], false, wide.nodes, widePorts[i]);
    return { x: mid.x, y: mid.y, text: trigger, edge, kind, branchAttr, tracks, targetFrame, preferredTrack };
  }).filter(Boolean);
  deconflictPills(rawPillItems, wide.nodes);
  const edgeLabels = rawPillItems.map(item =>
    `<button class="edge-pill edge-pill-${item.kind}" type="button" data-from="${item.edge.from}" data-to="${item.edge.to}" data-frame="${escape(item.targetFrame.id)}" data-track="${escape(item.preferredTrack.id)}" data-tracks="${encodeTracks(item.tracks)}"${item.branchAttr} style="left:${item.x}px;top:${item.y}px" title="${escape(item.text)}" aria-label="Jump via ${escape(item.text)} to ${escape(item.targetFrame.title)}">${escape(item.text)}</button>`
  ).join('');
  const position = (node, prefix) => ['x','y','width','height'].map(k => '--' + prefix + k + ':' + node[k] + 'px').join(';');
  const nodes = model.nodes.map((point, i) => {
    const { track, index, state, onActivePath, tracks, enters } = nodeMeta(point);
    const cue = stateCue(state.status, index, track.frames.length, enters);
    const label = cueLabels[cue], title = escape(state.title);
    const note = cue === 'mismatch' || cue === 'unverified' ? '<small class="node-note">' + label + '</small>' : '';
    const safeSrc = showThumbs ? safeImage(state.image) : '';
    const imgRef = safeSrc && resolveImageRef ? resolveImageRef(safeSrc) : '';
    const src = safeSrc && !imgRef && resolveAsset ? resolveAsset(safeSrc) : '';
    const stepNum = String(index + 1).padStart(2, '0');
    const thumbImg = imgRef
      ? `<img data-img="${escape(imgRef)}" alt="" loading="lazy" draggable="false">`
      : src
        ? `<img src="${escape(src)}" alt="" loading="lazy" draggable="false">`
        : '<span class="thumb-placeholder">No screen</span>';
    const thumb = showThumbs ? `<span class="node-thumb${imgRef || src ? '' : ' is-empty'}" aria-hidden="true">${thumbImg}</span>` : '';
    const branchChip = showThumbs && point.mainIndex === undefined ? '<span class="branch-pill" aria-hidden="true">Branch</span>' : '';
    const numTag = showThumbs ? `<span class="node-num" aria-hidden="true">${stepNum}</span>` : '';
    const pinCount = options.pinCounts instanceof Map
      ? tracks.reduce((sum, trackId) => sum + (options.pinCounts.get(`${trackId}::${state.id}`) || 0), 0)
      : 0;
    const pinBadge = `<span class="node-pin-badge" data-pin-badge${pinCount ? '' : ' hidden'} aria-label="${pinCount} open ${pinCount === 1 ? 'pin' : 'pins'}" title="${pinCount} open ${pinCount === 1 ? 'pin' : 'pins'}">${pinCount || ''}</span>`;
    return `<li class="vertex${point.mainIndex === undefined ? ' branch-node' : ''}${onActivePath ? '' : ' is-dim'}" data-node-idx="${i}" data-status="${escape(state.status || 'verified')}" data-tracks="${encodeTracks(tracks)}" style="${position(wide.nodes[i], '')};${position(narrow.nodes[i], 'n-')};${position(compact.nodes[i], 'c-')}">
      <button class="node" type="button" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" data-tracks="${encodeTracks(tracks)}" aria-pressed="${track === path && state.id === frame.id}"
        title="${title} · ${label}" aria-label="Inspect step ${index + 1}, ${title}, ${label}">${thumb}<span class="node-meta"><span class="state-mark" data-cue="${cue}" aria-hidden="true"></span><span class="node-title"><span class="node-label">${title}</span>${note}</span><span class="node-right">${pinBadge}${branchChip}${numTag}</span></span></button></li>`;
  }).join('');
  const style = `--wide-width:${wide.width}px;--wide-height:${wide.height}px;--narrow-width:${narrow.width}px;--narrow-height:${narrow.height}px;--compact-width:${compact.width}px;--compact-height:${compact.height}px`;
  const densityToggle = hasThumbs && options.showDensityToggle !== false ? `<div class="density-toggle" role="group" aria-label="Card density"><button type="button" data-map-density="screens" aria-pressed="${showThumbs}">Screens</button><button type="button" data-map-density="compact" aria-pressed="${!showThumbs}">Compact</button></div>` : '';
  const allToggle = alternatives.length > 1 && options.showAllToggle !== false ? `<button type="button" class="fork-choice all-branches-btn" data-map-branches="toggle" aria-pressed="${multi}">All (${flow.scenarios.length})</button>` : '';
  const hasBranchNodes = multi && model.nodes.some(p => p.mainIndex === undefined);
  const flowBranchToggle = hasBranchNodes ? `<button type="button" class="fork-choice all-branches-btn" data-flow-toggle-branches data-branch-count="${alternatives.length}" aria-pressed="true">Branches (${alternatives.length})</button>` : '';
  const useCompactSwitcher = alternatives.length > 3 || alternatives.some(item => item.title.length > 36);
  let branchBar = '';
  if (alternatives.length) {
    if (useCompactSwitcher) {
      const scenarios = flow.scenarios;
      const activeIdx = Math.max(0, scenarios.indexOf(path));
      const prevScenario = scenarios[(activeIdx - 1 + scenarios.length) % scenarios.length];
      const nextScenario = scenarios[(activeIdx + 1) % scenarios.length];
      const activeParts = splitPathTitle(path.title);
      const activeStatus = path.status === 'mismatch' ? 'mismatch' : path.status === 'unverified' ? 'unverified' : 'verified';
      const groupCounts = new Map();
      for (const item of scenarios) {
        if (item === main) continue;
        const { primary, detail } = splitPathTitle(item.title);
        if (detail) groupCounts.set(primary, (groupCounts.get(primary) || 0) + 1);
      }
      const renderedItems = [];
      const emittedGroups = new Set();
      const renderItem = (item, stripGroup = false) => {
        const parts = splitPathTitle(item.title);
        const itemStatus = item.status === 'mismatch' ? 'mismatch' : item.status === 'unverified' ? 'unverified' : 'verified';
        const isMain = item === main;
        const heading = stripGroup && parts.detail ? parts.detail : parts.primary;
        const sub = stripGroup ? '' : parts.detail;
        const stepsCount = item.frames?.length || 0;
        const searchText = escape(`${item.title} ${item.id} ${isMain ? 'main path' : ''}`.toLowerCase());
        return `<button class="fork-choice path-menu-item" type="button" data-case="${escape(item.id)}" data-path-item data-search-text="${searchText}" aria-pressed="${item === path}" title="${escape(item.title)}"><span class="path-status-dot" data-status="${itemStatus}" aria-hidden="true"></span><span class="path-item-copy"><span class="path-item-main">${escape(heading)}${isMain ? ' <span class="path-main-tag">Main</span>' : ''}</span>${sub ? `<span class="path-item-sub">${escape(sub)}</span>` : ''}</span><span class="path-item-steps">${stepsCount}</span></button>`;
      };
      renderedItems.push(`<div class="path-group" data-path-group>${renderItem(main, false)}</div>`);
      let currentUngrouped = [];
      const flushUngrouped = () => {
        if (!currentUngrouped.length) return;
        renderedItems.push(`<div class="path-group" data-path-group>${currentUngrouped.map(m => renderItem(m, false)).join('')}</div>`);
        currentUngrouped = [];
      };
      for (const item of alternatives) {
        const { primary, detail } = splitPathTitle(item.title);
        if (detail && groupCounts.get(primary) >= 2) {
          if (emittedGroups.has(primary)) continue;
          flushUngrouped();
          emittedGroups.add(primary);
          const members = alternatives.filter(alt => {
            const p = splitPathTitle(alt.title);
            return p.detail && p.primary === primary;
          });
          renderedItems.push(`<div class="path-group" data-path-group><div class="path-group-label">${escape(primary)}</div>${members.map(m => renderItem(m, true)).join('')}</div>`);
        } else {
          currentUngrouped.push(item);
        }
      }
      flushUngrouped();
      branchBar = `<div class="fork-options is-compact">
        ${allToggle}${flowBranchToggle}
        <button type="button" class="path-nav-btn" data-case="${escape(prevScenario.id)}" aria-label="Previous path: ${escape(prevScenario.title)}" title="Previous path: ${escape(prevScenario.title)}">‹</button>
        <button type="button" class="path-menu-trigger" data-path-menu-toggle aria-expanded="false" aria-haspopup="true" title="${escape(path.title)}">
          <span class="path-status-dot" data-status="${activeStatus}" aria-hidden="true"></span>
          <span class="path-trigger-label">${escape(activeParts.primary)}</span>
          <span class="path-count">${activeIdx + 1}/${scenarios.length}</span>
          <span class="path-chevron" aria-hidden="true">▾</span>
        </button>
        <button type="button" class="path-nav-btn" data-case="${escape(nextScenario.id)}" aria-label="Next path: ${escape(nextScenario.title)}" title="Next path: ${escape(nextScenario.title)}">›</button>
        ${path !== main ? `<button type="button" class="text-button" data-case="${escape(main.id)}">Main path</button>` : ''}
        <div class="path-menu-pop" data-path-menu-pop hidden>
          <div class="path-search-row">
            <input type="search" class="path-search" data-path-search placeholder="Filter ${scenarios.length} paths…" aria-label="Filter paths" autocomplete="off">
            <span class="path-match-count" data-path-match-count>${scenarios.length}/${scenarios.length}</span>
          </div>
          <div class="path-menu-list" data-path-menu-list>${renderedItems.join('')}<p class="path-empty" data-path-empty hidden>No matching paths.</p></div>
        </div>
      </div>`;
    } else {
      branchBar = `<div class="fork-options">${allToggle}${flowBranchToggle}${alternatives.map(item =>
        `<button class="fork-choice" type="button" data-case="${escape(item.id)}" aria-pressed="${item === path}" title="${escape(item.title)}"><span aria-hidden="true">↳</span> ${escape(item.title)}</button>`).join('')}
        ${path !== main ? `<button type="button" class="text-button" data-case="${escape(main.id)}">Main path</button>` : ''}</div>`;
    }
  }
  return `<section class="map${showThumbs ? ' map-screens' : ' map-compact'}${multi ? ' map-multi' : ''}" id="${mapId}" aria-label="Flow map">
    ${branchBar}
    ${densityToggle ? `<div class="canvas-float-tr">${densityToggle}</div>` : ''}
    ${zoomControlsMarkup()}
    <div class="plot" tabindex="0" aria-label="Scrollable flow map"><div class="graph-stage" style="${style}"><div class="diagram">
      ${wires(wide, 'wide')}${wires(narrow, 'narrow')}${wires(compact, 'compact')}${edgeLabels ? `<div class="edge-labels">${edgeLabels}</div>` : ''}<ol class="map-steps" role="list" aria-label="Flow steps">${nodes}</ol>
    </div></div></div>
    ${!multi && branch && (model.origin || model.join) ? `<p class="route-note sr-only">${model.origin ? 'Branches at ' + escape(model.origin.title) : ''}${model.origin && model.join ? ' · ' : ''}${model.join ? 'Rejoins at ' + escape(model.join.title) : ''}</p>` : ''}
  </section>`;
}

function zoomControlsMarkup() {
  return `<div class="canvas-float-bl">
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
    </div>`;
}

export function atlasView(report, selection = {}, mapId = 'atlas-map', options = {}) {
  const atlas = atlasGraph(report?.flows || []);
  const resolveAsset = typeof options.assetURL === 'function' ? options.assetURL : null;
  const resolveImageRef = typeof options.imageRef === 'function' ? options.imageRef : null;
  const allPinCounts = options.allPinCounts instanceof Map ? options.allPinCounts : null;
  const flowPinTotals = new Map();
  if (allPinCounts) {
    for (const [key, count] of allPinCounts) {
      const flowId = key.split('::')[0];
      flowPinTotals.set(flowId, (flowPinTotals.get(flowId) || 0) + count);
    }
  }
  const clusterMeta = atlas.clusters.map(c => {
    const scenarioById = new Map(c.flow.scenarios.map(item => [item.id, item]));
    const nodeMeta = point => {
      const fallbackId = point.mainIndex !== undefined ? c.main.id : point.branchId;
      const track = scenarioById.get(fallbackId) || c.main;
      const idx = point.mainIndex !== undefined ? point.mainIndex : point.branchIndex;
      return {
        track,
        index: idx,
        state: track.frames[idx],
        tracks: Object.keys(point.tracks || { [track.id]: idx }),
        enters: Boolean(point.isEntry)
      };
    };
    return { ...c, scenarioById, nodeMeta };
  });
  const hasThumbs = Boolean((resolveAsset || resolveImageRef) && clusterMeta.some(c =>
    c.graph.nodes.some(point => {
      const { state } = c.nodeMeta(point);
      return Boolean(safeImage(state?.image) && (resolveImageRef ? resolveImageRef(state.image) : resolveAsset(state.image)));
    })
  ));
  const density = hasThumbs && options.density !== 'compact' ? 'screens' : 'compact';
  const showThumbs = density === 'screens';
  const { wide, narrow, compact } = atlasLayouts(atlas, { thumbnails: showThumbs });
  const clusterById = new Map(clusterMeta.map(c => [c.id, c]));
  const collapseThreshold = Number(options.collapseBranchesThreshold) || 0;
  const clusterBranchMeta = new Map();
  clusterMeta.forEach((c, ci) => {
    const hasBranches = c.graph.nodes.some(p => p.mainIndex === undefined);
    const branchCount = Math.max(0, c.flow.scenarios.length - 1);
    const startCollapsed = collapseThreshold > 0 && hasBranches && c.flow.scenarios.length >= collapseThreshold;
    const wColH = wide.clusters[ci].collapsed?.height ?? wide.clusters[ci].height;
    const nColH = narrow.clusters[ci].collapsed?.height ?? narrow.clusters[ci].height;
    const cColH = compact.clusters[ci].collapsed?.height ?? compact.clusters[ci].height;
    const branchNames = c.flow.scenarios.filter(s => s !== c.main).map(s => splitPathTitle(s.title).primary).slice(0, 4);
    const branchSummary = branchNames.join(', ') + (branchCount > branchNames.length ? ', …' : '');
    clusterBranchMeta.set(c.id, { hasBranches, branchCount, startCollapsed, wColH, nColH, cColH, branchSummary });
  });
  const encodeTracks = list => escape(list.map(id => encodeURIComponent(id)).join(' '));
  const position = (box, prefix) => ['x', 'y', 'width', 'height'].map(k => `--${prefix}${k}:${box[k]}px`).join(';');
  const colPos = (box, prefix) => box ? ['x', 'y', 'width', 'height'].map(k => `--${prefix}col-${k}:${box[k]}px`).join(';') + ';' : '';
  const colPointPos = (pt, prefix) => pt ? `--${prefix}col-x:${pt.x}px;--${prefix}col-y:${pt.y}px;` : '';

  const clusterMainEdgePorts = (c, nodesBoxList, vertical) => {
    const mainEdges = c.graph.edges.filter(e => e.main);
    const mainPorts = computeEdgePorts(mainEdges, nodesBoxList, vertical);
    const byEdge = new Map();
    mainEdges.forEach((e, idx) => byEdge.set(e, mainPorts[idx]));
    return byEdge;
  };

  function wires(layoutData, direction) {
    const id = mapId + '-' + direction;
    const vertical = direction !== 'wide';
    const heads = [
      ...['active', 'other'].map(kind => `<marker id="${id}-${kind}" markerWidth="10" markerHeight="10" refX="7.8" refY="5" orient="auto" markerUnits="userSpaceOnUse">
      <path class="arrow-${kind}" d="M1,1.4 L8.6,5 L1,8.6 L2.8,5 Z"/></marker>`),
      `<marker id="${id}-cross" markerWidth="11" markerHeight="11" refX="8.5" refY="5.5" orient="auto" markerUnits="userSpaceOnUse">
      <path class="arrow-cross" d="M1,1.5 L9.5,5.5 L1,9.5 L3,5.5 Z"/></marker>`
    ].join('');
    const intra = layoutData.clusters.map((cGeom, ci) => {
      const c = clusterMeta[ci];
      const collapsed = Boolean(clusterBranchMeta.get(c.id)?.startCollapsed);
      const ports = computeEdgePorts(c.graph.edges, cGeom.nodes, vertical);
      const colPorts = cGeom.collapsed ? clusterMainEdgePorts(c, cGeom.collapsed.nodes, vertical) : null;
      return c.graph.edges.map((edge, ei) => {
        const kind = edge.main ? 'active' : 'other';
        const tracksAttr = encodeTracks(edge.tracks.map(t => `${c.id}::${t}`));
        const ownerAttr = ` data-cluster-owner="${escape(c.id)}"`;
        const branchAttr = !edge.main ? ' data-is-branch="true"' : '';
        const hiddenAttr = !edge.main && collapsed ? ' hidden' : '';
        const geom = smoothEdge(cGeom.edges[ei], cGeom.nodes[edge.from], cGeom.nodes[edge.to], vertical, cGeom.nodes, ports[ei]);
        let colGeom = null;
        if (edge.main && cGeom.collapsed?.edges[ei] && cGeom.collapsed.nodes[edge.from] && cGeom.collapsed.nodes[edge.to]) {
          colGeom = smoothEdge(
            cGeom.collapsed.edges[ei],
            cGeom.collapsed.nodes[edge.from],
            cGeom.collapsed.nodes[edge.to],
            vertical,
            cGeom.collapsed.nodes.filter(Boolean),
            colPorts?.get(edge)
          );
        }
        const activeGeom = collapsed && colGeom ? colGeom : geom;
        const pathDualAttrs = colGeom ? ` data-d-exp="${geom.d}" data-d-col="${colGeom.d}"` : '';
        const portDualAttrs = colGeom && geom.start && colGeom.start
          ? ` data-cx-exp="${geom.start.x}" data-cy-exp="${geom.start.y}" data-cx-col="${colGeom.start.x}" data-cy-col="${colGeom.start.y}"`
          : '';
        const port = activeGeom.start ? `<circle class="port port-${kind}" data-tracks="${tracksAttr}"${ownerAttr}${branchAttr}${hiddenAttr}${portDualAttrs} cx="${activeGeom.start.x}" cy="${activeGeom.start.y}" r="4"/>` : '';
        return `<path class="route-edge edge-${kind}" data-tracks="${tracksAttr}"${ownerAttr}${branchAttr}${hiddenAttr}${pathDualAttrs} d="${activeGeom.d}" marker-end="url(#${id}-${kind})"/>${port}`;
      }).join('');
    }).join('');
    const cross = layoutData.links.map((link, linkIdx) => {
      const crossAttrs = ` data-cross-idx="${linkIdx}" data-cross-from="${escape(link.fromFlow)}" data-cross-to="${escape(link.toFlow)}"`;
      const port = link.geom.start ? `<circle class="port port-cross"${crossAttrs} cx="${link.geom.start.x}" cy="${link.geom.start.y}" r="4.5"/>` : '';
      return `<path class="route-edge edge-cross"${crossAttrs} d="${link.geom.d}" marker-end="url(#${id}-cross)"/>${port}`;
    }).join('');
    return `<svg class="wires wires-${direction}" viewBox="0 0 ${layoutData.width} ${layoutData.height}" aria-hidden="true" focusable="false"><defs>${heads}</defs>${intra}${cross}</svg>`;
  }

  const intraPills = wide.clusters.flatMap((cGeom, ci) => {
    const c = clusterMeta[ci];
    const collapsed = Boolean(clusterBranchMeta.get(c.id)?.startCollapsed);
    const expPorts = computeEdgePorts(c.graph.edges, cGeom.nodes, false);
    const colPorts = cGeom.collapsed ? clusterMainEdgePorts(c, cGeom.collapsed.nodes, false) : null;
    const expItems = [];
    const colItems = [];
    c.graph.edges.forEach((edge, ei) => {
      const targetPoint = c.graph.nodes[edge.to];
      const targetInfo = c.nodeMeta(targetPoint);
      const preferredTrackId = edge.tracks.includes(c.main.id) ? c.main.id : (edge.tracks[0] || targetInfo.track.id);
      const preferredTrack = c.scenarioById.get(preferredTrackId) || targetInfo.track;
      const targetIdx = targetPoint.tracks?.[preferredTrack.id];
      const targetFrame = preferredTrack.frames[targetIdx] || targetInfo.state;
      const trigger = normalizeText(targetFrame?.trigger);
      if (!trigger || trigger === normalizeText(targetFrame?.title)) return;
      const kind = edge.main ? 'active' : 'other';
      const { mid } = smoothEdge(cGeom.edges[ei], cGeom.nodes[edge.from], cGeom.nodes[edge.to], false, cGeom.nodes, expPorts[ei]);
      const item = { ei, edge, kind, trigger, targetFrame, preferredTrack, x: mid.x, y: mid.y, text: trigger };
      expItems.push(item);
      if (edge.main && cGeom.collapsed?.edges[ei] && cGeom.collapsed.nodes[edge.from] && cGeom.collapsed.nodes[edge.to]) {
        const colEdge = smoothEdge(
          cGeom.collapsed.edges[ei],
          cGeom.collapsed.nodes[edge.from],
          cGeom.collapsed.nodes[edge.to],
          false,
          cGeom.collapsed.nodes.filter(Boolean),
          colPorts?.get(edge)
        );
        colItems.push({ ei, x: colEdge.mid.x, y: colEdge.mid.y, text: trigger });
      }
    });
    deconflictPills(expItems, cGeom.nodes, { minY: cGeom.y + cGeom.headerHeight + 6, maxY: cGeom.y + cGeom.height - 6 });
    if (cGeom.collapsed) {
      deconflictPills(colItems, cGeom.collapsed.nodes.filter(Boolean), {
        minY: cGeom.collapsed.y + cGeom.collapsed.headerHeight + 6,
        maxY: cGeom.collapsed.y + cGeom.collapsed.height - 6
      });
    }
    const colByEdgeIdx = new Map(colItems.map(it => [it.ei, it]));
    return expItems.map(item => {
      const colPosItem = colByEdgeIdx.get(item.ei);
      const tracksAttr = encodeTracks(item.edge.tracks.map(t => `${c.id}::${t}`));
      const ownerAttr = ` data-cluster-owner="${escape(c.id)}"`;
      const branchAttr = !item.edge.main ? ' data-is-branch="true"' : '';
      const hiddenAttr = !item.edge.main && collapsed ? ' hidden' : '';
      const lx = collapsed && colPosItem ? colPosItem.x : item.x;
      const ly = collapsed && colPosItem ? colPosItem.y : item.y;
      const dualAttrs = colPosItem ? ` data-lx-exp="${item.x}" data-ly-exp="${item.y}" data-lx-col="${colPosItem.x}" data-ly-col="${colPosItem.y}"` : '';
      return `<button class="edge-pill edge-pill-${item.kind}" type="button" data-flow="${escape(c.id)}" data-frame="${escape(item.targetFrame.id)}" data-track="${escape(item.preferredTrack.id)}" data-tracks="${tracksAttr}"${ownerAttr}${branchAttr}${hiddenAttr}${dualAttrs} style="left:${lx}px;top:${ly}px" title="${escape(item.trigger)}" aria-label="Jump via ${escape(item.trigger)} to ${escape(item.targetFrame.title)}">${escape(item.trigger)}</button>`;
    });
  });

  const crossPills = wide.links.map((link, linkIdx) => {
    const targetCluster = clusterById.get(link.toFlow);
    if (!targetCluster) return '';
    const targetPoint = targetCluster.graph.nodes[link.toNodeIdx];
    const targetInfo = targetPoint ? targetCluster.nodeMeta(targetPoint) : { track: targetCluster.main, state: targetCluster.main.frames[0] };
    const pillText = normalizeText(link.label) || targetCluster.flow.title;
    const mid = link.geom.mid;
    return `<button class="edge-pill edge-pill-cross" type="button" data-cross-idx="${linkIdx}" data-cross-from="${escape(link.fromFlow)}" data-cross-to="${escape(link.toFlow)}" data-flow="${escape(link.toFlow)}" data-track="${escape(targetInfo.track.id)}" data-frame="${escape(targetInfo.state.id)}" style="left:${mid.x}px;top:${mid.y}px" title="${escape(targetCluster.flow.title)}" aria-label="Follow link to ${escape(targetCluster.flow.title)} · ${escape(targetInfo.state.title)}">→ ${escape(pillText)}</button>`;
  }).filter(Boolean);

  const edgeLabels = [...intraPills, ...crossPills].join('');

  const clusterBoxes = clusterMeta.map((c, ci) => {
    const wBox = wide.clusters[ci], nBox = narrow.clusters[ci], cBox = compact.clusters[ci];
    const meta = clusterBranchMeta.get(c.id);
    const clusterPins = flowPinTotals.get(c.id) || 0;
    const pinBadge = `<span class="node-pin-badge atlas-cluster-pin-badge" data-cluster-pin-badge="${escape(c.id)}"${clusterPins ? '' : ' hidden'} aria-label="${clusterPins} open ${clusterPins === 1 ? 'pin' : 'pins'}" title="${clusterPins} open ${clusterPins === 1 ? 'pin' : 'pins'}">${clusterPins || ''}</span>`;
    const scenarioCount = c.flow.scenarios.length;
    const stepCount = c.graph.nodes.length;
    const sizeStyle = `${position(wBox, '')};${colPos(wBox.collapsed, '')}--expanded-height:${wBox.height}px;--collapsed-height:${meta.wColH}px;${position(nBox, 'n-')};${colPos(nBox.collapsed, 'n-')}--n-expanded-height:${nBox.height}px;--n-collapsed-height:${meta.nColH}px;${position(cBox, 'c-')};${colPos(cBox.collapsed, 'c-')}--c-expanded-height:${cBox.height}px;--c-collapsed-height:${meta.cColH}px`;
    const toggleBtn = meta.hasBranches
      ? `<button type="button" class="atlas-branch-toggle" data-atlas-toggle-branches="${escape(c.id)}" data-branch-count="${meta.branchCount}" aria-expanded="${!meta.startCollapsed}" title="${meta.startCollapsed ? 'Expand' : 'Collapse'} ${meta.branchCount} alternate ${meta.branchCount === 1 ? 'branch' : 'branches'}">${meta.startCollapsed ? `▸ +${meta.branchCount}` : `▾ ${meta.branchCount}`}</button>`
      : '';
    const collapsedChip = meta.hasBranches
      ? `<button type="button" class="atlas-collapsed-chip" data-atlas-toggle-branches="${escape(c.id)}" data-branch-count="${meta.branchCount}" aria-label="Expand ${meta.branchCount} hidden branches for ${escape(c.flow.title)}">+${meta.branchCount} ${meta.branchCount === 1 ? 'branch' : 'branches'}${meta.branchSummary ? ` · ${escape(meta.branchSummary)}` : ''} ▸</button>`
      : '';
    return `<div class="atlas-cluster" data-cluster-flow="${escape(c.id)}" data-status="${c.status}"${meta.startCollapsed ? ' data-branches-collapsed="true"' : ''} style="${sizeStyle}">
      <div class="atlas-cluster-bar">
        <button type="button" class="atlas-cluster-head" data-atlas-flow="${escape(c.id)}" title="Open ${escape(c.flow.title)}">
          <span class="path-status-dot" data-status="${c.status}" aria-hidden="true"></span>
          <span class="atlas-cluster-title">${escape(c.flow.title)}</span>
          <span class="atlas-cluster-meta">${scenarioCount} ${scenarioCount === 1 ? 'path' : 'paths'} · ${stepCount} ${stepCount === 1 ? 'step' : 'steps'}</span>
          ${pinBadge}
          <span class="atlas-cluster-open" aria-hidden="true">Open →</span>
        </button>
        ${toggleBtn}
      </div>
      ${collapsedChip}
    </div>`;
  }).join('');

  let globalNodeIdx = 0;
  const nodes = clusterMeta.flatMap((c, ci) => {
    const wNodes = wide.clusters[ci].nodes;
    const nNodes = narrow.clusters[ci].nodes;
    const cNodes = compact.clusters[ci].nodes;
    const wColNodes = wide.clusters[ci].collapsed?.nodes;
    const nColNodes = narrow.clusters[ci].collapsed?.nodes;
    const cColNodes = compact.clusters[ci].collapsed?.nodes;
    const meta = clusterBranchMeta.get(c.id);
    const collapsed = Boolean(meta?.startCollapsed);
    return c.graph.nodes.map((point, ni) => {
      const { track, index, state, tracks, enters } = c.nodeMeta(point);
      const cue = stateCue(state.status, index, track.frames.length, enters);
      const label = cueLabels[cue], title = escape(state.title);
      const note = cue === 'mismatch' || cue === 'unverified' ? '<small class="node-note">' + label + '</small>' : '';
      const safeSrc = showThumbs ? safeImage(state.image) : '';
      const imgRef = safeSrc && resolveImageRef ? resolveImageRef(safeSrc) : '';
      const src = safeSrc && !imgRef && resolveAsset ? resolveAsset(safeSrc) : '';
      const stepNum = String(index + 1).padStart(2, '0');
      const thumbImg = imgRef
        ? `<img data-img="${escape(imgRef)}" alt="" loading="lazy" draggable="false">`
        : src
          ? `<img src="${escape(src)}" alt="" loading="lazy" draggable="false">`
          : '<span class="thumb-placeholder">No screen</span>';
      const thumb = showThumbs ? `<span class="node-thumb${imgRef || src ? '' : ' is-empty'}" aria-hidden="true">${thumbImg}</span>` : '';
      const isBranchNode = point.mainIndex === undefined;
      const branchChip = showThumbs && isBranchNode ? '<span class="branch-pill" aria-hidden="true">Branch</span>' : '';
      const numTag = showThumbs ? `<span class="node-num" aria-hidden="true">${stepNum}</span>` : '';
      const pinCount = allPinCounts
        ? tracks.reduce((sum, trackId) => sum + (allPinCounts.get(`${c.id}::${trackId}::${state.id}`) || 0), 0)
        : 0;
      const pinBadge = `<span class="node-pin-badge" data-pin-badge${pinCount ? '' : ' hidden'} aria-label="${pinCount} open ${pinCount === 1 ? 'pin' : 'pins'}" title="${pinCount} open ${pinCount === 1 ? 'pin' : 'pins'}">${pinCount || ''}</span>`;
      const isSelected = selection?.flowId === c.id && selection?.scenarioId === track.id && selection?.frameId === state.id;
      const namespacedTracks = encodeTracks(tracks.map(t => `${c.id}::${t}`));
      const branchAttrs = isBranchNode ? ` data-is-branch="true"${collapsed ? ' hidden' : ''}` : (collapsed && meta?.hasBranches ? ' data-cluster-collapsed="true"' : '');
      const colStyle = !isBranchNode && meta?.hasBranches
        ? `;${colPointPos(wColNodes?.[ni], '')}${colPointPos(nColNodes?.[ni], 'n-')}${colPointPos(cColNodes?.[ni], 'c-')}`
        : '';
      return `<li class="vertex${isBranchNode ? ' branch-node' : ''}" data-node-idx="${globalNodeIdx++}" data-status="${escape(state.status || 'verified')}" data-cluster-owner="${escape(c.id)}"${branchAttrs} data-tracks="${namespacedTracks}" style="${position(wNodes[ni], '')};${position(nNodes[ni], 'n-')};${position(cNodes[ni], 'c-')}${colStyle}">
        <button class="node" type="button" data-flow="${escape(c.id)}" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" data-tracks="${namespacedTracks}" aria-pressed="${isSelected}"
          title="${escape(c.flow.title)} · ${title} · ${label}" aria-label="${escape(c.flow.title)}, step ${index + 1}, ${title}, ${label}">${thumb}<span class="node-meta"><span class="state-mark" data-cue="${cue}" aria-hidden="true"></span><span class="node-title"><span class="node-label">${title}</span>${note}</span><span class="node-right">${pinBadge}${branchChip}${numTag}</span></span></button></li>`;
    });
  }).join('');

  const totalScenarios = clusterMeta.reduce((sum, c) => sum + c.flow.scenarios.length, 0);
  const mismatchFlows = clusterMeta.filter(c => c.status === 'mismatch').length;
  const anyCollapsible = [...clusterBranchMeta.values()].some(m => m.hasBranches);
  const anyStartCollapsed = [...clusterBranchMeta.values()].some(m => m.startCollapsed);
  const globalBranchBtn = anyCollapsible
    ? `<button type="button" class="fork-choice all-branches-btn" data-atlas-branches-all aria-pressed="${!anyStartCollapsed}" title="Toggle alternate branches across flows">${anyStartCollapsed ? 'Expand all' : 'Happy path'}</button>`
    : '';
  const summaryBar = `<div class="fork-options atlas-summary-bar">
    <span class="atlas-summary-pill">${clusterMeta.length} ${clusterMeta.length === 1 ? 'flow' : 'flows'} · ${totalScenarios} ${totalScenarios === 1 ? 'path' : 'paths'}</span>
    ${globalBranchBtn ? `<span class="hud-sep" aria-hidden="true"></span>${globalBranchBtn}` : ''}
    ${mismatchFlows ? `<span class="hud-sep" aria-hidden="true"></span><button type="button" class="atlas-summary-alert" data-focus-mismatch title="Focus flow needing review">${mismatchFlows} review</button>` : ''}
  </div>`;
  const densityToggle = hasThumbs && options.showDensityToggle !== false
    ? `<div class="density-toggle" role="group" aria-label="Card density"><button type="button" data-map-density="screens" aria-pressed="${showThumbs}">Screens</button><button type="button" data-map-density="compact" aria-pressed="${!showThumbs}">Compact</button></div>`
    : '';
  const style = `--wide-width:${wide.width}px;--wide-height:${wide.height}px;--narrow-width:${narrow.width}px;--narrow-height:${narrow.height}px;--compact-width:${compact.width}px;--compact-height:${compact.height}px`;

  return `<section class="map map-atlas${showThumbs ? ' map-screens' : ' map-compact'}" id="${mapId}" aria-label="Bird's-eye flow atlas">
    ${summaryBar}
    ${densityToggle ? `<div class="canvas-float-tr">${densityToggle}</div>` : ''}
    ${zoomControlsMarkup()}
    <div class="plot" tabindex="0" aria-label="Scrollable flow atlas"><div class="graph-stage" style="${style}"><div class="diagram">
      <div class="atlas-clusters">${clusterBoxes}</div>
      ${wires(wide, 'wide')}${wires(narrow, 'narrow')}${wires(compact, 'compact')}${edgeLabels ? `<div class="edge-labels">${edgeLabels}</div>` : ''}<ol class="map-steps" role="list" aria-label="All flow steps">${nodes}</ol>
    </div></div></div>
  </section>`;
}
