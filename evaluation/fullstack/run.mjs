import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { gitea, pocketbase } from './journeys.mjs';

const [packageDir, sessionFile, outputDir, count = '10'] = process.argv.slice(2);
const rounds = Number(count);
if (!outputDir || !Number.isSafeInteger(rounds) || rounds < 1) {
  throw Error('Usage: node run.mjs <installed flow-atlas> <fixture session.json> <new output directory> [rounds]');
}
const pkg = resolve(packageDir), output = resolve(outputDir);
const session = JSON.parse(await readFile(sessionFile, 'utf8'));
for (const target of [session.gitea, session.pocketbase]) {
  const url = new URL(target.url);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw Error('Expected loopback fixtures.');
}
await mkdir(output);
const results = {
  version: JSON.parse(await readFile(join(pkg, 'package.json'), 'utf8')).version,
  node: process.version, platform: process.platform, arch: process.arch, releases: session.versions, rounds, runs: [], controls: []
};
const command = promisify(execFile);
const env = { ...process.env, FLOW_WATCH: '0' };
for (const key of ['FLOW_ATLAS_CONFIG', 'FLOW_EVIDENCE_DIR', 'FLOW_RECORDINGS_DIR', 'PORTFOLIO_DIR']) delete env[key];

async function api(url, auth, method = 'GET', data) {
  const res = await fetch(url, {
    method, headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: data === undefined ? undefined : JSON.stringify(data), signal: AbortSignal.timeout(10000)
  });
  if (!res.ok) throw Error(method + ' ' + new URL(url).pathname + ' returned ' + res.status);
  return res.status === 204 ? null : res.json();
}

const forge = session.gitea, pocket = session.pocketbase;
const basic = 'Basic ' + Buffer.from(forge.user + ':' + forge.password).toString('base64');
const issues = forge.url + '/api/v1/repos/' + forge.repo + '/issues';
const records = pocket.url + '/api/collections/releases/records';
const { token } = await api(pocket.url + '/api/collections/_superusers/auth-with-password', '', 'POST',
  { identity: pocket.user, password: pocket.password });
const listRecords = async () => {
  const page = await api(records + '?perPage=100', token);
  if (page.totalItems !== page.items.length) throw Error('Unexpected fixture record count.');
  return page.items;
};

async function prepare(name, mode) {
  const fault = mode === 'wrong-action';
  if (name === 'gitea') {
    const issue = await api(issues, basic, 'POST', { title: 'Review release notes', body: 'Confirm the release summary.' });
    return { config: gitea(forge, issue.number, fault), backend: async () => {
      const url = issues + '/' + issue.number;
      const [saved, comments] = await Promise.all([api(url, basic), api(url + '/comments', basic)]);
      return { state: saved.state, title: saved.title, comments: comments.map(c => c.body) };
    } };
  }
  const rows = await listRecords();
  const seed = rows.find(r => r.id === pocket.record);
  if (seed?.title !== 'Release notes' || seed?.stage !== 'draft') throw Error('The fixture seed did not match.');
  const created = rows.filter(r => r.id !== seed.id);
  if (created.some(r => !['Release candidate', 'Migration guide', 'Discarded candidate'].includes(r.title))) {
    throw Error('Unrecognized record in the fixture collection.');
  }
  for (const row of created) await api(records + '/' + row.id, token, 'DELETE');
  const config = pocketbase(pocket, { fault, reordered: mode.endsWith('-order'), wholeList: mode === 'whole-list-order' });
  return { config, backend: async () => {
    const rows = await listRecords();
    return rows.map(r => [r.title, r.stage]).sort(([a], [b]) => a.localeCompare(b));
  } };
}

const normalComments = ['Release summary approved.', 'Link the migration guide.', 'Ready for publication.'];
function expectedBackend(name, fault) {
  if (name === 'gitea') return { state: fault ? 'open' : 'closed', title: 'Published release notes', comments: normalComments };
  const rows = [['Migration guide', 'review'], ['Release candidate', 'approved'], ['Release notes', 'draft']];
  return fault ? [['Discarded candidate', 'review'], ...rows] : rows;
}

