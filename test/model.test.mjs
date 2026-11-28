import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCaptures } from '../lib/compare.mjs';
import { isPortfolioAsset } from '../lib/local.mjs';
import { validRecording } from '../lib/recordings.mjs';
import { inputBoundaries } from '../lib/boundaries.mjs';
import { mapView } from '../public/walkthrough.js';
import { flowGraph, graphLayouts } from '../public/flow-graph.js';

const frame = (id, facts) => ({ id, title:id, trigger:id, status:'verified', facts, image:'old.jpg' });
const report = frames => ({ flows:[{ id:'deployment', scenarios:[{ id:'main', title:'Main path', frames }] }] });
test('compare observed transitions and data while ignoring image noise', () => {
  const first = frame('form',{ Name:'draft' }), second = frame('refresh',{ Name:'default' });
  const before = report([first,second]);
  assert.deepEqual(compareCaptures(null,before), []);
  assert.deepEqual(compareCaptures(before,report([first,{ ...second, image:'new.jpg' }])), []);
  const [change] = compareCaptures(before, report([first, { ...second, facts:{ Name:'draft' } }]));
  assert.deepEqual(change.fields, [{name:'Name',from:'default',to:'draft'}]);
  assert.equal(compareCaptures(before,report([second,first])).filter(c => c.fields.some(f=>f.name === 'Previous state')).length, 2);
});
test('boundary probes come from the input’s actual constraints', async () => {
  const { cases } = await inputBoundaries({ evaluate:async () => ({ type:'number',required:true,min:'0',max:'0.3',step:'0.1',value:'0.1' }) });
  assert.deepEqual(cases.map(c => c.value), ['','-0.1','0','0.4','0.3','0.05']);
});
test('recordings accept scoped actions and reject executable or page-wide selectors', () => {
  const action = { kind:'fill', selector:'div:nth-of-type(1) > input:nth-of-type(1)', value:'hello' };
  const start = {title:'Open',trigger:'Open',actions:[],expected:{State:'Initial'}};
  const spec = {title:'Enter a name',steps:[start,{ ...start, title:'Edited',actions:[action] }]};
  assert.equal(validRecording(spec),true);
  for (const change of [{ kind:'evaluate' }, { selector:'body' }, { selector:'../../file' }]) {
    assert.equal(validRecording({ ...spec, steps:[start,{ ...start, actions:[{...action,...change}] }] }),false);
  }
});
test('portfolio preview serves published assets within the local checkout', () => {
  for (const path of ['dev-portal.html','js/folio.mjs','images/icons/lucide/box.svg']) assert.equal(isPortfolioAsset(path),true);
  for (const path of ['.git/config','css/../package.json','.herdr/state.json','node_modules/test/index.js']) assert.equal(isPortfolioAsset(path),false);
});
test('the map draws a shortcut and only joins verified common endings', () => {
  const steps = ['draft','review','done'].map(id => frame(id, {}));
  const main = { id:'main', title:'Main path', frames:steps };
  const direct = { id:'direct', title:'Skip review', frames:[steps[0],steps[2]] };
  const flow = { scenarios:[main,direct] };
  const shortcut = mapView(flow,direct,steps[0]);
  assert.match(shortcut,/edge-active" data-from="0" data-to="2"/);
  assert.match(shortcut,/edge-other" data-from="1" data-to="2"/);
  assert.match(shortcut,/Rejoins at done/);
  direct.frames[1] = { ...steps[2], status:'unverified' };
  const unfinished = mapView(flow,direct,direct.frames[1]);
  assert.doesNotMatch(unfinished,/Rejoins at done/);
  assert.match(unfinished,/done, Unverified/);
  direct.frames[1] = { ...steps[2], facts: { Result: 'A different result' } };
  assert.match(mapView(flow, direct, direct.frames[1]), /Rejoins at done/);
  direct.frames[1].checks = [{ label: 'Result', expected: 'A different result', passed: true }];
  const distinct = mapView(flow,direct,direct.frames[1]);
  assert.doesNotMatch(distinct,/Rejoins at done/);
  assert.match(distinct,/edge-active" data-from="0" data-to="3"/);
});

test('state markers follow the path and give failed or unverified checks priority', () => {
  const [start, middle, finish] = ['open', 'edit', 'save'].map(id => frame(id, {}));
  const main = { id: 'main', title: 'Save', frames: [start, middle, finish] };
  const alternate = { id: 'retry', title: 'Retry', frames: [start, middle, frame('retry', {}), frame('resume', {}), finish] };
  const flow = { scenarios: [main, alternate] };
  const marks = path => [...mapView(flow, path, start).matchAll(/data-cue="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(marks(main), ['start', 'progress', 'finish', 'alternate', 'progress']);
  assert.deepEqual(marks(alternate), marks(main));

  alternate.frames[2] = { ...alternate.frames[2], status: 'mismatch' };
  alternate.frames[3] = { ...alternate.frames[3], status: 'unverified' };
  alternate.frames[4] = { ...finish, status: 'unverified' };
  assert.deepEqual(marks(alternate), ['start', 'progress', 'finish', 'mismatch', 'unverified', 'unverified']);
});

test('shortcuts stay on the canvas and detours have a separate lane', () => {
  const [start, review, edits, retry, finish] = ['Draft', 'In review', 'Changes requested', 'Back in review', 'Approved'].map(id => frame(id, {}));
  const direct = {frames: [start, review, finish]}, detour = {frames: [start, review, edits, retry, finish]};
  for (const model of [flowGraph(direct, detour), flowGraph(detour, direct)]) {
    for (const [direction, graph] of Object.entries(graphLayouts(model))) {
      for (const {x, y} of graph.edges.flat()) {
        assert.ok(x > 0 && x < graph.width && y > 0 && y < graph.height, direction + ' clips a route');
      }
    }
  }
  const graph = graphLayouts(flowGraph(direct, detour)).wide;
  const [origin, branch] = [graph.nodes[1], graph.nodes[3]];
  assert.ok(branch.y - branch.height / 2 - (origin.y + origin.height / 2) >= 24);
  assert.ok(graph.nodes[0].width < branch.width);
  const renamedFinish = {...finish, title: 'Approved after a second review of the proposed changes'};
  const renamed = flowGraph(direct, {frames: [start, review, edits, retry, renamedFinish]});
  assert.ok(graphLayouts(renamed).wide.nodes[2].height > graph.nodes[2].height);
});
