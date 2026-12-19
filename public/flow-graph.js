import { Graph, layout } from './vendor/dagre.js';

function sharedState(a, b) {
  if (!a || !b || a.id !== b.id || a.status !== 'verified' || b.status !== 'verified') return false;
  const left = a.checks || [];
  const right = new Map((b.checks || []).map(check => [check.label, check.expected]));
  return left.length === right.size && left.every(check => right.has(check.label) && right.get(check.label) === check.expected);
}

// Share the geometry of matching checkpoints. Each path still owns its evidence.
export function flowGraph(main, branch) {
  const frames = main.frames, alternate = branch?.frames || [];
  const limit = Math.min(frames.length, alternate.length);
  let prefix = 0, suffix = 0;
  while (prefix < limit && sharedState(frames[prefix], alternate[prefix])) prefix++;
  while (prefix + suffix < limit && sharedState(frames.at(-1 - suffix), alternate.at(-1 - suffix))) suffix++;
  const nodes = frames.map((frame, i) => ({frame, mainIndex: i}));
  const mainRoute = nodes.map((_, i) => i);
  const branchRoute = alternate.map((frame, i) => {
    let key;
    if (i < prefix) key = i;
    else if (i >= alternate.length - suffix) key = frames.length - (alternate.length - i);
    else {
      key = nodes.length;
      nodes.push({frame});
    }
    nodes[key].branchIndex = i;
    if (frame.title !== nodes[key].frame.title) nodes[key].alternateTitle = frame.title;
    return key;
  });
  const edges = new Map();
  function connect(from, to, track) {
    const id = from + '-' + to;
    if (!edges.has(id)) edges.set(id, {from, to});
    edges.get(id)[track] = true;
  }
  for (let i = 1; i < mainRoute.length; i++) connect(mainRoute[i - 1], mainRoute[i], 'main');
  for (let i = 1; i < branchRoute.length; i++) connect(branchRoute[i - 1], branchRoute[i], 'branch');
  const originIndex = prefix ? prefix - 1 : frames.findIndex(f => f.id === branch?.origin);
  if (!prefix && originIndex >= 0 && branchRoute.length && !alternate.some(f => f.id === branch.origin)) {
    connect(originIndex, branchRoute[0], 'branch');
  }
  return {nodes, edges: [...edges.values()], prefix, origin: frames[originIndex], join: suffix ? frames[frames.length - suffix] : null};
}

function stateMergeKey(frame) {
  if (!frame || frame.status !== 'verified') return null;
  const checks = (frame.checks || [])
    .map(check => [String(check.label ?? ''), String(check.expected ?? '')])
    .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]));
  return JSON.stringify([frame.id, checks]);
}

