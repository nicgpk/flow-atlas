import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [modulePath, output, ...projects] = process.argv.slice(2);
if (!projects.length) throw Error('Usage: node generate.mjs <dagre.esm.js> <output.html> <captured project> [...]');
const { Graph, layout } = await import(pathToFileURL(resolve(modulePath)).href);
const images = {};

function sameState(a, b) {
  return a && b && a.id === b.id && a.status === 'verified' && b.status === 'verified' &&
    JSON.stringify(a.facts) === JSON.stringify(b.facts) && JSON.stringify(a.checks) === JSON.stringify(b.checks);
}

function buildGraph(flow) {
  const paths = flow.scenarios;
  const main = paths.find(p => p.id === 'main') || paths[0];
  const nodes = new Map(), edges = new Map();
  for (const path of paths) {
    let prefix = 0, suffix = 0;
    if (path !== main) {
      const limit = Math.min(main.frames.length, path.frames.length);
      while (prefix < limit && sameState(main.frames[prefix], path.frames[prefix])) prefix++;
      while (prefix + suffix < limit && sameState(main.frames.at(-1 - suffix), path.frames.at(-1 - suffix))) suffix++;
    }
    path.nodes = path.frames.map((frame, i) => {
      const tail = path.frames.length - i;
      const key = path === main || i < prefix ? main.id + '/' + i :
        tail <= suffix ? main.id + '/' + (main.frames.length - tail) : path.id + '/' + i;
      if (!nodes.has(key)) {
        const role = frame.status === 'mismatch' ? 'Mismatch' : frame.status !== 'verified' ? 'Unverified' :
          i === path.frames.length - 1 ? 'Finish' : i === 0 ? 'Start' : path !== main && i === prefix ? 'Branch' : 'Step';
        nodes.set(key, { key, title: frame.title, role });
      }
      return key;
    });
    for (let i = 1; i < path.nodes.length; i++) {
      const from = path.nodes[i - 1], to = path.nodes[i], key = JSON.stringify([from, to]);
      if (!edges.has(key)) edges.set(key, { from, to, paths: [] });
      edges.get(key).paths.push(path.id);
    }
  }
  const geometry = direction => {
    const graph = new Graph().setGraph({ rankdir: direction, nodesep: 34, ranksep: direction === 'LR' ? 42 : 36, marginx: 16, marginy: 16 });
    for (const key of nodes.keys()) graph.setNode(key, {width: direction === 'LR' ? 170 : 142, height: 70});
    for (const e of edges.values()) graph.setEdge(e.from, e.to, {weight: e.paths.includes(main.id) ? 2 : 1});
    layout(graph);
    return { width: graph.graph().width, height: graph.graph().height,
      nodes: [...nodes.keys()].map(key => graph.node(key)),
      edges: [...edges.values()].map(e => graph.edge(e.from, e.to).points) };
  };
  return { title: flow.title, main: main.id, paths, nodes: [...nodes.values()], edges: [...edges.values()],
    wide: geometry('LR'), narrow: geometry('TB') };
}

const captures = [];
for (const project of projects) {
  const dir = resolve(project), evidence = join(dir, '.flow-atlas', 'evidence');
  const config = JSON.parse(await readFile(join(dir, 'flow-atlas.config.json'), 'utf8'));
  const report = JSON.parse(await readFile(join(evidence, 'report.json'), 'utf8'));
  for (const flow of report.flows) {
    for (const frame of flow.scenarios.flatMap(p => p.frames)) {
      if (!frame.image) continue;
      const file = /^\/evidence\/images\/([a-f0-9]{24}\.jpg)$/.exec(frame.image)?.[1];
      if (!file) throw Error('Invalid capture image path');
      images[file] ??= 'data:image/jpeg;base64,' + (await readFile(join(evidence, 'images', file))).toString('base64');
      frame.image = file;
    }
    captures.push({ project: config.name.replace(/ evaluation$/, ''), ...buildGraph(flow) });
  }
}
const asset = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replace(/\r\n?/g, '\n');
const [template, style, script, mark] = await Promise.all([asset('template.html'), asset('preview.css'), asset('reader.js'), asset('../../../public/mark.svg')]);
const data = JSON.stringify({captures, images}).replaceAll('<', '\\u003c');
const digest = createHash('sha256').update(script).digest('base64');
const html = template.replace('<!-- BRAND -->', () => mark).replace('/* STYLE */', () => style)
  .replace('<!-- DATA -->', () => data).replace('/* READER */', () => script).replace('SCRIPT_HASH', () => 'sha256-' + digest);
await writeFile(output, html);
console.log(captures.length + ' flows, ' + Object.keys(images).length + ' distinct screenshots, ' + Buffer.byteLength(html) + ' bytes');
