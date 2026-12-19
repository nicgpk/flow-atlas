import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { compareCaptures } from '../lib/compare.mjs';
import { isPortfolioAsset } from '../lib/local.mjs';
import { validRecording } from '../lib/recordings.mjs';
import { inputBoundaries } from '../lib/boundaries.mjs';
import { loadConfig, parseCliArgs, project } from '../lib/config.mjs';
import { captureScenario, formatExpected, matchCheck, resolveScenarios } from '../lib/capture.mjs';
import { exportWalkthrough, renderAtlasExport, renderWalkthrough } from '../lib/export.mjs';
import { readFields } from '../public/read-fields.js';
import { atlasView, mapView } from '../public/walkthrough.js';
import { atlasGraph, atlasLayouts, computeEdgePorts, flowGraph, flowGraphAll, graphLayouts, smoothEdge } from '../public/flow-graph.js';

const exec = promisify(execFile);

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

test('readFields handles absent optional controls, required controls, and visible checks', () => {
  const nodes = new Map([
    ['output', { textContent: '  Draft  ' }],
    ['input', { value: 'hello ' }],
    ['agree', { checked: true }],
    ['shown', { hidden: false, checkVisibility: () => true }],
    ['hidden', { hidden: true, checkVisibility: () => false }],
    ['fallbackShown', { hidden: false, style: { display: 'block', visibility: 'visible' } }],
    ['fallbackHidden', { hidden: false, style: { display: 'none' } }]
  ]);
  const root = { querySelector: sel => nodes.get(sel) || null };
  assert.deepEqual(readFields(root, {
    Status: 'output',
    Title: { selector: 'input', property: 'value' },
    Agree: { selector: 'agree', property: 'checked' },
    OptionalModal: '.missing',
    OptionalValue: { selector: '.missing', property: 'value' },
    MissingVisible: { selector: '.missing', property: 'visible' },
    ShownVisible: { selector: 'shown', property: 'visible' },
    HiddenVisible: { selector: 'hidden', property: 'visible' },
    FallbackShown: { selector: 'fallbackShown', property: 'visible' },
    FallbackHidden: { selector: 'fallbackHidden', property: 'visible' }
  }), {
    Status: 'Draft',
    Title: 'hello',
    Agree: 'true',
    OptionalModal: '',
    OptionalValue: '',
    MissingVisible: 'false',
    ShownVisible: 'true',
    HiddenVisible: 'false',
    FallbackShown: 'true',
    FallbackHidden: 'false'
  });
  assert.throws(() => readFields(root, { Strict: { selector: '.missing', required: true } }), /Missing observed control for Strict/);
});

test('matchCheck and formatExpected support exact strings, contains, match, and RegExp', () => {
  assert.equal(matchCheck('Saved', 'Saved'), true);
  assert.equal(matchCheck('Draft', 'Saved'), false);
  assert.equal(matchCheck(undefined, ''), true);
  assert.equal(matchCheck('Draft saved successfully', { contains: 'saved' }), true);
  assert.equal(matchCheck('Draft pending', { contains: 'saved' }), false);
  assert.equal(matchCheck('Step 12 ready', { match: '^Step \\d+' }), true);
  assert.equal(matchCheck('Step x ready', { match: '^Step \\d+' }), false);
  const re = /step/gi;
  assert.equal(matchCheck('Step 1', re), true);
  assert.equal(matchCheck('Step 2', re), true);
  assert.equal(formatExpected('Draft'), 'Draft');
  assert.equal(formatExpected({ contains: 'saved' }), 'contains "saved"');
  assert.equal(formatExpected({ match: '^Step \\d+$' }), '/^Step \\d+$/');
});