function isReachable(adj, start, target) {
  if (start === target) return true;
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) {
    const cur = queue.shift();
    for (const next of adj.get(cur) || []) {
      if (next === target) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

// Multi-branch graph merging verified states into a cycle-free DAG across all scenarios.
export function flowGraphAll(main, scenarios = []) {
  const frames = main.frames || [];
  const nodes = [];
  const keyByState = new Map();
  const adj = new Map();
  const addAdj = (from, to) => {
    if (!adj.has(from)) adj.set(from, new Set());
    adj.get(from).add(to);
  };
  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    const key = nodes.length;
    nodes.push({ frame, mainIndex: i, tracks: { [main.id]: i } });
    const sKey = stateMergeKey(frame);
    if (sKey && !keyByState.has(sKey)) keyByState.set(sKey, key);
  }
  const edges = new Map();
  function connect(from, to, trackId, isMain) {
    const id = from + '-' + to;
    if (!edges.has(id)) edges.set(id, { from, to, tracks: new Set() });
    const edge = edges.get(id);
    edge.tracks.add(trackId);
    if (isMain) edge.main = true;
    else edge.branch = true;
    addAdj(from, to);
  }
  for (let i = 1; i < frames.length; i++) connect(i - 1, i, main.id, true);
  for (const alt of scenarios) {
    if (!alt || alt === main) continue;
    const alternate = alt.frames || [];
    const usedInScenario = new Set();
    const route = [];
    let seenNonMain = false;
    for (let i = 0; i < alternate.length; i++) {
      const frame = alternate[i];
      const sKey = stateMergeKey(frame);
      const existing = sKey ? keyByState.get(sKey) : undefined;
      const prev = i > 0 ? route[i - 1] : undefined;
      const canReuse = existing !== undefined &&
        !usedInScenario.has(existing) &&
        (prev === undefined || (existing !== prev && !isReachable(adj, existing, prev)));
      let key;
      if (canReuse) {
        key = existing;
        nodes[key].tracks[alt.id] = i;
        if (frame.title !== nodes[key].frame.title && !nodes[key].alternateTitle) {
          nodes[key].alternateTitle = frame.title;
        }
      } else {
        key = nodes.length;
        nodes.push({ frame, branchId: alt.id, branchIndex: i, isEntry: !seenNonMain, tracks: { [alt.id]: i } });
        seenNonMain = true;
        if (sKey && !keyByState.has(sKey)) keyByState.set(sKey, key);
      }
      usedInScenario.add(key);
      route.push(key);
      if (prev !== undefined) connect(prev, key, alt.id, false);
    }
    if (route.length && nodes[route[0]].mainIndex === undefined && alt.origin) {
      const originIndex = frames.findIndex(f => f.id === alt.origin);
      if (originIndex >= 0 && !alternate.some(f => f.id === alt.origin) && !isReachable(adj, route[0], originIndex)) {
        connect(originIndex, route[0], alt.id, false);
      }
    }
  }
  return {
    nodes,
    edges: [...edges.values()].map(e => ({ ...e, tracks: [...e.tracks] })),
    multi: true
  };
}

const wide = { rankdir: 'LR', ranksep: 82, nodesep: 80, edgesep: 72, marginx: 24, marginy: 28,
  minWidth: 112, maxWidth: 212, minHeight: 46, charWidth: 8.2, inset: 46, lineHeight: 17, padding: 24, thumbHeight: 0, maxLines: 2 };
const narrow = { rankdir: 'TB', ranksep: 38, nodesep: 34, edgesep: 40, marginx: 14, marginy: 20,
  minWidth: 104, maxWidth: 172, minHeight: 42, charWidth: 7.7, inset: 38, lineHeight: 16, padding: 20, thumbHeight: 0, maxLines: 2 };
const compact = { ...narrow, ranksep: 32, nodesep: 20, edgesep: 28, marginx: 8, marginy: 16,
  minWidth: 90, maxWidth: 128, minHeight: 38, inset: 34, thumbHeight: 0, maxLines: 2 };

const wideThumb = { rankdir: 'LR', ranksep: 118, nodesep: 56, edgesep: 52, marginx: 32, marginy: 32,
  minWidth: 232, maxWidth: 264, minHeight: 150, charWidth: 7.5, inset: 74, branchInset: 48, lineHeight: 17, padding: 10, thumbHeight: 124, maxLines: 2 };
const narrowThumb = { rankdir: 'TB', ranksep: 48, nodesep: 28, edgesep: 34, marginx: 16, marginy: 20,
  minWidth: 192, maxWidth: 228, minHeight: 122, charWidth: 7.4, inset: 66, branchInset: 44, lineHeight: 16, padding: 10, thumbHeight: 96, maxLines: 2 };

function wrappedLines(title, columns) {
  let rows = 1, used = 0;
  for (const word of title.split(/\s+/)) {
    if (used && used + 1 + word.length > columns) { rows++; used = 0; }
    const length = used + Number(used > 0) + word.length;
    rows += Math.max(0, Math.ceil(length / columns) - 1);
    used = length ? (length - 1) % columns + 1 : 0;
  }
  return rows;
}

function nodeBox({frame, alternateTitle, mainIndex}, view) {
  const titles = alternateTitle ? [frame.title, alternateTitle] : [frame.title];
  const isBranch = view.thumbHeight > 0 && mainIndex === undefined;
  const inset = view.inset + (isBranch ? (view.branchInset || 0) : 0);
  const titleWidth = Math.ceil(Math.max(...titles.map(title => title.length)) * view.charWidth);
  const noteWidth = frame.status === 'verified' ? 0 : 80;
  const width = Math.min(view.maxWidth, Math.max(view.minWidth, inset + Math.max(titleWidth, noteWidth)));
  const columns = Math.max(1, Math.floor((width - inset) / view.charWidth));
  const rawRows = Math.max(...titles.map(title => wrappedLines(title, columns)));
  const rows = Math.min(view.maxLines || 2, rawRows);
  const thumb = view.thumbHeight || 0;
  return {width, height: Math.max(view.minHeight, thumb + rows * view.lineHeight + view.padding + (noteWidth ? 16 : 0))};
}

function arrange(model, view) {
  const {rankdir, ranksep, nodesep, edgesep, marginx, marginy} = view;
  const graph = new Graph().setGraph({rankdir, ranksep, nodesep, edgesep, marginx, marginy, align: 'UR'});
  model.nodes.forEach((node, i) => graph.setNode(String(i), nodeBox(node, view)));
  for (const edge of model.edges) graph.setEdge(String(edge.from), String(edge.to), {weight: edge.main ? 2 : 1});
  layout(graph);
  const thumbHeight = view.thumbHeight || 0;
  const nodes = model.nodes.map((_, i) => ({ ...graph.node(String(i)), thumbHeight }));
  const edges = model.edges.map(e => graph.edge(String(e.from), String(e.to)).points);
  const vertical = rankdir === 'TB', axis = vertical ? 'x' : 'y', extent = vertical ? 'width' : 'height';
  const margin = vertical ? marginx : marginy;
  const branch = model.edges.flatMap((e, i) => e.branch && !e.main ? edges[i] : []);
  const main = nodes.filter((_, i) => model.nodes[i].mainIndex !== undefined);
  const average = list => list.reduce((sum, p) => sum + p[axis], 0) / list.length;
  const flip = branch.length && main.length && average(branch) < average(main);
  // A shortcut can run outside every card. Include its bends in the canvas bounds.
  const points = [...nodes, ...edges.flat()];
  let min = Infinity, max = -Infinity;
  for (const p of points) {
    if (flip) p[axis] = -p[axis];
    const half = (p[extent] || 0) / 2;
    min = Math.min(min, p[axis] - half);
    max = Math.max(max, p[axis] + half);
  }
  for (const p of points) p[axis] += margin - min;
  return {width: graph.graph().width, height: graph.graph().height, [extent]: max - min + 2 * margin, nodes, edges};
}

function pointToSegmentDistance(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (!lenSq) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function cubicPoint(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return {
    x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
    y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
  };
}

function hitsObstacle(sampleFn, from, to, obstacles) {
  if (!obstacles?.length) return false;
  for (let i = 1; i < 16; i++) {
    const p = sampleFn(i / 16);
    for (const box of obstacles) {
      if (!box || box === from || box === to) continue;
      if (p.x > box.x - box.width / 2 + 4 && p.x < box.x + box.width / 2 - 4 &&
          p.y > box.y - box.height / 2 + 4 && p.y < box.y + box.height / 2 - 4) {
        return true;
      }
    }
  }
  return false;
}

function dagreRoutedDetour(points, from, to) {
  if (!points || points.length < 4) return false;
  for (let i = 1; i < points.length - 1; i++) {
    if (pointToSegmentDistance(points[i], from, to) > 36) return true;
  }
  return false;
}

function portAnchorY(box) {
  if (box && box.thumbHeight > 0 && box.height > box.thumbHeight) {
    return box.y - box.height / 2 + box.thumbHeight / 2;
  }
  return box.y;
}

export function computeEdgePorts(edges = [], nodes = [], vertical = false) {
  const out = edges.map(() => ({ outOffset: 0, inOffset: 0, fanOut: 1, fanIn: 1 }));
  const outGroups = new Map();
  const inGroups = new Map();
  edges.forEach((edge, i) => {
    if (!edge || !nodes[edge.from] || !nodes[edge.to]) return;
    if (!outGroups.has(edge.from)) outGroups.set(edge.from, []);
    outGroups.get(edge.from).push(i);
    if (!inGroups.has(edge.to)) inGroups.set(edge.to, []);
    inGroups.get(edge.to).push(i);
  });
  const assignOffsets = (groups, isOut) => {
    for (const [nodeIdx, list] of groups) {
      const box = nodes[nodeIdx];
      if (!box) continue;
      list.sort((a, b) => {
        const oppA = nodes[isOut ? edges[a].to : edges[a].from];
        const oppB = nodes[isOut ? edges[b].to : edges[b].from];
        const coordA = vertical ? oppA.x : portAnchorY(oppA);
        const coordB = vertical ? oppB.x : portAnchorY(oppB);
        return coordA - coordB || a - b;
      });
      const count = list.length;
      const maxHalf = vertical
        ? Math.min(44, (box.width * 0.44) / 2)
        : box.thumbHeight > 0
          ? Math.min(36, (box.thumbHeight * 0.62) / 2)
          : Math.min(36, (box.height * 0.42) / 2);
      const totalSpan = count > 1 ? Math.min(maxHalf * 2, (count - 1) * 18) : 0;
      const half = totalSpan / 2;
      list.forEach((edgeIdx, k) => {
        const offset = count > 1 ? Math.round((-half + (k / (count - 1)) * totalSpan) * 10) / 10 : 0;
        if (isOut) {
          out[edgeIdx].outOffset = offset;
          out[edgeIdx].fanOut = count;
        } else {
          out[edgeIdx].inOffset = offset;
          out[edgeIdx].fanIn = count;
        }
      });
    }
  };
  assignOffsets(outGroups, true);
  assignOffsets(inGroups, false);
  return out;
}

export function smoothEdge(points, from, to, vertical = false, obstacles = null, portOpts = null) {
  if (!from || !to) {
    return { d: routeLine(points), mid: routeMidpoint(points), start: points[0], end: points.at(-1) };
  }
  const r = n => Math.round(n * 10) / 10;
  const outOffset = portOpts?.outOffset || 0;
  const inOffset = portOpts?.inOffset || 0;
  const fanOut = portOpts?.fanOut || 1;
  const fallbackRoute = (anchorStart = null, anchorEnd = null) => {
    let pts = points;
    if (!vertical && anchorStart && anchorEnd && anchorEnd.x > anchorStart.x + 8 && points?.length >= 3) {
      const interior = points.slice(1, -1).filter(p =>
        !(p.x > from.x - from.width / 2 - 2 && p.x < from.x + from.width / 2 + 2 && p.y > from.y - from.height / 2 - 2 && p.y < from.y + from.height / 2 + 2) &&
        !(p.x > to.x - to.width / 2 - 2 && p.x < to.x + to.width / 2 + 2 && p.y > to.y - to.height / 2 - 2 && p.y < to.y + to.height / 2 + 2)
      );
      if (interior.length) {
        const direct = [anchorStart, ...interior, anchorEnd].map(p => ({ x: r(p.x), y: r(p.y) }));
        if (!hitsObstacle(t => sampleRouteLine(direct, t), from, to, obstacles)) {
          pts = direct;
        } else {
          const outGap = Math.min(32, Math.max(16, (interior[0].x - anchorStart.x) * 0.45));
          const inGap = Math.min(32, Math.max(16, (anchorEnd.x - interior.at(-1).x) * 0.45));
          const shouldered = [
            anchorStart,
            { x: anchorStart.x + outGap, y: interior[0].y },
            ...interior,
            { x: anchorEnd.x - inGap, y: interior.at(-1).y },
            anchorEnd
          ].map(p => ({ x: r(p.x), y: r(p.y) }));
          pts = !hitsObstacle(t => sampleRouteLine(shouldered, t), from, to, obstacles) ? shouldered : direct;
        }
      }
    }
    return {
      d: routeLine(pts),
      mid: routeMidpoint(pts),
      start: pts[0],
      end: pts.at(-1),
      sample: t => sampleRouteLine(pts, t)
    };
  };
  const finish = (geom, sampleFn, checkDetour = false, anchorStart = null, anchorEnd = null) => {
    if (points?.length >= 3 && (hitsObstacle(sampleFn, from, to, obstacles) || (checkDetour && dagreRoutedDetour(points, from, to)))) {
      return fallbackRoute(anchorStart, anchorEnd);
    }
    geom.sample = sampleFn;
    return geom;
  };
  const cubic = (p0, p1, p2, p3, customMid = null, checkDetour = false) => finish({
    d: `M${r(p0.x)},${r(p0.y)} C${r(p1.x)},${r(p1.y)} ${r(p2.x)},${r(p2.y)} ${r(p3.x)},${r(p3.y)}`,
    mid: customMid || {
      x: r(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
      y: r(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y)
    },
    start: { x: r(p0.x), y: r(p0.y) },
    end: { x: r(p3.x), y: r(p3.y) }
  }, t => cubicPoint(p0, p1, p2, p3, t), checkDetour, p0, p3);

  if (vertical) {
    const p0 = { x: from.x + outOffset, y: from.y + from.height / 2 };
    const p3 = { x: to.x + inOffset, y: to.y - to.height / 2 };
    const midY = (p0.y + p3.y) / 2;
    return cubic(p0, { x: p0.x, y: midY }, { x: p3.x, y: midY }, p3, null, Math.abs(p3.x - p0.x) < 10);
  }

  const p0 = { x: from.x + from.width / 2, y: portAnchorY(from) + outOffset };
  const p3 = { x: to.x - to.width / 2, y: portAnchorY(to) + inOffset };
  const dy = p3.y - p0.y;
  const dx = p3.x - p0.x;

  // Same horizontal lane: clean straight connector (unless Dagre routed a shortcut around intermediate cards)
  if (Math.abs(dy) < 10 && dx > 0) {
    return finish({
      d: `M${r(p0.x)},${r(p0.y)} L${r(p3.x)},${r(p3.y)}`,
      mid: { x: r((p0.x + p3.x) / 2), y: r((p0.y + p3.y) / 2) - 14 },
      start: { x: r(p0.x), y: r(p0.y) },
      end: { x: r(p3.x), y: r(p3.y) }
    }, t => ({ x: p0.x + (p3.x - p0.x) * t, y: p0.y + (p3.y - p0.y) * t }), true, p0, p3);
  }

  // Forward multi-branch LR flow: smooth horizontal-tangent cubic bezier (React Flow / FigJam style)
  if (dx > 8) {
    const cx = Math.max(36, Math.min(dx * 0.48, 148));
    const p1 = { x: p0.x + cx, y: p0.y };
    const p2 = { x: p3.x - cx, y: p3.y };
    const rawMid = cubicPoint(p0, p1, p2, p3, fanOut > 2 ? 0.62 : 0.5);
    return cubic(p0, p1, p2, p3, { x: r(rawMid.x), y: r(rawMid.y) }, false);
  }

  // Same-column / backward vertical transition: exit bottom/top cleanly into top/bottom
  if (to.y >= from.y) {
    const s = { x: from.x + outOffset, y: from.y + from.height / 2 };
    const e = { x: to.x + inOffset, y: to.y - to.height / 2 };
    const midY = (s.y + e.y) / 2;
    return cubic(s, { x: s.x, y: midY }, { x: e.x, y: midY }, e, null, true);
  }
  const s = { x: from.x + outOffset, y: from.y - from.height / 2 };
  const e = { x: to.x + inOffset, y: to.y + to.height / 2 };
  const midY = (s.y + e.y) / 2;
  return cubic(s, { x: s.x, y: midY }, { x: e.x, y: midY }, e, null, true);
}

export function routeLine(points) {
  const pair = p => p.x + ',' + p.y;
  let d = 'M' + pair(points[0]);
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], next = points[i + 1];
    d += ' Q' + pair(p) + ' ' + pair({x: (p.x + next.x) / 2, y: (p.y + next.y) / 2});
  }
  return d + ' L' + pair(points.at(-1));
}

export function routeMidpoint(points) {
  if (!points || !points.length) return { x: 0, y: 0 };
  if (points.length === 1) return points[0];
  let total = 0;
  const segments = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segments.push({ a, b, len });
    total += len;
  }
  let target = total / 2;
  for (const seg of segments) {
    if (target <= seg.len || seg === segments.at(-1)) {
      const t = seg.len ? Math.max(0, Math.min(1, target / seg.len)) : 0.5;
      return { x: Math.round(seg.a.x + (seg.b.x - seg.a.x) * t), y: Math.round(seg.a.y + (seg.b.y - seg.a.y) * t) };
    }
    target -= seg.len;
  }
  return points[Math.floor(points.length / 2)];
}