const previousIDs = new Map();
async function capture(name, round, mode = 'baseline') {
  const fault = mode === 'wrong-action';
  const wideCheck = mode === 'whole-list-order';
  const dir = join(output, mode === 'baseline' ? name : name + '-' + mode);
  await mkdir(dir, { recursive: true });
  const { config, backend } = await prepare(name, mode);
  if (fault) config.name = (name === 'gitea' ? 'Gitea' : 'PocketBase') + ' wrong action';
  const flow = config.flows[0], configFile = join(dir, 'flow-atlas.config.json');
  const evidence = join(dir, '.flow-atlas', 'evidence');
  await writeFile(configFile, JSON.stringify(config, null, 2));
  const start = performance.now();
  let code = 0, diagnostic;
  try {
    await command(process.execPath, [join(pkg, 'capture.mjs')], { cwd: dir, env, windowsHide: true, timeout: 120000 });
  } catch (error) {
    code = error.code ?? error.signal;
    diagnostic = (error.stderr || '').split(/\r?\n/).find(line => /Error|Timeout/.test(line));
  } finally {
    for (const action of flow.steps['sign-in'].actions) {
      if (action.value === session[name].password) action.value = '<fixture password>';
    }
    await writeFile(configFile, JSON.stringify(config, null, 2) + '\n');
  }
  const ms = Math.round(performance.now() - start);
  const report = await readFile(join(evidence, 'report.json'), 'utf8').then(JSON.parse).catch(e => {
    if (e.code !== 'ENOENT') throw e;
    return null;
  });
  const fresh = Boolean(report && report.id !== previousIDs.get(dir));
  if (fresh) previousIDs.set(dir, report.id);
  const scenarios = fresh ? report.flows[0].scenarios : [];
  const frames = scenarios.flatMap(s => s.frames);
  const outcomes = scenarios.map(s => s.status);
  let images = 0;
  for (const frame of frames.filter(f => f.image)) {
    const match = /^\/evidence\/images\/([0-9a-f]{24})\.jpg$/.exec(frame.image);
    if (!match) continue;
    const bytes = await readFile(join(evidence, 'images', match[1] + '.jpg'));
    if (bytes.length > 4 && bytes.readUInt16BE() === 0xffd8 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9 &&
        createHash('sha256').update(bytes).digest('hex').startsWith(match[1])) images++;
  }
  const saved = await backend();
  const backendMatches = JSON.stringify(saved) === JSON.stringify(expectedBackend(name, fault));
  const ordered = scenarios.length === flow.paths.length && flow.paths.every((path, i) =>
    path.id === scenarios[i].id && JSON.stringify(path.steps) === JSON.stringify(scenarios[i].frames.map(f => f.id)));
  const result = { name, round, ms, code, fresh, ordered, outcomes, verified: frames.filter(f => f.status === 'verified').length,
    images, changes: fresh ? report.changes.length : null, backendMatches };
  if (report) results.browser = report.browser;
  if (diagnostic) result.diagnostic = diagnostic;
  result.firstProblems = scenarios.flatMap(s => {
    const frame = s.frames.find(f => f.status !== 'verified');
    return frame ? [{ path: s.id, step: frame.id, status: frame.status, reason: frame.reason,
      checks: frame.checks.filter(c => !c.passed), remaining: s.frames.slice(s.frames.indexOf(frame) + 1).map(f => f.status) }] : [];
  });
  if (!result.firstProblems.length) delete result.firstProblems;
  if (mode !== 'baseline' || !backendMatches) result.backend = saved;
  const capturedFrames = frames.filter(f => f.status !== 'unverified');
  const expectedProblem = name === 'gitea' ? ['publish', 'close', 'State', 'Closed', 'Open'] :
    ['discard', 'discard', 'Count', wideCheck ? 'Total: 3' : 'Total: 0', wideCheck ? 'Total: 2' : 'Total: 1'];
  const problem = result.firstProblems?.[0];
  const caught = result.firstProblems?.length === 1 && problem.path === expectedProblem[0] && problem.step === expectedProblem[1] &&
    problem.status === 'mismatch' && problem.remaining.every(s => s === 'unverified') &&
    problem.checks.some(c => c.label === expectedProblem[2] && c.expected === expectedProblem[3] && c.actual === expectedProblem[4]);
  result.pass = fresh && ordered && backendMatches && images === capturedFrames.length &&
    (fault || wideCheck ? code === 1 && caught && scenarios.filter(s => s.id !== problem.path).every(s => s.status === 'verified') :
      code === 0 && outcomes.every(s => s === 'verified') && result.changes === 0);
  console.log(name, round, result.pass ? 'pass' : 'FAIL', result.verified + '/' + frames.length, ms + 'ms');
  return result;
}

for (let round = 1; round <= rounds; round++) {
  results.runs.push(...await Promise.all(['gitea', 'pocketbase'].map(name => capture(name, round))));
  await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
}
results.controls = await Promise.all(['gitea', 'pocketbase'].map(name => capture(name, 'wrong-action', 'wrong-action')));
for (const mode of ['whole-list-order', 'record-order']) results.controls.push(await capture('pocketbase', mode, mode));
await writeFile(join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
if ([...results.runs, ...results.controls].some(run => !run.pass)) process.exitCode = 1;
