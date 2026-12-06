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

// Multi-branch graph sharing verified prefix/suffix checkpoints across all scenarios.
export function flowGraphAll(main, scenarios = []) {
  const frames = main.frames || [];
  const nodes = frames.map((frame, i) => ({ frame, mainIndex: i, tracks: { [main.id]: i } }));
  const edges = new Map();
  function connect(from, to, trackId, isMain) {
    const id = from + '-' + to;
    if (!edges.has(id)) edges.set(id, { from, to, tracks: new Set() });
    const edge = edges.get(id);
    edge.tracks.add(trackId);
    if (isMain) edge.main = true;
    else edge.branch = true;
  }
  for (let i = 1; i < frames.length; i++) connect(i - 1, i, main.id, true);
  for (const alt of scenarios) {
    if (!alt || alt === main) continue;
    const alternate = alt.frames || [];
    const limit = Math.min(frames.length, alternate.length);
    let prefix = 0, suffix = 0;
    while (prefix < limit && sharedState(frames[prefix], alternate[prefix])) prefix++;
    while (prefix + suffix < limit && sharedState(frames.at(-1 - suffix), alternate.at(-1 - suffix))) suffix++;
    let prevKey = -1;
    const route = alternate.map((frame, i) => {
      let key;
      if (i < prefix) key = i;
      else if (i >= alternate.length - suffix) key = frames.length - (alternate.length - i);
      else {
        const existing = prevKey >= 0 ? [...edges.values()].find(edge =>
          edge.from === prevKey && nodes[edge.to]?.mainIndex === undefined && sharedState(nodes[edge.to].frame, frame)
        )?.to : undefined;
        if (existing !== undefined) {
          key = existing;
        } else {
          key = nodes.length;
          nodes.push({ frame, branchId: alt.id, branchIndex: i, isEntry: i === prefix, tracks: {} });
        }
      }
      nodes[key].tracks[alt.id] = i;
      if (frame.title !== nodes[key].frame.title) nodes[key].alternateTitle = frame.title;
      prevKey = key;
      return key;
    });
    for (let i = 1; i < route.length; i++) connect(route[i - 1], route[i], alt.id, false);
    const originIndex = prefix ? prefix - 1 : frames.findIndex(f => f.id === alt.origin);
    if (!prefix && originIndex >= 0 && route.length && !alternate.some(f => f.id === alt.origin)) {
      connect(originIndex, route[0], alt.id, false);
    }
  }
  return {
    nodes,
    edges: [...edges.values()].map(e => ({ ...e, tracks: [...e.tracks] })),
    multi: true
  };
}

const wide = { rankdir: 'LR', ranksep: 82, nodesep: 80, edgesep: 72, marginx: 24, marginy: 28,
  minWidth: 112, maxWidth: 212, minHeight: 62, charWidth: 8.2, inset: 46, lineHeight: 19, padding: 24, thumbHeight: 0 };
const narrow = { rankdir: 'TB', ranksep: 38, nodesep: 34, edgesep: 40, marginx: 14, marginy: 20,
  minWidth: 104, maxWidth: 158, minHeight: 50, charWidth: 7.7, inset: 38, lineHeight: 17, padding: 18, thumbHeight: 0 };
const compact = { ...narrow, ranksep: 32, nodesep: 20, edgesep: 28, marginx: 8, marginy: 16,
  minWidth: 90, maxWidth: 116, inset: 34, thumbHeight: 0 };

const wideThumb = { rankdir: 'LR', ranksep: 132, nodesep: 84, edgesep: 76, marginx: 36, marginy: 36,
  minWidth: 232, maxWidth: 256, minHeight: 218, charWidth: 7.4, inset: 88, lineHeight: 17, padding: 26, thumbHeight: 164 };
const narrowThumb = { rankdir: 'TB', ranksep: 52, nodesep: 34, edgesep: 38, marginx: 16, marginy: 22,
  minWidth: 180, maxWidth: 212, minHeight: 156, charWidth: 7.4, inset: 74, lineHeight: 17, padding: 20, thumbHeight: 104 };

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

function nodeBox({frame, alternateTitle}, view) {
  const titles = alternateTitle ? [frame.title, alternateTitle] : [frame.title];
  const titleWidth = Math.ceil(Math.max(...titles.map(title => title.length)) * view.charWidth);
  const noteWidth = frame.status === 'verified' ? 0 : 80;
  const width = Math.min(view.maxWidth, Math.max(view.minWidth, view.inset + Math.max(titleWidth, noteWidth)));
  const columns = Math.max(1, Math.floor((width - view.inset) / view.charWidth));
  const rows = Math.max(...titles.map(title => wrappedLines(title, columns)));
  const thumb = view.thumbHeight || 0;
  return {width, height: Math.max(view.minHeight, thumb + rows * view.lineHeight + view.padding + (noteWidth ? 16 : 0))};
}