export function graphLayouts(model, options = {}) {
  const useThumbs = Boolean(options?.thumbnails);
  return {
    wide: arrange(model, useThumbs ? wideThumb : wide),
    narrow: arrange(model, useThumbs ? narrowThumb : narrow),
    compact: arrange(model, compact)
  };
}

export function canonicalPageUrl(rawUrl, fallbackPath = '') {
  const input = (typeof rawUrl === 'string' && rawUrl.trim()) ? rawUrl.trim()
    : (typeof fallbackPath === 'string' && fallbackPath.trim()) ? fallbackPath.trim()
    : '';
  if (!input) return '';
  try {
    const parsed = new URL(input, 'http://atlas.local/');
    let pathname = parsed.pathname || '/';
    if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
    return pathname + parsed.search;
  } catch {
    return '';
  }
}

function flowHealthStatus(flow) {
  const scenarios = flow?.scenarios || [];
  if (scenarios.some(s => s.status === 'mismatch')) return 'mismatch';
  if (scenarios.length && scenarios.every(s => s.status === 'verified')) return 'verified';
  return 'unverified';
}

function findNodeIndexByStep(graph, stepId) {
  if (!stepId || !graph?.nodes?.length) return -1;
  return graph.nodes.findIndex(point => point.frame?.id === stepId);
}

