import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import {
  capture,
  clearBaseline,
  pinBaseline,
  readBaseline,
  readReport,
  reconcileReportBaseline,
  saveBaseline,
  unpinBaseline
} from '../lib/capture.mjs';
import { loadConfig, parseCliArgs, project } from '../lib/config.mjs';

const exec = promisify(execFile);

function cleanEnv() {
  const env = { ...process.env };
  for (const key of ['FLOW_ATLAS_CONFIG', 'PORTFOLIO_DIR', 'FLOW_RECORDINGS_DIR', 'FLOW_EVIDENCE_DIR']) {
    delete env[key];
  }
  return env;
}

function createMockBrowser(getState) {
  return {
    version: () => '130.0.0-mock',
    async newContext() {
      return {
        async newPage() {
          let stepIndex = 0;
          let pageUrl = 'http://127.0.0.1:3000/';
          const root = {
            waitFor: async () => {},
            locator: () => ({
              waitFor: async () => {},
              click: async () => { stepIndex++; }
            }),
            scrollIntoViewIfNeeded: async () => {},
            evaluate: async () => {
              const state = getState(stepIndex, pageUrl);
              return state.facts ? { ...state.facts } : {};
            },
            screenshot: async () => Buffer.from(getState(stepIndex, pageUrl).image)
          };
          return {
            setDefaultTimeout() {},
            url: () => pageUrl,
            goto: async targetUrl => { pageUrl = targetUrl; return { ok: () => true, status: () => 200 }; },
            locator: () => root,
            evaluate: async () => {},
            isClosed: () => false,
            close: async () => {}
          };
        },
        close: async () => {}
      };
    }
  };
}

function sampleReport(captured = '2026-01-01T10:00:00.000Z') {
  return {
    version: 1,
    id: 'report-1',
    captured,
    previous: '2026-01-01T09:00:00.000Z',
    baseline: null,
    browser: 'Chromium 130.0.0-mock',
    flows: [{
      id: 'checkout',
      title: 'Checkout',
      path: '/',
      captured,
      previous: '2026-01-01T09:00:00.000Z',
      baseline: null,
      changes: [{ flow: 'checkout', scenario: 'main', frame: 'done', label: 'Behavior changed', fields: [] }],
      source: { fingerprint: 'abc123def456', rules: [] },
      scenarios: [{
        id: 'main',
        title: 'Checkout',
        status: 'verified',
        frames: [{ id: 'done', title: 'Done', trigger: 'Submit', status: 'verified', facts: { Status: 'Paid' }, checks: [] }]
      }]
    }],
    changes: [{ flow: 'checkout', scenario: 'main', frame: 'done', label: 'Behavior changed', fields: [] }]
  };
}

