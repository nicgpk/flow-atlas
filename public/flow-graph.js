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

function boxHeight(frame, narrow) {
  const columns = narrow ? 13 : 15;
  let rows = 1, used = 0;
  for (const word of frame.title.split(/\s+/)) {
    if (used && used + 1 + word.length > columns) { rows++; used = 0; }
    const length = used + Number(used > 0) + word.length;
    rows += Math.max(0, Math.ceil(length / columns) - 1);
    used = length ? (length - 1) % columns + 1 : 0;
  }
  const statusLabel = frame.status === 'verified' ? 0 : 16;
  return Math.max(narrow ? 48 : 58, rows * (narrow ? 17 : 19) + 16 + statusLabel);
}

function arrange(model, narrow) {
  const graph = new Graph().setGraph({rankdir: narrow ? 'TB' : 'LR', nodesep: narrow ? 18 : 28,
    ranksep: narrow ? 17 : 36, marginx: 8, marginy: 8});
  model.nodes.forEach(({frame}, i) => graph.setNode(String(i), {width: narrow ? 134 : 167, height: boxHeight(frame, narrow)}));
  for (const edge of model.edges) graph.setEdge(String(edge.from), String(edge.to), {weight: edge.main ? 2 : 1});
  layout(graph);
  const {width, height} = graph.graph();
  const nodes = model.nodes.map((_, i) => graph.node(String(i)));
  const edges = model.edges.map(e => graph.edge(String(e.from), String(e.to)).points);
  const axis = narrow ? 'x' : 'y';
  const branch = nodes.filter((_, i) => model.nodes[i].mainIndex === undefined);
  const main = nodes.filter((_, i) => model.nodes[i].mainIndex !== undefined);
  const average = list => list.reduce((sum, p) => sum + p[axis], 0) / list.length;
  if (branch.length && main.length && average(branch) < average(main)) {
    for (const point of [...nodes, ...edges.flat()]) point[axis] = (narrow ? width : height) - point[axis];
  }
  return {width, height, nodes, edges};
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
  return {wide: arrange(model, false), narrow: arrange(model, true)};
}