export function atlasGraph(flows = []) {
  const validFlows = (flows || []).filter(flow => Array.isArray(flow?.scenarios) && flow.scenarios.length > 0);
  const clusters = validFlows.map(flow => {
    const main = flow.scenarios.find(s => s.id === 'main') || flow.scenarios[0];
    const graph = flowGraphAll(main, flow.scenarios);
    const startUrl = canonicalPageUrl(main.frames?.[0]?.pageUrl, flow.path);
    return {
      id: flow.id,
      flow,
      main,
      graph,
      status: flowHealthStatus(flow),
      startUrl
    };
  });
  const byId = new Map(clusters.map(cluster => [cluster.id, cluster]));
  const byStartUrl = new Map();
  for (const cluster of clusters) {
    if (!cluster.startUrl) continue;
    if (!byStartUrl.has(cluster.startUrl)) byStartUrl.set(cluster.startUrl, []);
    byStartUrl.get(cluster.startUrl).push(cluster);
  }
  const links = [];
  const seen = new Set();
  const seenFlowEntry = new Set();
  const pushLink = link => {
    const key = `${link.fromFlow}::${link.fromNodeIdx}::${link.toFlow}::${link.toNodeIdx}`;
    if (seen.has(key)) return;
    seen.add(key);
    seenFlowEntry.add(`${link.fromFlow}::${link.toFlow}::${link.toNodeIdx}`);
    links.push(link);
  };

  for (const cluster of clusters) {
    for (const link of cluster.flow.links || []) {
      const targetCluster = byId.get(link.to);
      if (!targetCluster || targetCluster.id === cluster.id) continue;
      const explicitFrom = findNodeIndexByStep(cluster.graph, link.fromStep);
      const fromNodeIdx = explicitFrom >= 0 ? explicitFrom : Math.max(0, (cluster.main.frames?.length || 1) - 1);
      const explicitTo = findNodeIndexByStep(targetCluster.graph, link.toStep);
      const toNodeIdx = explicitTo >= 0 ? explicitTo : 0;
      pushLink({
        fromFlow: cluster.id,
        fromNodeIdx,
        toFlow: targetCluster.id,
        toNodeIdx,
        label: link.label || '',
        kind: 'explicit'
      });
    }
  }

  for (const cluster of clusters) {
    for (let nodeIdx = 0; nodeIdx < cluster.graph.nodes.length; nodeIdx++) {
      const point = cluster.graph.nodes[nodeIdx];
      const nodeUrl = canonicalPageUrl(point.frame?.pageUrl, '');
      if (!nodeUrl || nodeUrl === cluster.startUrl) continue;
      for (const targetCluster of byStartUrl.get(nodeUrl) || []) {
        if (targetCluster.id === cluster.id) continue;
        if (seenFlowEntry.has(`${cluster.id}::${targetCluster.id}::0`)) continue;
        pushLink({
          fromFlow: cluster.id,
          fromNodeIdx: nodeIdx,
          toFlow: targetCluster.id,
          toNodeIdx: 0,
          label: nodeUrl,
          kind: 'url'
        });
      }
    }
  }

  return { clusters, links };
}

