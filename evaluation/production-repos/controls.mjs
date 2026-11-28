import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [packageDir, targetURL, outputDir] = process.argv.slice(2);
if (!outputDir) throw Error('Usage: node controls.mjs <installed flow-atlas directory> <local fixture URL> <new results directory>');
const base = new URL(targetURL);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw Error('Serve the fixtures on loopback.');
const runner = join(resolve(packageDir), 'capture.mjs');
const output = resolve(outputDir);
await mkdir(output);
const exec = promisify(execFile);
const env = { ...process.env, FLOW_WATCH: '0' };
for (const key of ['FLOW_ATLAS_CONFIG', 'FLOW_EVIDENCE_DIR', 'FLOW_RECORDINGS_DIR', 'PORTFOLIO_DIR']) delete env[key];
const results = {};
const template = async name => {
  const config = JSON.parse(await readFile(new URL(name + '.json', import.meta.url), 'utf8'));
  config.baseURL = base.href;
  return config;
};
async function run(name, config, expected, dir = name) {
  const cwd = join(output, dir);
  await mkdir(cwd, { recursive: true });
  const reportPath = join(cwd, '.flow-atlas', 'evidence', 'report.json');
  const prior = await readFile(reportPath, 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e;
  });
  await writeFile(join(cwd, 'flow-atlas.config.json'), JSON.stringify(config, null, 2));
  let code = 0;
  try { await exec(process.execPath, [runner], { cwd, env, windowsHide: true, timeout: 120000 }); }
  catch (error) {
    if (error.code !== 1 || !error.stdout?.includes('scenarios verified.')) throw error;
    code = error.code;
  }
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  assert.notEqual(report.id, prior?.id, 'Expected a fresh report');
  const paths = report.flows[0].scenarios.map(s => ({
    id: s.id, status: s.status, frames: s.frames.map(f => ({
      id: f.id, status: f.status, ...(f.reason && { reason: f.reason }), image: Boolean(f.image),
      ...(f.status === 'mismatch' && { checks: f.checks })
    }))
  }));
  results[name] = { code, paths, changes: report.changes.map(c => ({ path: c.scenario, frame: c.frame, fields: c.fields })) };
  await writeFile(join(output, 'controls.json'), JSON.stringify(results, null, 2) + '\n');
  console.log(name, paths.map(p => p.status).join(', '));
  assert.deepEqual(paths.map(p => p.status), expected);
  assert.equal(code, expected.every(s => s === 'verified') ? 0 : 1);
  return results[name];
}
const pdf = await template('pdfjs');
await run('baseline', pdf, ['verified', 'verified'], 'regression');
pdf.flows[0].path = 'pdfjs-skip/web/viewer.html';
const fault = await run('skipped-page', pdf, ['mismatch', 'mismatch'], 'regression');
for (const p of fault.paths) {
  const frame = p.frames.find(f => f.id === 'next');
  assert.ok(frame.image);
  assert.deepEqual(frame.checks.map(c => [c.label, c.expected, c.actual]), [['Page', '2', '3']]);
  assert.ok(p.frames.slice(2).every(f => f.status === 'unverified'));
}
pdf.flows[0].path = 'pdfjs/web/viewer.html';
await run('restored', pdf, ['verified', 'verified'], 'regression');

const wiki = await template('tiddlywiki');
const edit = wiki.flows[0];
edit.paths = [{ id: 'main', title: 'Create a draft', steps: ['home', 'draft'] }];
edit.observe['Draft title'] = { selector: '.tc-tiddler-edit-frame input.tc-titlebar', property: 'value' };
edit.steps.draft.expect['Draft title'] = 'New Tiddler';
const sparse = await run('field-only-in-editor', wiki, ['unverified']);
assert.match(sparse.paths[0].frames[0].reason, /Missing observed control/);
delete edit.observe['Draft title'];
delete edit.steps.draft.expect['Draft title'];
edit.paths[0].steps.push('body');
edit.steps.body = { title: 'Edit the note body', actions: [{fill: '.tc-tiddler-edit-frame textarea.tc-edit-texteditor-body', value: 'Review note body'}], expect: edit.steps.draft.expect };
const body = await run('iframe-body', wiki, ['unverified']);
assert.deepEqual(body.paths[0].frames.map(f => f.status), ['verified', 'verified', 'unverified']);

const svg = await template('svgedit');
const drawing = svg.flows[0];
drawing.observe = { Consent: '#storage_ok' };
drawing.steps = { consent: { title: 'Read the storage choice', expect: {Consent: 'OK'} } };
drawing.paths = [{ id: 'main', title: 'Inspect storage consent', steps: ['consent'] }];
const shadow = await run('shadow-control-text', svg, ['unverified']);
assert.match(shadow.paths[0].frames[0].reason, /Missing observed control/);

const wrongSave = await template('svgedit');
wrongSave.name = 'SVG-Edit · Wrong save action';
const wrongFlow = wrongSave.flows[0];
wrongFlow.title = 'Review an incorrect save';
wrongFlow.steps.cancel.actions.at(-1).click = '#tool_source_save';
const wrong = await run('bad-layer', wrongSave, ['verified', 'mismatch']);
const wrongState = wrong.paths[1].frames.find(f => f.id === 'cancel');
assert.ok(wrongState.image);
assert.deepEqual(wrongState.checks.map(c => [c.label, c.expected, c.actual]), [['Layer', 'Draft', 'Discard me']]);

const long = await template('pdfjs');
const flow = long.flows[0];
const pages = Array.from({ length: 14 }, (_, i) => 'page-' + (i + 1));
flow.title = 'Read a fourteen-page document';
flow.steps = Object.fromEntries(pages.map((id, i) => [id, { title: 'Read page ' + (i + 1),
  actions: i ? [{ click: '#next' }] : [], expect: { Page: String(i + 1) } }]));
flow.steps.jump = { title: 'Jump to page thirteen', actions: [{ fill: '#pageNumber', value: '13' }, { press: '#pageNumber', value: 'Enter' }], expect: { Page: '13' } };
flow.paths = [{ id: 'main', title: 'Read every page', steps: pages }, { id: 'jump', title: 'Skip to the conclusion', steps: [pages[0], 'jump', pages.at(-1)] }];
const length = await run('long-route', long, ['verified', 'verified']);
assert.deepEqual(length.paths.map(p => p.frames.length), [14, 3]);