test('loadConfig validates observe, expect matchers, timeout, viewport, and static scenarios', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-cfg-'));
  try {
    const file = join(dir, 'flow-atlas.config.json');
    const write = async obj => { await writeFile(file, JSON.stringify(obj)); return file; };
    await write({
      publicDir: 'site',
      timeout: 9000,
      checkpointTimeout: 3200,
      viewport: { width: 1440, height: 900 },
      flows: [
        {
          id: 'inherited',
          title: 'Inherited defaults',
          observe: {
            Status: 'output',
            Drawer: { selector: '.drawer', property: 'visible' },
            Name: { selector: '[name=n]', property: 'value', required: true }
          },
          steps: {
            start: { title: 'Start', expect: { Status: { contains: 'Read' }, Drawer: 'false' } },
            end: { title: 'End', actions: [{ click: '#go' }], expect: { Status: { match: '^Done \\d+$' }, Drawer: 'true' } }
          }
        },
        {
          id: 'overridden',
          title: 'Per-flow overrides',
          timeout: 4000,
          viewport: { width: 390, height: 844 },
          observe: { Status: { selector: 'output', property: 'textContent' } },
          steps: { s1: { title: 'One', expect: { Status: 'Ok' } } }
        }
      ]
    });
    const cfg = loadConfig(file);
    assert.equal(cfg.timeout, 9000);
    assert.equal(cfg.checkpointTimeout, 3200);
    assert.deepEqual(cfg.viewport, { width: 1440, height: 900 });
    assert.equal(cfg.flows[0].timeout, 9000);
    assert.equal(cfg.flows[0].checkpointTimeout, 3200);
    assert.deepEqual(cfg.flows[0].viewport, { width: 1440, height: 900 });
    assert.equal(cfg.flows[0].dynamicScenarios, false);
    assert.equal(cfg.flows[0].scenarios.length, 0);
    assert.equal(cfg.flows[1].timeout, 4000);
    assert.deepEqual(cfg.flows[1].viewport, { width: 390, height: 844 });

    const invalidConfigs = [
      { publicDir: 'site', timeout: 50, flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', timeout: 1.5, flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', viewport: { width: 100, height: 800 }, flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', viewport: { width: 1280, height: 900, extra: 1 }, flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', flows: [{ id: 'a', title: 'A', observe: { S: { selector: 'p', property: 'innerHTML' } }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', flows: [{ id: 'a', title: 'A', observe: { S: { selector: 'p', required: 'yes' } }, steps: { x: { title: 'X', expect: { S: '1' } } } }] },
      { publicDir: 'site', flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: { contains: '' } } } } }] },
      { publicDir: 'site', flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: { match: '[' } } } } }] },
      { publicDir: 'site', flows: [{ id: 'a', title: 'A', observe: { S: 'p' }, steps: { x: { title: 'X', expect: { S: { contains: 'a', match: 'b' } } } } }] }
    ];
    for (const bad of invalidConfigs) {
      await write(bad);
      assert.throws(() => loadConfig(file));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('resolveScenarios skips inspection browser context for static flows and captureScenario captures error screenshots', async () => {
  const imageDir = await mkdtemp(join(tmpdir(), 'flow-atlas-shot-'));
  try {
    let contextsOpened = 0;
    let defaultTimeoutUsed;
    let gotoTimeoutUsed;
    let contextViewport;
    const mockBrowser = (rootShotBytes, pageShotBytes) => ({
      async newContext(opts) {
        contextsOpened++;
        contextViewport = opts.viewport;
        const page = {
          setDefaultTimeout(ms) { defaultTimeoutUsed = ms; },
          async goto(_url, opts2) { gotoTimeoutUsed = opts2.timeout; return { ok: () => true }; },
          locator() {
            return {
              locator: () => ({ waitFor: async () => {} }),
              scrollIntoViewIfNeeded: async () => {},
              evaluate: async () => ({ Status: 'Ok' }),
              screenshot: async () => {
                if (rootShotBytes instanceof Error) throw rootShotBytes;
                return rootShotBytes;
              }
            };
          },
          evaluate: async () => {},
          isClosed: () => false,
          close: async () => {},
          screenshot: async () => {
            if (pageShotBytes instanceof Error) throw pageShotBytes;
            return pageShotBytes;
          }
        };
        return { newPage: async () => page, close: async () => {} };
      }
    });

    const staticFlow = { id: 's', title: 'Static', dynamicScenarios: false, scenarios: () => [{ id: 'main', steps: [] }] };
    const progressMsgs = [];
    await resolveScenarios(mockBrowser(Buffer.from('r')), 'http://127.0.0.1/', staticFlow, m => progressMsgs.push(m));
    assert.equal(contextsOpened, 0);
    assert.deepEqual(progressMsgs, []);

    const dynamicFlow = {
      id: 'd', title: 'Dynamic', path: '/', root: 'body', ready: 'body', viewport: { width: 800, height: 600 },
      scenarios: async root => [{ id: 'main', title: 'Main', steps: [] }]
    };
    await resolveScenarios(mockBrowser(Buffer.from('r')), 'http://127.0.0.1/', dynamicFlow, m => progressMsgs.push(m));
    assert.equal(contextsOpened, 1);
    assert.equal(progressMsgs.length, 1);

    const failFlow = {
      id: 'f', title: 'Fail', path: '/', root: 'body', ready: 'body',
      timeout: 12000, viewport: { width: 1024, height: 768 },
      observe: { Status: 'output' }
    };
    const scenarioDef = {
      id: 'main', title: 'Main',
      steps: [
        { id: 's1', title: 'Fail action', trigger: 'Click missing', run: async () => { throw Error('Button not found'); }, check: { Status: 'Done' } },
        { id: 's2', title: 'Skipped step', trigger: 'Next', run: null, check: { Status: 'Next' } }
      ]
    };
    const fallbackResult = await captureScenario(mockBrowser(Error('root detached'), Buffer.from('page-jpeg')), 'http://127.0.0.1/', failFlow, scenarioDef, imageDir);
    assert.equal(defaultTimeoutUsed, 12000);
    assert.equal(gotoTimeoutUsed, 24000);
    assert.deepEqual(contextViewport, { width: 1024, height: 768 });
    assert.equal(fallbackResult.status, 'unverified');
    assert.match(fallbackResult.frames[0].reason, /Button not found/);
    assert.match(fallbackResult.frames[0].image, /^\/evidence\/images\/[a-f0-9]{24}\.jpg$/);
    assert.equal(fallbackResult.frames[1].image, undefined);

    const doubleFailResult = await captureScenario(mockBrowser(Error('no root'), Error('no page')), 'http://127.0.0.1/', failFlow, scenarioDef, imageDir);
    assert.match(doubleFailResult.frames[0].reason, /Button not found/);
    assert.equal(doubleFailResult.frames[0].image, undefined);
  } finally { await rm(imageDir, { recursive: true, force: true }); }
});

test('parseCliArgs handles subcommands and export flags without polluting requestedFlows', () => {
  assert.deepEqual(parseCliArgs(['capture', '--config', 'c.json', 'flowA', 'flowB']), {
    command: 'capture', positionals: ['flowA', 'flowB'], values: { config: 'c.json' }
  });
  assert.deepEqual(parseCliArgs(['--config', 'c.json', 'export', '--out', 'out.html', '--flow', 'f1', '--case', 'alt']), {
    command: 'export', positionals: [], values: { config: 'c.json', out: 'out.html', flow: 'f1', case: 'alt' }
  });
  assert.deepEqual(parseCliArgs(['--config', 'c.json', 'flowA'], false), {
    command: null, positionals: ['flowA'], values: { config: 'c.json' }
  });
});

test('exportWalkthrough builds self-contained offline HTML and CLI export/help work without a browser', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-export-'));
  try {
    const evDir = join(dir, '.flow-atlas', 'evidence');
    const imgDir = join(evDir, 'images');
    await mkdir(imgDir, { recursive: true });
    const imgA = '111111111111111111111111.jpg';
    const imgB = '222222222222222222222222.jpg';
    const imgC = '333333333333333333333333.jpg';
    const bytesA = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
    const bytesB = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x41, 0x42, 0x43, 0x44]);
    const bytesC = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x58, 0x59, 0x5a, 0x5a]);
    await writeFile(join(imgDir, imgA), bytesA);
    await writeFile(join(imgDir, imgB), bytesB);
    await writeFile(join(imgDir, imgC), bytesC);
    const reportData = {
      version: 1,
      id: 'rep-1',
      captured: '2026-12-03T12:00:00.000Z',
      flows: [{
        id: 'checkout',
        title: 'Checkout flow',
        scenarios: [
          {
            id: 'main', title: 'Complete order', kind: 'Main path', focus: 'cart', status: 'verified',
            frames: [
              { id: 'cart', title: 'Cart', trigger: 'Open cart', status: 'verified', facts: { Status: 'Ready' },
                checks: [{ label: 'Status', actual: 'Ready', expected: 'contains "Read"', passed: true }], image: '/evidence/images/' + imgA },
              { id: 'paid', title: 'Paid', trigger: 'Pay now', status: 'verified', facts: { Status: 'Paid' },
                checks: [{ label: 'Status', actual: 'Paid', expected: 'Paid', passed: true }], image: '/evidence/images/' + imgB }
            ]
          },
          {
            id: 'empty', title: 'Empty cart', kind: 'Alternate path', origin: 'cart', focus: 'blocked', status: 'verified',
            frames: [
              { id: 'cart', title: 'Cart', trigger: 'Open cart', status: 'verified', facts: { Status: 'Ready' },
                checks: [{ label: 'Status', actual: 'Ready', expected: 'contains "Read"', passed: true }], image: '/evidence/images/' + imgA },
              { id: 'blocked', title: 'Blocked', trigger: 'Continue', status: 'verified', facts: { Status: 'Add an item' },
                checks: [{ label: 'Status', actual: 'Add an item', expected: 'Add an item', passed: true }] }
            ]
          },
          {
            id: 'coupon', title: 'Apply coupon', kind: 'Alternate path', origin: 'cart', focus: 'discounted', status: 'verified',
            frames: [
              { id: 'cart', title: 'Cart', trigger: 'Open cart', status: 'verified', facts: { Status: 'Ready' },
                checks: [{ label: 'Status', actual: 'Ready', expected: 'contains "Read"', passed: true }], image: '/evidence/images/' + imgA },
              { id: 'discounted', title: 'Discounted', trigger: 'Apply code', status: 'verified', facts: { Status: '20% off' },
                checks: [{ label: 'Status', actual: '20% off', expected: '20% off', passed: true }], image: '/evidence/images/' + imgC }
            ]
          }
        ]
      }]
    };
    const reportFile = join(evDir, 'report.json');
    await writeFile(reportFile, JSON.stringify(reportData));
    await writeFile(join(dir, 'flow-atlas.config.json'), JSON.stringify({
      baseURL: 'http://127.0.0.1:9999/',
      flows: [{ id: 'checkout', title: 'Checkout flow', observe: { Status: 'output' }, steps: { cart: { title: 'Cart', expect: { Status: 'Ready' } } } }]
    }));

    const { html, defaultFilename } = await renderWalkthrough({ report: reportData, flowId: 'checkout', caseId: 'empty', evidenceDir: evDir });
    assert.equal(defaultFilename, 'checkout-walkthrough.html');
    assert.match(html, /^<!doctype html>/);
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.ok(html.includes('data:image/jpeg;base64,' + bytesA.toString('base64')));
    assert.ok(html.includes('data:image/jpeg;base64,' + bytesB.toString('base64')));
    assert.ok(!html.includes('data:image/jpeg;base64,' + bytesC.toString('base64')));
    assert.ok(html.includes('data:image/svg+xml;base64,'));
    assert.ok(html.includes('No screenshot was captured for this state.'));
    assert.ok(!/\b(?:src|href)=["'](?:https?:|\/\/|\/[^/])/i.test(html));
    assert.ok(html.includes('<a class="node"'));
    assert.ok(html.includes('<a class="fork-choice"'));
    assert.match(html, /<a class="edge-pill[^"]*" style="left:[^"]+top:[^"]+"[^>]*data-from="\d+" data-to="\d+" data-track="[^"]+" data-tracks="[^"]+"/);
    assert.match(html, /<a class="node"[^>]*data-track="[^"]+" data-tracks="[^"]+"/);

    const cli = join(project, 'bin', 'flow-atlas.mjs');
    const { stdout: helpOut } = await exec(process.execPath, [cli, '--help'], { windowsHide: true });
    assert.match(helpOut, /flow-atlas capture/);
    assert.match(helpOut, /flow-atlas export/);

    const outPath = join(dir, 'exports', 'checkout.html');
    await exec(process.execPath, [cli, 'export', '--config', join(dir, 'flow-atlas.config.json'), '--out', outPath, '--flow', 'checkout', '--case', 'main'], { windowsHide: true });
    const exportedHtml = await readFile(outPath, 'utf8');
    assert.ok(exportedHtml.includes('data:image/jpeg;base64,' + bytesA.toString('base64')));
    assert.ok(exportedHtml.includes('data:image/jpeg;base64,' + bytesB.toString('base64')));
    assert.ok(!/\b(?:src|href)=["'](?:https?:|\/\/|\/[^/])/i.test(exportedHtml));

    await assert.rejects(() => exportWalkthrough({ out: outPath, flowId: 'missing', evidenceDir: evDir }), /Unknown flow ID/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('smoothEdge preserves Dagre bends on shortcuts and mapView encodes whitespace in track IDs', () => {
  const step = (id, title) => ({ id, title, trigger: 'Go ' + title, status: 'verified', checks: [{ label: 'State', expected: id, passed: true }] });
  const main = { id: 'main', title: 'Main', frames: [step('a', 'Start'), step('b', 'Middle B'), step('c', 'Middle C'), step('d', 'Finish')] };
  const shortcut = { id: 'fast track', title: 'Shortcut', frames: [step('a', 'Start'), step('d', 'Finish')] };
  const model = flowGraph(main, shortcut);
  const { wide } = graphLayouts(model, { thumbnails: true });
  const shortcutIndex = model.edges.findIndex(edge => edge.from === 0 && edge.to === 3);
  assert.ok(shortcutIndex >= 0);
  const geom = smoothEdge(wide.edges[shortcutIndex], wide.nodes[0], wide.nodes[3], false, wide.nodes);
  assert.match(geom.d, /Q/, 'shortcut edge should follow Dagre rounded bends around skipped cards');
  const html = mapView({ id: 'flow', title: 'Flow', scenarios: [main, shortcut] }, main, main.frames[0]);
  assert.ok(html.includes('data-tracks="main fast%20track"'));
});

test('complex flows use compact searchable path switcher, deduplicate images, and clamp long text', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-complex-'));
  try {
    const evDir = join(dir, '.flow-atlas', 'evidence');
    const imgDir = join(evDir, 'images');
    await mkdir(imgDir, { recursive: true });
    const imgA = 'aaaaaaaaaaaaaaaaaaaaaaaa.jpg';
    const bytesA = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01, 0x02]);
    await writeFile(join(imgDir, imgA), bytesA);
    const longBefore = 'Row header '.repeat(25) + 'old table content';
    const longAfter = 'Row header '.repeat(20) + 'Action required pending verification ' + 'trailing text '.repeat(15);
    const mkFrame = (id, title, extra = {}) => ({
      id, title, trigger: title, status: 'verified',
      facts: { Rows: longBefore, FlagA: 'false', FlagB: 'false' },
      checks: [], image: '/evidence/images/' + imgA, ...extra
    });
    const start = mkFrame('start', 'Open wallet');
    const step2 = mkFrame('step2', 'Filter transactions', {
      facts: { Rows: longAfter, FlagA: 'false', FlagB: 'false', Active: 'true' },
      checks: [{ label: 'Rows', actual: longAfter, expected: 'contains "Action required"', passed: true }]
    });
    const scenarios = [
      { id: 'main', title: 'Main checkout flow', status: 'verified', focus: 'start', frames: [start, step2] },
      { id: 'tx-filters', title: 'Transaction history · Type and Status filters', status: 'verified', focus: 'step2', frames: [start, step2] },
      { id: 'tx-dates', title: 'Transaction history · custom date range and no matches', status: 'verified', focus: 'step2', frames: [start, step2] },
      { id: 'invoices', title: 'Invoices · not paid, verifying, paid, cancelled and rejected', status: 'verified', focus: 'step2', frames: [start, step2] },
      { id: 'wallet', title: 'Wallet tour · learn, track and top up', status: 'verified', focus: 'step2', frames: [start, step2] }
    ];
    const reportData = {
      version: 1, id: 'rep-complex', captured: '2026-12-08T10:00:00.000Z',
      flows: [{ id: 'complex', title: 'Complex journey', scenarios }]
    };

    const { html } = await renderWalkthrough({ report: reportData, flowId: 'complex', caseId: 'main', evidenceDir: evDir });
    // Compact path switcher with search & grouping
    assert.match(html, /class="fork-options is-compact"/);
    assert.match(html, /data-path-menu-toggle/);
    assert.match(html, /data-path-search/);
    assert.match(html, /class="path-group-label">Transaction history<\/div>/);
    // Duplicate trigger === title suppressed in both step panel and edge pills
    assert.doesNotMatch(html, /<p class="trigger">/);
    assert.doesNotMatch(html, /class="edge-pill/);
    // Long diff clamped around contains hint with full-diff toggle
    assert.match(html, /Action required/);
    assert.match(html, /Show full diff/);
    // Inactive false flags separated behind toggle
    assert.match(html, /Show 2 inactive flags \(false\)/);
    // Single deduplicated base64 image copy in #atlas-images + lightbox present
    const b64 = 'data:image/jpeg;base64,' + bytesA.toString('base64');
    assert.equal(html.split(b64).length - 1, 1);
    assert.match(html, /id="atlas-images"/);
    assert.match(html, /id="lightbox"/);
    // readFields prefers whitespace-normalized innerText when available
    const mockRoot = {
      querySelector: () => ({ innerText: 'synthetic-bank-receipt.pdf\n0.0 MB · File attached\nReplace\nRemove', textContent: 'synthetic-bank-receipt.pdf0.0 MB · File attachedReplaceRemove' })
    };
    assert.equal(readFields(mockRoot, { Attachment: { selector: '.box', property: 'textContent' } }).Attachment, 'synthetic-bank-receipt.pdf 0.0 MB · File attached Replace Remove');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('flowGraphAll merges verified mid-graph states into a cycle-free DAG and skips mismatch/unverified nodes', () => {
  const s = (id, title, status = 'verified', expected = id) => ({
    id, title, trigger: title, status, checks: [{ label: 'State', expected, passed: status === 'verified' }]
  });
  const main = { id: 'main', title: 'Main', frames: [s('start', 'Start'), s('review', 'Review'), s('done', 'Done')] };
  const alt1 = { id: 'alt1', title: 'Alt 1', frames: [s('start', 'Start'), s('edit', 'Edit'), s('check', 'Check'), s('done', 'Done')] };
  const alt2 = { id: 'alt2', title: 'Alt 2', frames: [s('start', 'Start'), s('edit', 'Edit'), s('fast', 'Fast'), s('done', 'Done')] };
  const bad = { id: 'bad', title: 'Broken', frames: [s('start', 'Start'), s('edit', 'Edit', 'mismatch'), s('done', 'Done', 'unverified')] };
  const reversed = { id: 'rev', title: 'Reversed', frames: [s('done', 'Done'), s('start', 'Start')] };

  const model = flowGraphAll(main, [main, alt1, alt2, bad, reversed]);
  // 'edit' shared between alt1 and alt2 merges into a single node; mismatch/unverified/cycle nodes stay separate
  const editNodes = model.nodes.filter(n => n.frame.id === 'edit' && n.frame.status === 'verified');
  assert.equal(editNodes.length, 1);
  assert.deepEqual(Object.keys(editNodes[0].tracks).sort(), ['alt1', 'alt2']);
  assert.equal(model.nodes.filter(n => n.frame.status === 'mismatch').length, 1);
  // Cycle-free: Dagre layout succeeds without throwing and every node/edge stays in finite bounds
  const { wide } = graphLayouts(model);
  assert.ok(wide.width > 0 && wide.height > 0);
  for (const n of wide.nodes) assert.ok(Number.isFinite(n.x) && Number.isFinite(n.y));
});

test('loadConfig validates cross-flow links and rejects unknown target flow or step IDs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-links-'));
  try {
    const file = join(dir, 'flow-atlas.config.json');
    const write = async obj => { await writeFile(file, JSON.stringify(obj)); return file; };
    await write({
      baseURL: 'http://127.0.0.1:3000/',
      flows: [
        {
          id: 'signup', title: 'Sign up', path: '/signup',
          steps: { start: { title: 'Form' }, created: { title: 'Created' } },
          links: [{ to: 'dashboard', fromStep: 'created', toStep: 'home', label: 'Enters dashboard' }]
        },
        {
          id: 'dashboard', title: 'Dashboard', path: '/dashboard',
          steps: { home: { title: 'Home' } }
        }
      ]
    });
    const cfg = loadConfig(file);
    assert.deepEqual(cfg.flows[0].links, [{ to: 'dashboard', fromStep: 'created', toStep: 'home', label: 'Enters dashboard' }]);

    for (const badLink of [
      { to: 'missing-flow' },
      { to: 'dashboard', fromStep: 'nope' },
      { to: 'dashboard', toStep: 'nope' },
      { to: 'dashboard', label: '' }
    ]) {
      await write({
        baseURL: 'http://127.0.0.1:3000/',
        flows: [
          { id: 'signup', title: 'Sign up', steps: { start: { title: 'Form' } }, links: [badLink] },
          { id: 'dashboard', title: 'Dashboard', steps: { home: { title: 'Home' } } }
        ]
      });
      assert.throws(() => loadConfig(file));
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('atlasGraph, atlasLayouts, atlasView, and renderAtlasExport stitch flows and export self-contained HTML', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-all-export-'));
  try {
    const evDir = join(dir, '.flow-atlas', 'evidence');
    const imgDir = join(evDir, 'images');
    await mkdir(imgDir, { recursive: true });
    const imgA = '111111111111111111111111.jpg';
    const imgB = '222222222222222222222222.jpg';
    const bytesA = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x01]);
    const bytesB = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x41, 0x42, 0x43, 0x44, 0x02]);
    await writeFile(join(imgDir, imgA), bytesA);
    await writeFile(join(imgDir, imgB), bytesB);

    const reportData = {
      version: 1,
      id: 'rep-atlas',
      captured: '2026-12-10T10:00:00.000Z',
      flows: [
        {
          id: 'signup',
          title: 'Sign up',
          path: '/signup',
          scenarios: [{
            id: 'main', title: 'Sign up', status: 'verified', focus: 'form',
            frames: [
              { id: 'form', title: 'Form', trigger: 'Form', status: 'verified', pageUrl: '/signup', image: '/evidence/images/' + imgA, facts: {}, checks: [] },
              { id: 'done', title: 'Account ready', trigger: 'Create account', status: 'verified', pageUrl: '/dashboard', image: '/evidence/images/' + imgB, facts: {}, checks: [] }
            ]
          }]
        },
        {
          id: 'dashboard',
          title: 'Dashboard',
          path: '/dashboard',
          links: [{ to: 'settings', label: 'Open settings' }],
          scenarios: [{
            id: 'main', title: 'Overview', status: 'verified', focus: 'home',
            frames: [
              { id: 'home', title: 'Home', trigger: 'Home', status: 'verified', pageUrl: '/dashboard', image: '/evidence/images/' + imgB, facts: {}, checks: [] }
            ]
          }]
        },
        {
          id: 'settings',
          title: 'Settings',
          path: '/settings',
          scenarios: [{
            id: 'main', title: 'Settings', status: 'mismatch', focus: 'prefs',
            frames: [
              { id: 'prefs', title: 'Preferences', trigger: 'Preferences', status: 'mismatch', pageUrl: '/settings', image: '/evidence/images/' + imgA, facts: {}, checks: [] }
            ]
          }]
        }
      ]
    };

    const atlas = atlasGraph(reportData.flows);
    assert.equal(atlas.clusters.length, 3);
    // Implicit /signup -> /dashboard URL stitch + explicit dashboard -> settings link
    assert.equal(atlas.links.length, 2);
    assert.ok(atlas.links.some(l => l.fromFlow === 'signup' && l.toFlow === 'dashboard' && l.kind === 'url'));
    assert.ok(atlas.links.some(l => l.fromFlow === 'dashboard' && l.toFlow === 'settings' && l.kind === 'explicit'));

    const layouts = atlasLayouts(atlas, { thumbnails: true });
    const onClusterBorder = (pt, box, tol = 1.5) => {
      const onLeft = Math.abs(pt.x - box.x) <= tol && pt.y >= box.y - tol && pt.y <= box.y + box.height + tol;
      const onRight = Math.abs(pt.x - (box.x + box.width)) <= tol && pt.y >= box.y - tol && pt.y <= box.y + box.height + tol;
      const onTop = Math.abs(pt.y - box.y) <= tol && pt.x >= box.x - tol && pt.x <= box.x + box.width + tol;
      const onBottom = Math.abs(pt.y - (box.y + box.height)) <= tol && pt.x >= box.x - tol && pt.x <= box.x + box.width + tol;
      return onLeft || onRight || onTop || onBottom;
    };
    for (const [modeName, geom] of Object.entries(layouts)) {
      assert.ok(geom.width > 0 && geom.height > 0, modeName + ' layout positive size');
      assert.equal(geom.clusters.length, 3);
      const byClusterId = new Map(geom.clusters.map(c => [c.id, c]));
      for (const c of geom.clusters) {
        assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.width <= geom.width && c.y + c.height <= geom.height, modeName + ' cluster inside canvas');
      }
      for (const link of geom.links) {
        const fromBox = byClusterId.get(link.fromFlow);
        const toBox = byClusterId.get(link.toFlow);
        assert.ok(link.geom?.d && !/NaN|undefined|Infinity/.test(link.geom.d), modeName + ' finite path d');
        assert.ok(Number.isFinite(link.geom?.mid?.x) && Number.isFinite(link.geom?.mid?.y), modeName + ' finite mid');
        assert.ok(onClusterBorder(link.geom.start, fromBox), modeName + ' start on source cluster border');
        assert.ok(onClusterBorder(link.geom.end, toBox), modeName + ' end on target cluster border');
      }
    }

    // 2-hop cross-link (signup -> settings) must bypass the intermediate cluster (dashboard)
    const twoHopFlows = reportData.flows.map(f =>
      f.id === 'signup' ? { ...f, links: [{ to: 'settings', label: 'Skip to settings' }] } : f
    );
    const twoHopLayouts = atlasLayouts(atlasGraph(twoHopFlows), { thumbnails: true });
    for (const [modeName, geom] of Object.entries(twoHopLayouts)) {
      const dash = geom.clusters.find(c => c.id === 'dashboard');
      const skip = geom.links.find(l => l.fromFlow === 'signup' && l.toFlow === 'settings');
      assert.ok(skip, modeName + ' skip link exists');
      for (let i = 1; i < skip.geom.points.length - 1; i++) {
        const p = skip.geom.points[i];
        const insideDash = p.x > dash.x && p.x < dash.x + dash.width && p.y > dash.y && p.y < dash.y + dash.height;
        assert.ok(!insideDash, modeName + ' 2-hop link waypoint stays clear of intermediate dashboard cluster');
      }
    }

    // Staggered-width column + cycle: narrow target below wider sibling in same column must not clip sibling
    const frame = (id, title) => ({ id, title, trigger: title, status: 'verified', pageUrl: '/' + id, facts: {}, checks: [] });
    const staggeredFlows = [
      {
        id: 'source', title: 'Source', path: '/source',
        links: [
          { to: 'wide-top', label: 'Wide sibling' },
          { to: 'narrow-bot', label: 'To narrow bottom' }
        ],
        scenarios: [{ id: 'main', title: 'Source', status: 'verified', focus: 's1', frames: [frame('s1', 'Step 1'), frame('s2', 'Step 2')] }]
      },
      {
        id: 'wide-top', title: 'Wide Sibling', path: '/wide-top',
        links: [{ to: 'narrow-bot', label: 'Down' }],
        scenarios: [{
          id: 'main', title: 'Wide', status: 'verified', focus: 'w1',
          frames: [frame('w1', 'Wide 1'), frame('w2', 'Wide 2'), frame('w3', 'Wide 3'), frame('w4', 'Wide 4')]
        }]
      },
      {
        id: 'narrow-bot', title: 'Narrow Target', path: '/narrow-bot',
        links: [{ to: 'source', label: 'Cycle back' }],
        scenarios: [{ id: 'main', title: 'Narrow', status: 'verified', focus: 'n1', frames: [frame('n1', 'Narrow 1')] }]
      }
    ];
    const staggeredLayouts = atlasLayouts(atlasGraph(staggeredFlows), { thumbnails: true });
    const sampleSvgPath = (d, t) => {
      const cmds = [...d.matchAll(/([MCLQ])([^MCLQ]+)/g)].map(m => ({
        op: m[1],
        nums: m[2].trim().split(/[\s,]+/).map(Number)
      }));
      const segs = [];
      let cur = { x: cmds[0].nums[0], y: cmds[0].nums[1] };
      for (const cmd of cmds.slice(1)) {
        if (cmd.op === 'C') {
          const [x1, y1, x2, y2, x, y] = cmd.nums;
          const p0 = cur, p1 = { x: x1, y: y1 }, p2 = { x: x2, y: y2 }, p3 = { x, y };
          segs.push(k => {
            const u = 1 - k;
            return {
              x: u * u * u * p0.x + 3 * u * u * k * p1.x + 3 * u * k * k * p2.x + k * k * k * p3.x,
              y: u * u * u * p0.y + 3 * u * u * k * p1.y + 3 * u * k * k * p2.y + k * k * k * p3.y
            };
          });
          cur = p3;
        } else if (cmd.op === 'Q') {
          const [cx, cy, x, y] = cmd.nums;
          const p0 = cur, pc = { x: cx, y: cy }, p2 = { x, y };
          segs.push(k => {
            const u = 1 - k;
            return { x: u * u * p0.x + 2 * u * k * pc.x + k * k * p2.x, y: u * u * p0.y + 2 * u * k * pc.y + k * k * p2.y };
          });
          cur = p2;
        } else if (cmd.op === 'L') {
          const p0 = cur, p1 = { x: cmd.nums[0], y: cmd.nums[1] };
          segs.push(k => ({ x: p0.x + (p1.x - p0.x) * k, y: p0.y + (p1.y - p0.y) * k }));
          cur = p1;
        }
      }
      const scaled = Math.min(segs.length - 1e-6, Math.max(0, t * segs.length));
      const idx = Math.floor(scaled);
      return segs[idx](scaled - idx);
    };
    for (const [modeName, geom] of Object.entries(staggeredLayouts)) {
      for (const link of geom.links) {
        for (let i = 1; i < 32; i++) {
          const pt = sampleSvgPath(link.geom.d, i / 32);
          for (const c of geom.clusters) {
            if (c.id === link.fromFlow || c.id === link.toFlow) continue;
            const inside = pt.x > c.x + 1 && pt.x < c.x + c.width - 1 && pt.y > c.y + 1 && pt.y < c.y + c.height - 1;
            assert.equal(inside, false, `${modeName} link ${link.fromFlow}->${link.toFlow} clipped ${c.id}`);
          }
        }
      }
    }

    const htmlFragment = atlasView(reportData, {}, 'atlas-map', { assetURL: p => p });
    assert.match(htmlFragment, /class="map map-atlas map-screens"/);
    assert.match(htmlFragment, /edge-cross/);
    assert.match(htmlFragment, /data-tracks="signup%3A%3Amain"/);

    await writeFile(join(evDir, 'report.json'), JSON.stringify(reportData));
    await writeFile(join(dir, 'flow-atlas.config.json'), JSON.stringify({
      name: 'Product Suite',
      baseURL: 'http://127.0.0.1:9999/',
      flows: [
        { id: 'signup', title: 'Sign up', path: '/signup', steps: { form: { title: 'Form' } } },
        { id: 'dashboard', title: 'Dashboard', path: '/dashboard', steps: { home: { title: 'Home' } } },
        { id: 'settings', title: 'Settings', path: '/settings', steps: { prefs: { title: 'Preferences' } } }
      ]
    }));

    const { html, defaultFilename } = await renderAtlasExport({ report: reportData, projectName: 'Product Suite', evidenceDir: evDir });
    assert.equal(defaultFilename, 'flow-atlas.html');
    assert.match(html, /http-equiv="Content-Security-Policy"/);
    assert.match(html, /data-atlas-overview/);
    assert.match(html, /edge-cross/);
    assert.ok(!/\b(?:src|href)=["'](?:https?:|\/\/|\/[^/])/i.test(html));
    // Deduplicated images across flows
    const b64A = 'data:image/jpeg;base64,' + bytesA.toString('base64');
    const b64B = 'data:image/jpeg;base64,' + bytesB.toString('base64');
    assert.equal(html.split(b64A).length - 1, 1);
    assert.equal(html.split(b64B).length - 1, 1);

    const cli = join(project, 'bin', 'flow-atlas.mjs');
    const outPath = join(dir, 'exports', 'suite.html');
    await exec(process.execPath, [cli, 'export', '--config', join(dir, 'flow-atlas.config.json'), '--all', '--out', outPath], { windowsHide: true });
    const exported = await readFile(outPath, 'utf8');
    assert.match(exported, /Product Suite/);
    assert.match(exported, /data-atlas-overview/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('multi-branch fan-out preserves right-side cubic ports without bottom-exit fallback', () => {
  const mk = (id, title) => ({ id, title, trigger: 'Go ' + title, status: 'verified', checks: [{ label: 'S', expected: id, passed: true }] });
  const start = mk('start', 'Card checkout');
  const main = { id: 'main', title: 'Main', frames: [start, mk('paid', 'Payment confirmed')] };
  const b1 = { id: 'b1', title: 'Promo', frames: [start, mk('promo', 'SAVE20 discount'), mk('paid', 'Payment confirmed')] };
  const b2 = { id: 'b2', title: 'Decline', frames: [start, mk('declined', 'Card declined'), mk('otp', '3D Secure OTP'), mk('paid', 'Payment confirmed')] };
  const b3 = { id: 'b3', title: 'SEPA', frames: [start, mk('sepa', 'SEPA IBAN'), mk('pending', 'SEPA pending')] };

  const model = flowGraphAll(main, [main, b1, b2, b3]);
  const { wide } = graphLayouts(model, { thumbnails: true });
  const ports = computeEdgePorts(model.edges, wide.nodes, false);
  const fanOutEdges = model.edges
    .map((e, i) => ({ e, i }))
    .filter(({ e }) => e.from === 0);
  assert.equal(fanOutEdges.length, 4);

  const fromBox = wide.nodes[0];
  const rightEdgeX = fromBox.x + fromBox.width / 2;
  for (const { e, i } of fanOutEdges) {
    const geom = smoothEdge(wide.edges[i], fromBox, wide.nodes[e.to], false, wide.nodes, ports[i]);
    assert.ok(Math.abs(geom.start.x - rightEdgeX) <= 1, `fan-out edge ${e.from}->${e.to} should exit right border, got ${geom.start.x} vs ${rightEdgeX}`);
    assert.match(geom.d, /[CL]/, `fan-out edge ${e.from}->${e.to} should use cubic/line route`);
  }
});

test('thumbnail-mode ports and cross-rank detours stay anchored inside thumbnail vertical bounds', () => {
  const mk = (id, title) => ({ id, title, trigger: 'Go ' + title, status: 'verified', checks: [{ label: 'S', expected: id, passed: true }] });
  const start = mk('start', 'Card checkout');
  const main = { id: 'main', title: 'Main', frames: [start, mk('paid', 'Payment confirmed')] };
  const b1 = { id: 'b1', title: 'Promo', frames: [start, mk('promo', 'SAVE20 discount'), mk('paid', 'Payment confirmed')] };
  const b2 = { id: 'b2', title: '3DS', frames: [start, mk('otp', '3D Secure OTP'), mk('paid', 'Payment confirmed')] };
  const b3 = { id: 'b3', title: 'Decline', frames: [start, mk('declined', 'Card declined'), mk('otp', '3D Secure OTP'), mk('paid', 'Payment confirmed')] };
  const b4 = { id: 'b4', title: 'SEPA', frames: [start, mk('sepa', 'SEPA IBAN'), mk('pending', 'SEPA pending')] };

  const model = flowGraphAll(main, [main, b1, b2, b3, b4]);
  const { wide } = graphLayouts(model, { thumbnails: true });
  const ports = computeEdgePorts(model.edges, wide.nodes, false);
  const fromBox = wide.nodes[0];
  const thumbTop = fromBox.y - fromBox.height / 2;
  const thumbBottom = thumbTop + fromBox.thumbHeight;
  const rightEdgeX = fromBox.x + fromBox.width / 2;

  for (let i = 0; i < model.edges.length; i++) {
    const e = model.edges[i];
    if (e.from !== 0) continue;
    const geom = smoothEdge(wide.edges[i], fromBox, wide.nodes[e.to], false, wide.nodes, ports[i]);
    assert.ok(Math.abs(geom.start.x - rightEdgeX) <= 1, `edge 0->${e.to} should start on right edge, got ${geom.start.x} vs ${rightEdgeX}`);
    assert.ok(geom.start.y >= thumbTop && geom.start.y <= thumbBottom, `edge 0->${e.to} start.y (${geom.start.y}) should stay within thumbnail bounds [${thumbTop}, ${thumbBottom}]`);
  }
});