function clamp(value, lo, hi) {
  return lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, value));
}

function pointInBox(p, box, pad = 0) {
  return p.x > box.x - pad && p.x < box.x + box.width + pad &&
    p.y > box.y - pad && p.y < box.y + box.height + pad;
}

function hitsClusterObstacle(sampleFn, fromCluster, toCluster, allClusters, steps = 32) {
  for (let i = 1; i < steps; i++) {
    const p = sampleFn(i / steps);
    for (const c of allClusters) {
      if (c === fromCluster || c === toCluster) {
        if (i >= 2 && i <= steps - 2 && pointInBox(p, c, -2)) return true;
      } else if (pointInBox(p, c, 10)) {
        return true;
      }
    }
  }
  return false;
}

function midHitsCluster(mid, allClusters, pad = 16) {
  if (!mid || pad < 0) return false;
  return allClusters.some(c => pointInBox(mid, c, pad));
}

function quadPoint(a, c, b, t) {
  const u = 1 - t;
  return {
    x: u * u * a.x + 2 * u * t * c.x + t * t * b.x,
    y: u * u * a.y + 2 * u * t * c.y + t * t * b.y
  };
}

function sampleRouteLine(pts, t) {
  if (!pts.length) return { x: 0, y: 0 };
  if (pts.length === 1) return pts[0];
  const segs = [];
  let cur = pts[0];
  for (let i = 1; i < pts.length - 1; i++) {
    const c = pts[i], next = pts[i + 1];
    const end = { x: (c.x + next.x) / 2, y: (c.y + next.y) / 2 };
    let len = 0;
    let prev = cur;
    for (let k = 1; k <= 8; k++) {
      const p = quadPoint(cur, c, end, k / 8);
      len += Math.hypot(p.x - prev.x, p.y - prev.y);
      prev = p;
    }
    segs.push({ kind: 'quad', a: cur, c, b: end, len });
    cur = end;
  }
  const last = pts.at(-1);
  segs.push({ kind: 'line', a: cur, b: last, len: Math.hypot(last.x - cur.x, last.y - cur.y) });
  const total = segs.reduce((sum, s) => sum + s.len, 0);
  let target = total * t;
  for (const s of segs) {
    if (target <= s.len || s === segs.at(-1)) {
      const k = s.len ? Math.max(0, Math.min(1, target / s.len)) : 0;
      return s.kind === 'quad'
        ? quadPoint(s.a, s.c, s.b, k)
        : { x: s.a.x + (s.b.x - s.a.x) * k, y: s.a.y + (s.b.y - s.a.y) * k };
    }
    target -= s.len;
  }
  return last;
}

function chooseClusterSides(fromCluster, toCluster, vertical) {
  const fromCx = fromCluster.x + fromCluster.width / 2;
  const fromCy = fromCluster.y + fromCluster.height / 2;
  const toCx = toCluster.x + toCluster.width / 2;
  const toCy = toCluster.y + toCluster.height / 2;
  if (!vertical) {
    if (toCluster.x >= fromCluster.x + fromCluster.width - 8) return ['right', 'left'];
    if (fromCluster.x >= toCluster.x + toCluster.width - 8) return ['left', 'right'];
    return toCy >= fromCy ? ['bottom', 'top'] : ['top', 'bottom'];
  }
  if (toCluster.y >= fromCluster.y + fromCluster.height - 8) return ['bottom', 'top'];
  if (fromCluster.y >= toCluster.y + toCluster.height - 8) return ['top', 'bottom'];
  return toCx >= fromCx ? ['right', 'left'] : ['left', 'right'];
}

function sideNormal(side) {
  if (side === 'left') return { x: -1, y: 0 };
  if (side === 'right') return { x: 1, y: 0 };
  if (side === 'top') return { x: 0, y: -1 };
  return { x: 0, y: 1 };
}

