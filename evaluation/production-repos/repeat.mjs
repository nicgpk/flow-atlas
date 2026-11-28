import { execFile } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const [packageDir, targetURL, outputDir, count = '10'] = process.argv.slice(2);
const rounds = Number(count);
if (!packageDir || !targetURL || !outputDir || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw Error('Usage: node repeat.mjs <installed flow-atlas directory> <local fixture URL> <new results directory> [rounds]');
}
const base = new URL(targetURL);
if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)) throw Error('This suite expects locally served release fixtures.');
const pkg = resolve(packageDir);
const version = JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version;
const output = resolve(outputDir);
await mkdir(output, { recursive: true });
const projects = join(output, 'projects');
await mkdir(projects);
const exec = promisify(execFile);
const env = { ...process.env, FLOW_WATCH: '0' };
for (const key of ['FLOW_ATLAS_CONFIG', 'FLOW_EVIDENCE_DIR', 'FLOW_RECORDINGS_DIR', 'PORTFOLIO_DIR']) delete env[key];

const apps = [];
for (const name of ['pdfjs', 'tiddlywiki', 'svgedit']) {
  const dir = join(projects, name);
  const config = JSON.parse(await readFile(new URL(name + '.json', import.meta.url), 'utf8'));
  config.baseURL = base.href;
  await mkdir(dir);
  await writeFile(join(dir, 'flow-atlas.config.json'), JSON.stringify(config, null, 2));
  apps.push({ name, dir, flow: config.flows[0], runs: [] });
}

async function measure(app) {
  const start = performance.now();
  let code = 0, diagnostic = '';
  try {
    await exec(process.execPath, [join(pkg, 'capture.mjs')], { cwd: app.dir, env, windowsHide: true, timeout: 120000 });
  } catch (error) {
    code = error.code ?? error.signal;
    const lines = (error.stderr || error.stdout || error.message).replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
    const timeout = lines.find(line => line.includes('Timeout') && line.includes('exceeded'));
    const waiting = lines.find(line => line.includes('waiting for locator'));
    diagnostic = timeout ? [timeout.trim(), waiting?.trim()].filter(Boolean).join(' ') :
      (lines.find(line => /^(Error|TypeError):/.test(line)) || error.message).split('\n')[0];
  }
  const ms = Math.round(performance.now() - start);
  const evidence = join(app.dir, '.flow-atlas', 'evidence');
  const report = await readFile(join(evidence, 'report.json'), 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  const fresh = Boolean(report && report.id !== app.lastReport);
  const scenarios = fresh ? report.flows[0].scenarios : [];
  const frames = scenarios.flatMap(s => s.frames);
  let images = 0;
  for (const f of frames) {
    const name = /^\/evidence\/images\/([a-f0-9]{24}\.jpg)$/.exec(f.image || '')?.[1];
    if (!name) continue;
    const bytes = await readFile(join(evidence, 'images', name));
    if (bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9) images++;
  }
  const complete = scenarios.length === app.flow.paths.length && app.flow.paths.every(path => {
    const actual = scenarios.find(s => s.id === path.id);
    return actual?.status === 'verified' && actual.frames.length === path.steps.length &&
      path.steps.every((id, i) => actual.frames[i].id === id && actual.frames[i].status === 'verified');
  });
  const run = { ms, code, fresh, verified: fresh && !code && complete && images === frames.length,
    paths: scenarios.filter(s => s.status === 'verified').length, frames: frames.filter(f => f.status === 'verified').length,
    images, changes: fresh ? report.changes.length : null };
  if (!run.verified) run.diagnostic = [diagnostic, ...frames.filter(f => f.reason).map(f => f.reason)].filter(Boolean).join('\n');
  if (fresh) { app.lastReport = report.id; app.browser = report.browser; }
  app.runs.push(run);
}

for (let round = 1; round <= rounds; round++) {
  await Promise.all(apps.map(measure));
  console.log('Round', round, apps.map(a => a.name + ' ' + (a.runs.at(-1).verified ? 'pass' : 'FAIL')).join(' | '));
}
const result = { version, node: process.version, platform: process.platform, architecture: process.arch, rounds,
  apps: Object.fromEntries(apps.map(a => [a.name, { browser: a.browser, runs: a.runs }])) };
await writeFile(join(output, 'repeat.json'), JSON.stringify(result, null, 2) + '\n');
if (apps.some(a => a.runs.some(r => !r.verified || r.changes !== 0))) process.exitCode = 1;
