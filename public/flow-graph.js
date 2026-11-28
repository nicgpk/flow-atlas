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

const wide = { rankdir: 'LR', ranksep: 66, nodesep: 80, edgesep: 72, marginx: 24, marginy: 28,
  minWidth: 104, maxWidth: 206, minHeight: 60, charWidth: 8.5, inset: 46, lineHeight: 19, padding: 22 };
const narrow = { rankdir: 'TB', ranksep: 34, nodesep: 34, edgesep: 40, marginx: 14, marginy: 20,
  minWidth: 100, maxWidth: 152, minHeight: 50, charWidth: 7.9, inset: 38, lineHeight: 17, padding: 18 };
const compact = { ...narrow, ranksep: 32, nodesep: 20, edgesep: 28, marginx: 8, marginy: 16,
  minWidth: 90, maxWidth: 116, inset: 34 };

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
  return {width, height: Math.max(view.minHeight, rows * view.lineHeight + view.padding + (noteWidth ? 16 : 0))};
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

export function routeLine(points) {
  const pair = p => p.x + ',' + p.y;
  let d = 'M' + pair(points[0]);
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i], next = points[i + 1];
    d += ' Q' + pair(p) + ' ' + pair({x: (p.x + next.x) / 2, y: (p.y + next.y) / 2});
  }
  return d + ' L' + pair(points.at(-1));
}

export function graphLayouts(model) {
  return {wide: arrange(model, wide), narrow: arrange(model, narrow), compact: arrange(model, compact)};
}