function assignClusterPorts(links, clusterById, vertical) {
  const meta = links.map((link, idx) => {
    const fromCluster = clusterById.get(link.fromFlow);
    const toCluster = clusterById.get(link.toFlow);
    const fromBox = fromCluster?.nodes[link.fromNodeIdx];
    const toBox = toCluster?.nodes[link.toNodeIdx];
    if (!fromCluster || !toCluster || !fromBox || !toBox) return null;
    const [fromSide, toSide] = chooseClusterSides(fromCluster, toCluster, vertical);
    return { idx, link, fromCluster, toCluster, fromBox, toBox, fromSide, toSide };
  }).filter(Boolean);

  const assignSide = (isSource) => {
    const groups = new Map();
    for (const item of meta) {
      const flowId = isSource ? item.link.fromFlow : item.link.toFlow;
      const side = isSource ? item.fromSide : item.toSide;
      const key = `${flowId}::${side}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    }
    for (const group of groups.values()) {
      const first = group[0];
      const c = isSource ? first.fromCluster : first.toCluster;
      const side = isSource ? first.fromSide : first.toSide;
      const horiz = side === 'left' || side === 'right';
      const lo = horiz ? c.y + c.headerHeight + 22 : c.x + 28;
      const hi = horiz ? c.y + c.height - 22 : c.x + c.width - 28;
      group.sort((a, b) => {
        const oppA = isSource ? a.toCluster : a.fromCluster;
        const oppB = isSource ? b.toCluster : b.fromCluster;
        const cA = horiz ? oppA.y + oppA.height / 2 : oppA.x + oppA.width / 2;
        const cB = horiz ? oppB.y + oppB.height / 2 : oppB.x + oppB.width / 2;
        return cA - cB || a.idx - b.idx;
      });
      const desired = group.map(item => {
        const box = isSource ? item.fromBox : item.toBox;
        return clamp(horiz ? box.y : box.x, lo, hi);
      });
      let coords;
      if (group.length === 1) {
        coords = desired;
      } else {
        const avg = desired.reduce((s, v) => s + v, 0) / desired.length;
        const step = Math.min(44, Math.max(0, hi - lo) / (group.length - 1));
        const half = (step * (group.length - 1)) / 2;
        const center = clamp(avg, lo + half, hi - half);
        coords = group.map((_, i) => center - half + i * step);
      }
      group.forEach((item, i) => {
        const coord = Math.round(coords[i] * 10) / 10;
        const pt = side === 'left' ? { x: c.x, y: coord }
          : side === 'right' ? { x: c.x + c.width, y: coord }
            : side === 'top' ? { x: coord, y: c.y }
              : { x: coord, y: c.y + c.height };
        if (isSource) item.p0 = pt;
        else item.p3 = pt;
      });
    }
  };

  assignSide(true);
  assignSide(false);
  return meta;
}

function routeLength(pts) {
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  return total;
}

function clearCoordSpan(coord, spanLo, spanHi, clusters, axis) {
  let out = coord;
  const lo = Math.min(spanLo, spanHi);
  const hi = Math.max(spanLo, spanHi);
  for (let pass = 0; pass < clusters.length; pass++) {
    let moved = false;
    for (const c of clusters) {
      const crossLo = axis === 'x' ? c.y : c.x;
      const crossHi = axis === 'x' ? c.y + c.height : c.x + c.width;
      if (crossHi < lo - 12 || crossLo > hi + 12) continue;
      const cLo = axis === 'x' ? c.x : c.y;
      const cHi = axis === 'x' ? c.x + c.width : c.y + c.height;
      if (out > cLo - 16 && out < cHi + 16) {
        const leftOpt = cLo - 24;
        const rightOpt = cHi + 24;
        out = Math.abs(out - leftOpt) <= Math.abs(rightOpt - out) ? leftOpt : rightOpt;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return out;
}

function crossEdge(item, allClusters, routedClusterEdges) {
  const r = n => Math.round(n * 10) / 10;
  const { link, fromCluster, toCluster, fromSide, toSide, p0, p3 } = item;
  const n0 = sideNormal(fromSide);
  const n3 = sideNormal(toSide);
  const bothHoriz = (fromSide === 'left' || fromSide === 'right') && (toSide === 'left' || toSide === 'right');
  const bothVert = (fromSide === 'top' || fromSide === 'bottom') && (toSide === 'top' || toSide === 'bottom');
  const span = bothHoriz
    ? Math.max(44, Math.min(Math.abs(p3.x - p0.x) * 0.5, 180))
    : bothVert
      ? Math.max(36, Math.min(Math.abs(p3.y - p0.y) * 0.5, 140))
      : Math.max(40, Math.min(Math.hypot(p3.x - p0.x, p3.y - p0.y) * 0.4, 140));
  const p1 = { x: p0.x + n0.x * span, y: p0.y + n0.y * span };
  const p2 = { x: p3.x + n3.x * span, y: p3.y + n3.y * span };
  const isClear = (sampleFn, mid, pillPad = 12) =>
    !hitsClusterObstacle(sampleFn, fromCluster, toCluster, allClusters, 32) &&
    !midHitsCluster(mid, allClusters, pillPad);

  const directMid = {
    x: r(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
    y: r(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y)
  };
  if (isClear(t => cubicPoint(p0, p1, p2, p3, t), directMid, 12)) {
    return {
      d: `M${r(p0.x)},${r(p0.y)} C${r(p1.x)},${r(p1.y)} ${r(p2.x)},${r(p2.y)} ${r(p3.x)},${r(p3.y)}`,
      mid: directMid,
      start: { x: r(p0.x), y: r(p0.y) },
      end: { x: r(p3.x), y: r(p3.y) },
      points: [p0, p1, p2, p3],
      sample: t => cubicPoint(p0, p1, p2, p3, t)
    };
  }

  const dagrePts = routedClusterEdges?.get(`${link.fromFlow}::${link.toFlow}`);
  if (dagrePts?.length >= 3) {
    const interior = dagrePts.filter(p => !pointInBox(p, fromCluster, -1) && !pointInBox(p, toCluster, -1));
    if (interior.length) {
      const pts = [p0, ...interior, p3].map(p => ({ x: r(p.x), y: r(p.y) }));
      const mid = routeMidpoint(pts);
      if (isClear(t => sampleRouteLine(pts, t), mid, 12)) {
        return { d: routeLine(pts), mid, start: pts[0], end: pts.at(-1), points: pts, sample: t => sampleRouteLine(pts, t) };
      }
    }
  }

  const bandMinX = Math.min(p0.x, p3.x) - 24;
  const bandMaxX = Math.max(p0.x, p3.x) + 24;
  const bandMinY = Math.min(p0.y, p3.y) - 24;
  const bandMaxY = Math.max(p0.y, p3.y) + 24;
  const blockers = allClusters.filter(c =>
    c.x < bandMaxX && c.x + c.width > bandMinX && c.y < bandMaxY && c.y + c.height > bandMinY
  );
  const boxList = blockers.length ? blockers : [fromCluster, toCluster];
  const bMinX = Math.min(...boxList.map(c => c.x));
  const bMinY = Math.min(...boxList.map(c => c.y));
  const bMaxX = Math.max(...boxList.map(c => c.x + c.width));
  const bMaxY = Math.max(...boxList.map(c => c.y + c.height));
  const allMinX = Math.min(...allClusters.map(c => c.x));
  const allMinY = Math.min(...allClusters.map(c => c.y));
  const allMaxX = Math.max(...allClusters.map(c => c.x + c.width));
  const allMaxY = Math.max(...allClusters.map(c => c.y + c.height));
  const otherClusters = allClusters.filter(c => c !== fromCluster && c !== toCluster);
  const out0 = { x: p0.x + n0.x * 28, y: p0.y + n0.y * 28 };
  const in3 = { x: p3.x + n3.x * 28, y: p3.y + n3.y * 28 };

  const candidates = [];
  if (fromSide === 'left' || fromSide === 'right' || toSide === 'left' || toSide === 'right') {
    for (const cx of [p0.x + n0.x * 52, p0.x + n0.x * 82, p3.x + n3.x * 52, (p0.x + p3.x) / 2, bMinX - 36, bMaxX + 36]) {
      candidates.push([p0, { x: cx, y: p0.y }, { x: cx, y: p3.y }, p3]);
    }
    for (const clearY of [bMinY - 32, bMaxY + 32, allMinY - 32, allMaxY + 32]) {
      const outX = clearCoordSpan(out0.x, out0.y, clearY, otherClusters, 'x');
      const inX = clearCoordSpan(in3.x, in3.y, clearY, otherClusters, 'x');
      candidates.push([p0, out0, { x: outX, y: clearY }, { x: inX, y: clearY }, in3, p3]);
    }
  } else {
    for (const cy of [p0.y + n0.y * 38, p3.y + n3.y * 38, (p0.y + p3.y) / 2, bMinY - 28, bMaxY + 28]) {
      candidates.push([p0, { x: p0.x, y: cy }, { x: p3.x, y: cy }, p3]);
    }
    for (const clearX of [bMinX - 32, bMaxX + 32, allMinX - 32, allMaxX + 32]) {
      const outY = clearCoordSpan(out0.y, out0.x, clearX, otherClusters, 'y');
      const inY = clearCoordSpan(in3.y, in3.x, clearX, otherClusters, 'y');
      candidates.push([p0, out0, { x: clearX, y: outY }, { x: clearX, y: inY }, in3, p3]);
    }
  }

  const evaluated = candidates.map(raw => {
    const pts = raw.map(p => ({ x: r(p.x), y: r(p.y) }));
    const mid = routeMidpoint(pts);
    return { pts, mid, len: routeLength(pts) };
  }).sort((a, b) => a.len - b.len);

  const chosen =
    evaluated.find(c => isClear(t => sampleRouteLine(c.pts, t), c.mid, 12)) ||
    evaluated.find(c => isClear(t => sampleRouteLine(c.pts, t), c.mid, -1)) ||
    evaluated.at(-1);
  return { d: routeLine(chosen.pts), mid: chosen.mid, start: chosen.pts[0], end: chosen.pts.at(-1), points: chosen.pts, sample: t => sampleRouteLine(chosen.pts, t) };
}

function buildCrossLinks(links, clusters, clusterById, vertical, routedClusterEdges) {
  return assignClusterPorts(links, clusterById, vertical).map(item => ({
    ...item.link,
    geom: crossEdge(item, clusters, routedClusterEdges)
  }));
}

function arrangeAtlas(atlas, view) {
  const vertical = view.rankdir === 'TB';
  const headerHeight = vertical ? 44 : 50;
  const padX = vertical ? 16 : 20;
  const padTop = 10;
  const padBottom = vertical ? 16 : 18;
  const margin = vertical ? 16 : 24;
  const prepared = atlas.clusters.map(cluster => {
    const inner = arrange(cluster.graph, view);
    const width = inner.width + padX * 2;
    const height = headerHeight + padTop + inner.height + padBottom;
    const hasBranches = cluster.graph.nodes.some(n => n.mainIndex === undefined);
    let compactMeta = null;
    if (hasBranches) {
      const mainMap = new Map();
      const mainNodes = [];
      cluster.graph.nodes.forEach((n, ni) => {
        if (n.mainIndex !== undefined) {
          mainMap.set(ni, mainNodes.length);
          mainNodes.push(n);
        }
      });
      const mainEdges = [];
      const edgeToCompact = new Map();
      cluster.graph.edges.forEach((e, ei) => {
        if (e.main && mainMap.has(e.from) && mainMap.has(e.to)) {
          edgeToCompact.set(ei, mainEdges.length);
          mainEdges.push({ ...e, from: mainMap.get(e.from), to: mainMap.get(e.to) });
        }
      });
      if (mainNodes.length) {
        const compactInner = arrange({ nodes: mainNodes, edges: mainEdges }, view);
        const collapsedWidth = Math.min(width, Math.max(compactInner.width + padX * 2, vertical ? 228 : 340));
        const collapsedHeight = Math.min(height, headerHeight + padTop + compactInner.height + padBottom);
        compactMeta = { mainMap, edgeToCompact, compactInner, collapsedWidth, collapsedHeight };
      }
    }
    return {
      cluster,
      inner,
      width,
      height,
      compactMeta
    };
  });
  if (!prepared.length) return { width: 320, height: 180, clusters: [], links: [] };

  const positioned = new Map();
  const routedClusterEdges = new Map();
  if (atlas.links.length > 0) {
    const hasLabeledLinks = atlas.links.some(l => l.label);
    const cg = new Graph().setGraph({
      rankdir: vertical ? 'TB' : 'LR',
      ranksep: vertical ? 64 : (hasLabeledLinks ? 148 : 124),
      nodesep: vertical ? 32 : 48,
      edgesep: vertical ? 20 : 32,
      marginx: margin,
      marginy: margin
    });
    for (const item of prepared) cg.setNode(item.cluster.id, { width: item.width, height: item.height });
    const adj = new Map();
    const added = new Set();
    for (const link of atlas.links) {
      if (link.fromFlow === link.toFlow) continue;
      const key = `${link.fromFlow}::${link.toFlow}`;
      if (added.has(key) || isReachable(adj, link.toFlow, link.fromFlow)) continue;
      added.add(key);
      if (!adj.has(link.fromFlow)) adj.set(link.fromFlow, new Set());
      adj.get(link.fromFlow).add(link.toFlow);
      cg.setEdge(link.fromFlow, link.toFlow, {});
    }
    layout(cg);
    for (const key of added) {
      const [fromFlow, toFlow] = key.split('::');
      const pts = cg.edge(fromFlow, toFlow)?.points;
      if (pts?.length) routedClusterEdges.set(key, pts.map(p => ({ x: p.x, y: p.y })));
    }
    for (const item of prepared) {
      const box = cg.node(item.cluster.id);
      positioned.set(item.cluster.id, {
        ...item,
        x: Math.round(box.x - item.width / 2),
        y: Math.round(box.y - item.height / 2)
      });
    }
  } else if (!vertical && prepared.length >= 2) {
    const gap = 36;
    const colWidths = [0, 0];
    prepared.forEach((item, idx) => { colWidths[idx % 2] = Math.max(colWidths[idx % 2], item.width); });
    let cursorY = margin;
    for (let i = 0; i < prepared.length; i += 2) {
      const left = prepared[i];
      const right = prepared[i + 1];
      const rowH = Math.max(left.height, right ? right.height : 0);
      positioned.set(left.cluster.id, {
        ...left,
        x: margin + Math.round((colWidths[0] - left.width) / 2),
        y: cursorY
      });
      if (right) {
        positioned.set(right.cluster.id, {
          ...right,
          x: margin + colWidths[0] + gap + Math.round((colWidths[1] - right.width) / 2),
          y: cursorY
        });
      }
      cursorY += rowH + gap;
    }
  } else {
    const maxW = Math.max(...prepared.map(item => item.width));
    const gap = vertical ? 24 : 36;
    let cursorY = margin;
    for (const item of prepared) {
      positioned.set(item.cluster.id, {
        ...item,
        x: margin + Math.round((maxW - item.width) / 2),
        y: cursorY
      });
      cursorY += item.height + gap;
    }
  }

  const clusters = prepared.map(item => {
    const pos = positioned.get(item.cluster.id);
    const innerX = pos.x + padX;
    const innerY = pos.y + headerHeight + padTop;
    return {
      id: item.cluster.id,
      x: pos.x,
      y: pos.y,
      width: pos.width,
      height: pos.height,
      headerHeight,
      nodes: item.inner.nodes.map(n => ({
        x: Math.round((n.x + innerX) * 10) / 10,
        y: Math.round((n.y + innerY) * 10) / 10,
        width: n.width,
        height: n.height,
        thumbHeight: n.thumbHeight || 0
      })),
      edges: item.inner.edges.map(pts => pts.map(p => ({
        x: Math.round((p.x + innerX) * 10) / 10,
        y: Math.round((p.y + innerY) * 10) / 10
      })))
    };
  });

  const clusterById = new Map(clusters.map(c => [c.id, c]));
  const rawLinks = buildCrossLinks(atlas.links, clusters, clusterById, vertical, routedClusterEdges);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of clusters) {
    minX = Math.min(minX, c.x);
    minY = Math.min(minY, c.y);
    maxX = Math.max(maxX, c.x + c.width);
    maxY = Math.max(maxY, c.y + c.height);
  }
  for (const pts of routedClusterEdges.values()) {
    for (const p of pts) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  for (const link of rawLinks) {
    for (const p of link.geom.points) {
      minX = Math.min(minX, p.x);
      minY = Math.min(minY, p.y);
      maxX = Math.max(maxX, p.x);
      maxY = Math.max(maxY, p.y);
    }
  }
  const shiftX = Math.round(margin - minX);
  const shiftY = Math.round(margin - minY);
  if (shiftX || shiftY) {
    for (const c of clusters) {
      c.x += shiftX;
      c.y += shiftY;
      for (const n of c.nodes) { n.x += shiftX; n.y += shiftY; }
      for (const pts of c.edges) for (const p of pts) { p.x += shiftX; p.y += shiftY; }
    }
    for (const pts of routedClusterEdges.values()) {
      for (const p of pts) { p.x += shiftX; p.y += shiftY; }
    }
  }
  const r10 = n => Math.round(n * 10) / 10;
  clusters.forEach((c, ci) => {
    const cm = prepared[ci].compactMeta;
    if (!cm) return;
    const { mainMap, edgeToCompact, compactInner, collapsedWidth, collapsedHeight } = cm;
    const colX = c.x + Math.round((c.width - collapsedWidth) / 2);
    const colY = c.y + Math.round((c.height - collapsedHeight) / 2);
    const colInnerX = colX + Math.round((collapsedWidth - compactInner.width) / 2);
    const colInnerY = colY + headerHeight + padTop;
    c.collapsed = {
      x: colX,
      y: colY,
      width: collapsedWidth,
      height: collapsedHeight,
      headerHeight,
      nodes: c.nodes.map((_, ni) => {
        if (!mainMap.has(ni)) return null;
        const n = compactInner.nodes[mainMap.get(ni)];
        return { x: r10(n.x + colInnerX), y: r10(n.y + colInnerY), width: n.width, height: n.height, thumbHeight: n.thumbHeight || 0 };
      }),
      edges: c.edges.map((_, ei) => {
        if (!edgeToCompact.has(ei)) return null;
        return compactInner.edges[edgeToCompact.get(ei)].map(p => ({ x: r10(p.x + colInnerX), y: r10(p.y + colInnerY) }));
      })
    };
  });
  const links = buildCrossLinks(atlas.links, clusters, clusterById, vertical, routedClusterEdges);

  return {
    width: Math.ceil(maxX - minX + margin * 2),
    height: Math.ceil(maxY - minY + margin * 2),
    clusters,
    links
  };
}

export function atlasLayouts(atlas, options = {}) {
  const useThumbs = Boolean(options?.thumbnails);
  return {
    wide: arrangeAtlas(atlas, useThumbs ? wideThumb : wide),
    narrow: arrangeAtlas(atlas, useThumbs ? narrowThumb : narrow),
    compact: arrangeAtlas(atlas, compact)
  };
}