function arrange(model, view) {
  const {rankdir, ranksep, nodesep, edgesep, marginx, marginy} = view;
  const graph = new Graph().setGraph({rankdir, ranksep, nodesep, edgesep, marginx, marginy, align: 'UR'});
  model.nodes.forEach((node, i) => graph.setNode(String(i), nodeBox(node, view)));
  for (const edge of model.edges) graph.setEdge(String(edge.from), String(edge.to), {weight: edge.main ? 2 : 1});
  layout(graph);
  const nodes = model.nodes.map((_, i) => graph.node(String(i)));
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

export function smoothEdge(points, from, to, vertical = false, obstacles = null) {
  if (!from || !to) {
    return { d: routeLine(points), mid: routeMidpoint(points), start: points[0], end: points.at(-1) };
  }
  const r = n => Math.round(n * 10) / 10;
  const fallbackRoute = () => ({
    d: routeLine(points),
    mid: routeMidpoint(points),
    start: points[0],
    end: points.at(-1)
  });
  const finish = (geom, sampleFn) => {
    if (points?.length >= 3 && (hitsObstacle(sampleFn, from, to, obstacles) || dagreRoutedDetour(points, from, to))) {
      return fallbackRoute();
    }
    return geom;
  };
  const cubic = (p0, p1, p2, p3, customMid = null) => finish({
    d: `M${r(p0.x)},${r(p0.y)} C${r(p1.x)},${r(p1.y)} ${r(p2.x)},${r(p2.y)} ${r(p3.x)},${r(p3.y)}`,
    mid: customMid || {
      x: r(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
      y: r(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y)
    },
    start: p0,
    end: p3
  }, t => cubicPoint(p0, p1, p2, p3, t));

  if (vertical) {
    const p0 = { x: from.x, y: from.y + from.height / 2 };
    const p3 = { x: to.x, y: to.y - to.height / 2 };
    const midY = (p0.y + p3.y) / 2;
    return cubic(p0, { x: p0.x, y: midY }, { x: p3.x, y: midY }, p3);
  }

  const dy = to.y - from.y;
  const dx = to.x - from.x;

  // Same horizontal lane: clean straight connector (unless Dagre routed a shortcut around intermediate cards)
  if (Math.abs(dy) < 24 && dx > 0) {
    const p0 = { x: from.x + from.width / 2, y: from.y };
    const p3 = { x: to.x - to.width / 2, y: to.y };
    return finish({
      d: `M${r(p0.x)},${r(p0.y)} L${r(p3.x)},${r(p3.y)}`,
      mid: { x: r((p0.x + p3.x) / 2), y: r((p0.y + p3.y) / 2) - 14 },
      start: p0,
      end: p3
    }, t => ({ x: p0.x + (p3.x - p0.x) * t, y: p0.y + (p3.y - p0.y) * t }));
  }

  // Forking downward onto a branch lane: exit bottom -> enter left cleanly
  if (dy >= 24) {
    const x1 = from.x, y1 = from.y + from.height / 2;
    const x2 = to.x - to.width / 2, y2 = to.y;
    if (x2 > x1 + 14) {
      return cubic(
        { x: x1, y: y1 },
        { x: x1, y: y2 },
        { x: x1 + (x2 - x1) * 0.18, y: y2 },
        { x: x2, y: y2 },
        { x: r(x1), y: r(y1 + (y2 - y1) * 0.56) }
      );
    }
    const topEnd = { x: to.x, y: to.y - to.height / 2 };
    const midY = (y1 + topEnd.y) / 2;
    return cubic({ x: x1, y: y1 }, { x: x1, y: midY }, { x: topEnd.x, y: midY }, topEnd);
  }

  // Rejoining upward to main lane: exit right -> enter bottom cleanly
  if (dy <= -24) {
    const x1 = from.x + from.width / 2, y1 = from.y;
    const x2 = to.x, y2 = to.y + to.height / 2;
    if (x2 > x1 + 14) {
      return cubic(
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y1 - (y1 - y2) * 0.18 },
        { x: x2, y: y2 },
        { x: r(x2), y: r(y2 + (y1 - y2) * 0.56) }
      );
    }
  }

  // Fallback smooth horizontal S-curve
  const p0 = { x: from.x + from.width / 2, y: from.y };
  const p3 = { x: to.x - to.width / 2, y: to.y };
  const midX = (p0.x + p3.x) / 2;
  return cubic(p0, { x: midX, y: p0.y }, { x: midX, y: p3.y }, p3);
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