test('baseline helpers read, save atomically, pin, unpin, and clear cleanly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-baseline-helpers-'));
  try {
    // Missing baseline & missing report edge cases
    assert.equal(await readBaseline(dir), null);
    await clearBaseline(dir); // no-op when absent
    await assert.rejects(() => saveBaseline(null, dir), /No captured report found/);
    await assert.rejects(() => pinBaseline(dir), /No captured report found/);
    assert.equal(await unpinBaseline(dir), null);

    // Explicit saveBaseline writes atomically with no leftover temp files
    const initial = sampleReport('2026-01-01T10:00:00.000Z');
    await saveBaseline(initial, dir);
    assert.deepEqual(await readBaseline(dir), initial);
    const filesAfterSave = await readdir(dir);
    assert.deepEqual(filesAfterSave, ['baseline.json']);

    // clearBaseline deletes baseline.json
    await clearBaseline(dir);
    assert.equal(await readBaseline(dir), null);
    assert.equal(existsSync(join(dir, 'baseline.json')), false);

    // saveBaseline with null report reads report.json from evidenceDir
    await writeFile(join(dir, 'report.json'), JSON.stringify(initial, null, 2) + '\n');
    await saveBaseline(null, dir);
    assert.deepEqual(await readBaseline(dir), initial);
    await clearBaseline(dir);

    // pinBaseline pins current report, clears changes, writes baseline.json and updates report.json
    const pinned = await pinBaseline(dir);
    assert.notEqual(pinned.id, initial.id);
    assert.equal(pinned.captured, initial.captured);
    assert.equal(pinned.baseline, initial.captured);
    assert.equal(pinned.previous, initial.captured);
    assert.deepEqual(pinned.changes, []);
    assert.equal(pinned.flows[0].baseline, initial.captured);
    assert.equal(pinned.flows[0].previous, initial.captured);
    assert.deepEqual(pinned.flows[0].changes, []);

    const storedBaseline = await readBaseline(dir);
    const storedReport = await readReport(dir, null);
    assert.deepEqual(storedBaseline, pinned);
    assert.deepEqual(storedReport, pinned);
    const filesAfterPin = (await readdir(dir)).sort();
    assert.deepEqual(filesAfterPin, ['baseline.json', 'report.json']);

    // unpinBaseline removes baseline.json and clears stale baseline/previous/changes on report.json
    const unpinned = await unpinBaseline(dir);
    assert.equal(await readBaseline(dir), null);
    assert.notEqual(unpinned.id, pinned.id);
    assert.equal(unpinned.baseline, null);
    assert.equal(unpinned.previous, null);
    assert.deepEqual(unpinned.changes, []);
    assert.equal(unpinned.flows[0].baseline, null);
    assert.equal(unpinned.flows[0].previous, null);
    assert.deepEqual(unpinned.flows[0].changes, []);
    const afterUnpin = await readReport(dir, null);
    assert.equal(afterUnpin.baseline, null);
    assert.equal(afterUnpin.previous, null);
    assert.deepEqual(afterUnpin.changes, []);
    assert.equal(afterUnpin.flows[0].baseline, null);

    // unpinBaseline preserves legitimate previous-run diffs when no baseline was pinned
    await writeFile(join(dir, 'report.json'), JSON.stringify(initial, null, 2) + '\n');
    const unpinnedWithoutBaseline = await unpinBaseline(dir);
    assert.equal(unpinnedWithoutBaseline.previous, initial.previous);
    assert.deepEqual(unpinnedWithoutBaseline.changes, initial.changes);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('reconcileReportBaseline handles missing, corrupt, and updated baselines coherently', () => {
  const baselineReport = sampleReport('2026-01-01T10:00:00.000Z');
  const current = {
    ...sampleReport('2026-01-01T11:00:00.000Z'),
    baseline: '2026-01-01T10:00:00.000Z',
    previous: '2026-01-01T10:00:00.000Z',
    flows: [{
      ...sampleReport('2026-01-01T11:00:00.000Z').flows[0],
      baseline: '2026-01-01T10:00:00.000Z',
      previous: '2026-01-01T10:00:00.000Z',
      scenarios: [{
        id: 'main',
        title: 'Checkout',
        status: 'verified',
        frames: [{ id: 'done', title: 'Done', trigger: 'Submit', status: 'verified', facts: { Status: 'Refunded' }, checks: [] }]
      }]
    }]
  };

  // Missing or malformed baseline clears stale pinned metadata and diffs
  for (const badBaseline of [null, {}, { captured: '2026-01-01T10:00:00.000Z' }]) {
    const cleared = reconcileReportBaseline(current, badBaseline);
    assert.equal(cleared.baseline, null);
    assert.equal(cleared.previous, null);
    assert.deepEqual(cleared.changes, []);
    assert.equal(cleared.flows[0].baseline, null);
    assert.equal(cleared.flows[0].previous, null);
    assert.deepEqual(cleared.flows[0].changes, []);
  }

  // Unpinned report without baseline passes through untouched
  const unpinned = sampleReport('2026-01-01T12:00:00.000Z');
  assert.equal(reconcileReportBaseline(unpinned, null), unpinned);

  // Out-of-sync baseline recomputes diffs against the supplied baseline
  const reconciled = reconcileReportBaseline(unpinned, {
    ...baselineReport,
    captured: '2026-01-01T08:00:00.000Z',
    flows: [{
      ...baselineReport.flows[0],
      captured: '2026-01-01T08:00:00.000Z',
      scenarios: [{
        id: 'main',
        title: 'Checkout',
        status: 'verified',
        frames: [{ id: 'done', title: 'Done', trigger: 'Submit', status: 'verified', facts: { Status: 'Pending' }, checks: [] }]
      }]
    }]
  });
  assert.equal(reconciled.baseline, '2026-01-01T08:00:00.000Z');
  assert.equal(reconciled.previous, '2026-01-01T08:00:00.000Z');
  assert.equal(reconciled.changes.length, 1);
  assert.ok(reconciled.changes[0].fields.some(f => f.name === 'Status' && f.from === 'Pending' && f.to === 'Paid'));
});

test('partial-flow capture with saveBaseline preserves other flows in baseline.json and report diffs', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-baseline-partial-'));
  try {
    const configPath = join(dir, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'Multi-flow project',
      baseURL: 'http://127.0.0.1:3000/',
      checkpointTimeout: 100,
      flows: [
        { id: 'flowA', title: 'Flow A', path: '/a', observe: { Status: 'output' }, steps: { view: { title: 'View A', expect: { Status: 'A1' } } } },
        { id: 'flowB', title: 'Flow B', path: '/b', observe: { Status: 'output' }, steps: { view: { title: 'View B', expect: { Status: 'B1' } } } }
      ]
    }));
    const projectTarget = loadConfig(configPath);
    const evidenceDir = join(projectTarget.dataDir, 'evidence');

    let statusA = 'A1';
    let statusB = 'B1';
    const browser = createMockBrowser((_step, pageUrl) => (
      pageUrl.endsWith('/a')
        ? { facts: { Status: statusA }, image: 'img-' + statusA }
        : { facts: { Status: statusB }, image: 'img-' + statusB }
    ));

    // Pin initial baseline for both flows
    const run1 = await capture({ url: projectTarget.baseURL, projectTarget, evidenceDir, saveBaseline: true, browser });
    const flowBInitialCaptured = run1.flows.find(f => f.id === 'flowB').captured;

    // Mutate both flows and capture both (without pinning)
    await delay(5);
    statusA = 'A2';
    statusB = 'B2';
    const run2 = await capture({ url: projectTarget.baseURL, projectTarget, evidenceDir, browser });
    assert.equal(run2.flows.find(f => f.id === 'flowA').changes.length, 1);
    assert.equal(run2.flows.find(f => f.id === 'flowB').changes.length, 1);

    // Partial-flow re-pin of ONLY flowA must preserve flowB's baseline and diff
    await delay(5);
    const run3 = await capture({
      url: projectTarget.baseURL,
      ids: ['flowA'],
      projectTarget,
      evidenceDir,
      saveBaseline: true,
      browser
    });
    const flowAReport = run3.flows.find(f => f.id === 'flowA');
    const flowBReport = run3.flows.find(f => f.id === 'flowB');
    assert.deepEqual(flowAReport.changes, []);
    assert.equal(flowBReport.baseline, flowBInitialCaptured);
    assert.equal(flowBReport.changes.length, 1);
    assert.ok(flowBReport.changes[0].fields.some(f => f.name === 'Status' && f.from === 'B1' && f.to === 'B2'));

    const storedBaseline = await readBaseline(evidenceDir);
    const flowBBaseline = storedBaseline.flows.find(f => f.id === 'flowB');
    const flowABaseline = storedBaseline.flows.find(f => f.id === 'flowA');
    assert.equal(flowABaseline.scenarios[0].frames[0].facts.Status, 'A2');
    assert.equal(flowBBaseline.captured, flowBInitialCaptured);
    assert.equal(flowBBaseline.scenarios[0].frames[0].facts.Status, 'B1');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('capture pins baseline with saveBaseline, compares against pinned baseline, and reverts after unpinBaseline', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-baseline-capture-'));
  try {
    const configPath = join(dir, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'Approval flow',
      baseURL: 'http://127.0.0.1:3000/',
      checkpointTimeout: 100,
      flows: [{
        id: 'approval',
        title: 'Submit approval',
        path: '/',
        observe: { Status: 'output' },
        steps: {
          draft: { title: 'Draft', expect: { Status: 'Draft' } },
          done: { title: 'Submitted', actions: [{ click: 'button' }], expect: { Status: 'Approved' } }
        }
      }]
    }));
    const projectTarget = loadConfig(configPath);
    const evidenceDir = join(projectTarget.dataDir, 'evidence');

    let doneStatus = 'Approved';
    let doneImage = 'approved-v1';
    const browser = createMockBrowser(step => (
      step === 0
        ? { facts: { Status: 'Draft' }, image: 'draft-v1' }
        : { facts: { Status: doneStatus }, image: doneImage }
    ));

    // Run 1: capture and pin baseline
    const run1 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      saveBaseline: true,
      browser
    });
    assert.equal(run1.baseline, run1.captured);
    assert.equal(run1.previous, run1.captured);
    assert.deepEqual(run1.changes, []);
    assert.equal(run1.flows[0].baseline, run1.flows[0].captured);
    assert.equal((await readBaseline(evidenceDir))?.captured, run1.captured);

    // Run 2: mutate behavior; diff compares against pinned baseline
    await delay(5);
    doneStatus = 'Escalated';
    doneImage = 'escalated-v2';
    const run2 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run2.baseline, run1.captured);
    assert.equal(run2.previous, run1.captured);
    assert.equal(run2.changes.length, 1);
    assert.equal(run2.changes[0].frame, 'done');
    assert.equal(run2.changes[0].label, 'Behavior changed');
    assert.equal(run2.changes[0].visualChanged, true);
    assert.ok(run2.changes[0].fields.some(f => f.name === 'Status' && f.from === 'Approved' && f.to === 'Escalated'));

    // Run 3: repeat identical mutated state; diff STILL compares against pinned baseline (not run 2)
    await delay(5);
    const run3 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run3.baseline, run1.captured);
    assert.equal(run3.previous, run1.captured);
    assert.equal(run3.changes.length, 1);
    assert.ok(run3.changes[0].fields.some(f => f.name === 'Status' && f.from === 'Approved' && f.to === 'Escalated'));

    // Unpin baseline, then verify subsequent runs compare against previous run
    await unpinBaseline(evidenceDir);
    assert.equal(await readBaseline(evidenceDir), null);

    // Run 4: same state as run 3 -> no changes against previous run
    await delay(5);
    const run4 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run4.baseline, null);
    assert.equal(run4.previous, run3.captured);
    assert.deepEqual(run4.changes, []);

    // Run 5: new state -> compares against run 4 ('Escalated' -> 'Resolved'), not run 1
    await delay(5);
    doneStatus = 'Resolved';
    doneImage = 'resolved-v3';
    const run5 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run5.baseline, null);
    assert.equal(run5.previous, run4.captured);
    assert.equal(run5.changes.length, 1);
    assert.ok(run5.changes[0].fields.some(f => f.name === 'Status' && f.from === 'Escalated' && f.to === 'Resolved'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('visual-first flow comparison against pinned baseline detects visual image changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-baseline-visual-'));
  try {
    const configPath = join(dir, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'Visual journey',
      baseURL: 'http://127.0.0.1:3000/',
      flows: [{
        id: 'landing',
        title: 'Landing visual',
        path: '/',
        observe: {},
        steps: {
          hero: { title: 'Hero' },
          cta: { title: 'After click', actions: [{ click: 'button' }] }
        }
      }]
    }));
    const projectTarget = loadConfig(configPath);
    const evidenceDir = join(projectTarget.dataDir, 'evidence');

    let ctaImage = 'visual-cta-v1';
    const browser = createMockBrowser(step => (
      step === 0
        ? { image: 'visual-hero-v1' }
        : { image: ctaImage }
    ));

    // Pin initial visual baseline
    const run1 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      saveBaseline: true,
      browser
    });
    assert.equal(run1.flows[0].scenarios[0].status, 'verified');
    assert.deepEqual(run1.changes, []);

    // Unchanged pixels produce no diff
    await delay(5);
    const run2 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run2.baseline, run1.captured);
    assert.deepEqual(run2.changes, []);

    // Changed pixels emit a Visual change against the pinned baseline
    await delay(5);
    ctaImage = 'visual-cta-v2';
    const run3 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run3.baseline, run1.captured);
    assert.equal(run3.changes.length, 1);
    assert.equal(run3.changes[0].frame, 'cta');
    assert.equal(run3.changes[0].label, 'Visual change');
    assert.equal(run3.changes[0].visualChanged, true);
    assert.deepEqual(run3.changes[0].fields, []);
    assert.notEqual(run3.changes[0].beforeImage, run3.changes[0].afterImage);

    // Repeating the changed pixels keeps reporting the Visual change against pinned baseline
    await delay(5);
    const run4 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      browser
    });
    assert.equal(run4.changes.length, 1);
    assert.equal(run4.changes[0].label, 'Visual change');

    // Re-pinning with saveBaseline clears changes and advances baseline.json
    await delay(5);
    const run5 = await capture({
      url: projectTarget.baseURL,
      projectTarget,
      evidenceDir,
      saveBaseline: true,
      browser
    });
    assert.equal(run5.baseline, run5.captured);
    assert.deepEqual(run5.changes, []);
    assert.equal((await readBaseline(evidenceDir))?.captured, run5.captured);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('parseCliArgs and CLI bin handle baseline, --clear, and capture --save-baseline', async () => {
  assert.deepEqual(parseCliArgs(['baseline']), {
    command: 'baseline',
    positionals: [],
    values: {}
  });
  assert.deepEqual(parseCliArgs(['baseline', '--clear', '--config', 'app.json']), {
    command: 'baseline',
    positionals: [],
    values: { clear: true, config: 'app.json' }
  });
  assert.deepEqual(parseCliArgs(['capture', '--save-baseline', '--config', 'app.json', 'checkout']), {
    command: 'capture',
    positionals: ['checkout'],
    values: { 'save-baseline': true, config: 'app.json' }
  });

  const cli = join(project, 'bin', 'flow-atlas.mjs');
  const env = cleanEnv();

  const { stdout: helpOut } = await exec(process.execPath, [cli, '--help'], { env, windowsHide: true });
  assert.match(helpOut, /flow-atlas baseline \[--config <file>\] \[--clear\]/);
  assert.match(helpOut, /flow-atlas capture \[--config <file>\] \[--save-baseline\] \[flowId\.\.\.\]/);

  // Invalid flag combinations exit non-zero
  for (const args of [
    ['baseline', '--save-baseline'],
    ['baseline', 'unexpected-arg'],
    ['capture', '--clear'],
    ['init', '--clear'],
    ['export', '--save-baseline']
  ]) {
    await assert.rejects(() => exec(process.execPath, [cli, ...args], { env, windowsHide: true }));
  }

  // Real CLI execution of `flow-atlas baseline` and `flow-atlas baseline --clear`
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-baseline-cli-'));
  try {
    const configPath = join(dir, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'CLI baseline test',
      baseURL: 'http://127.0.0.1:3000/',
      flows: [{ id: 'checkout', title: 'Checkout', steps: { done: { title: 'Done' } } }]
    }));
    const evidenceDir = join(dir, '.flow-atlas', 'evidence');

    // Without a captured report, `baseline` exits 1 with a helpful message
    await assert.rejects(
      () => exec(process.execPath, [cli, 'baseline', '--config', configPath], { env, windowsHide: true }),
      err => /No captured report found/.test(err.stderr)
    );

    // Clearing when no baseline or report exists exits 0 cleanly
    const { stdout: clearEmptyOut } = await exec(
      process.execPath,
      [cli, 'baseline', '--config', configPath, '--clear'],
      { env, windowsHide: true }
    );
    assert.match(clearEmptyOut, /Cleared pinned baseline/);

    // Seed a report.json and pin it via CLI
    await mkdir(evidenceDir, { recursive: true });
    const seeded = sampleReport('2026-02-01T12:00:00.000Z');
    await writeFile(join(evidenceDir, 'report.json'), JSON.stringify(seeded, null, 2) + '\n');

    const { stdout: pinOut } = await exec(
      process.execPath,
      [cli, 'baseline', '--config', configPath],
      { env, windowsHide: true }
    );
    assert.match(pinOut, /Pinned baseline \(2026-02-01T12:00:00\.000Z\)/);
    assert.equal(existsSync(join(evidenceDir, 'baseline.json')), true);
    const pinnedDisk = JSON.parse(await readFile(join(evidenceDir, 'baseline.json'), 'utf8'));
    assert.equal(pinnedDisk.baseline, '2026-02-01T12:00:00.000Z');

    // Clear pinned baseline via CLI
    const { stdout: clearOut } = await exec(
      process.execPath,
      [cli, 'baseline', '--config', configPath, '--clear'],
      { env, windowsHide: true }
    );
    assert.match(clearOut, /Cleared pinned baseline/);
    assert.equal(existsSync(join(evidenceDir, 'baseline.json')), false);
    const clearedReport = JSON.parse(await readFile(join(evidenceDir, 'report.json'), 'utf8'));
    assert.equal(clearedReport.baseline, null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
