import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from '../lib/capture.mjs';
import { project } from '../lib/config.mjs';
import { recordFlow } from '../lib/record.mjs';

function cleanEnv() {
  const env = { ...process.env, FLOW_WATCH: '0' };
  for (const key of ['FLOW_ATLAS_CONFIG', 'PORTFOLIO_DIR', 'FLOW_RECORDINGS_DIR', 'FLOW_EVIDENCE_DIR']) {
    delete env[key];
  }
  return env;
}

async function freePort() {
  const holder = createNetServer();
  holder.listen(0, '127.0.0.1');
  await once(holder, 'listening');
  const { port } = holder.address();
  holder.close();
  await once(holder, 'close');
  return port;
}

async function waitFor(check, message, timeout = 30000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(150);
  } while (Date.now() < deadline);
  throw Error('Timed out ' + message);
}

test('recordFlow records visual-first steps, supports Cancel, branches with pathId, and verifies via capture', { timeout: 90000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-v02-record-'));
  const prevEvidenceEnv = process.env.FLOW_EVIDENCE_DIR;
  let app;
  try {
    delete process.env.FLOW_EVIDENCE_DIR;
    const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Checkout</title></head>
<body>
  <main id="checkout">
    <h1>Checkout</h1>
    <label for="email">Email</label>
    <input id="email" type="email" aria-label="Email">
    <button type="button" data-testid="continue">Continue</button>
    <button type="button" data-testid="pay" hidden>Pay now</button>
    <button type="button" data-testid="promo">Apply promo</button>
    <output id="status">Cart ready</output>
  </main>
  <script>
    const email = document.querySelector('#email');
    const status = document.querySelector('#status');
    const pay = document.querySelector('[data-testid="pay"]');
    document.querySelector('[data-testid="continue"]').addEventListener('click', () => {
      status.textContent = 'Reviewing for ' + (email.value || 'guest');
      pay.hidden = false;
    });
    pay.addEventListener('click', () => {
      status.textContent = 'Order confirmed';
    });
    document.querySelector('[data-testid="promo"]').addEventListener('click', () => {
      status.textContent = 'Promo applied for ' + (email.value || 'guest');
    });
  </script>
</body>
</html>`;

    app = createServer((req, res) => {
      if (req.url === '/checkout') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
        return;
      }
      res.writeHead(404).end();
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const baseUrl = 'http://127.0.0.1:' + app.address().port;
    const configPath = join(scratch, 'flow-atlas.config.json');

    // 1. Record main path using HUD "+ Capture step" and "Save & finish"
    const mainResult = await recordFlow({
      url: baseUrl + '/checkout',
      configPath,
      flowId: 'checkout',
      title: 'Checkout flow',
      headless: true,
      progress: () => {},
      onPage: async page => {
        const hud = page.locator('[data-flow-atlas-hud]');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 0 pending actions' }).waitFor();

        await page.locator('#email').fill('ada@example.com');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 1 pending action' }).waitFor();

        await page.locator('[data-testid="continue"]').click();
        await hud.locator('[data-status]').filter({ hasText: '1 step · 2 pending actions' }).waitFor();

        await hud.locator('[data-title]').fill('Review order');
        await hud.locator('[data-capture]').click();
        await hud.locator('[data-status]').filter({ hasText: '2 steps · 0 pending actions' }).waitFor();

        await page.locator('[data-testid="pay"]').click();
        await hud.locator('[data-status]').filter({ hasText: '2 steps · 1 pending action' }).waitFor();

        await hud.locator('[data-title]').fill('Order confirmed');
        await hud.locator('[data-save]').click();
      }
    });

    assert.equal(mainResult.saved, true);
    assert.equal(mainResult.cancelled, false);
    assert.equal(mainResult.flowId, 'checkout');
    assert.equal(mainResult.branchId, 'main');
    assert.equal(mainResult.stepCount, 3);

    const savedText = await readFile(configPath, 'utf8');
    const savedConfig = JSON.parse(savedText);
    assert.equal(savedConfig.baseURL, baseUrl + '/');
    assert.equal(savedConfig.flows.length, 1);
    const [recordedFlow] = savedConfig.flows;
    assert.equal(recordedFlow.id, 'checkout');
    assert.equal(recordedFlow.title, 'Checkout flow');
    assert.equal(recordedFlow.path, '/checkout');
    assert.equal(recordedFlow.observe, undefined);
    assert.deepEqual(recordedFlow.paths, [
      { id: 'main', title: 'Checkout flow', steps: ['checkout', 'review-order', 'order-confirmed'] }
    ]);
    assert.deepEqual(recordedFlow.steps['review-order'].actions, [
      { fill: '#email', value: 'ada@example.com' },
      { click: '[data-testid="continue"]' }
    ]);
    assert.deepEqual(recordedFlow.steps['order-confirmed'].actions, [
      { click: '[data-testid="pay"]' }
    ]);

    // 2. Cancel via HUD leaves existing flow-atlas.config.json untouched
    const cancelResult = await recordFlow({
      url: baseUrl + '/checkout',
      configPath,
      flowId: 'checkout',
      pathId: 'abandoned',
      title: 'Abandoned branch',
      headless: true,
      progress: () => {},
      onPage: async page => {
        const hud = page.locator('[data-flow-atlas-hud]');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 0 pending actions' }).waitFor();
        await page.locator('#email').fill('cancel@example.com');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 1 pending action' }).waitFor();
        await hud.locator('[data-cancel]').click();
      }
    });
    assert.equal(cancelResult.saved, false);
    assert.equal(cancelResult.cancelled, true);
    assert.equal(await readFile(configPath, 'utf8'), savedText);

    // 3. Record alternate branch with pathId and run headless capture (--capture)
    const branchResult = await recordFlow({
      url: baseUrl + '/checkout',
      configPath,
      flowId: 'checkout',
      pathId: 'promo',
      title: 'Apply promo code',
      capture: true,
      headless: true,
      progress: () => {},
      onPage: async page => {
        const hud = page.locator('[data-flow-atlas-hud]');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 0 pending actions' }).waitFor();

        await page.locator('#email').fill('vip@example.com');
        await hud.locator('[data-status]').filter({ hasText: '1 step · 1 pending action' }).waitFor();

        await page.locator('[data-testid="promo"]').click();
        await hud.locator('[data-status]').filter({ hasText: '1 step · 2 pending actions' }).waitFor();

        await hud.locator('[data-title]').fill('Promo applied');
        await hud.locator('[data-save]').click();
      }
    });

    assert.equal(branchResult.saved, true);
    assert.equal(branchResult.flowId, 'checkout');
    assert.equal(branchResult.branchId, 'promo');
    assert.equal(branchResult.stepCount, 2);

    const branchedConfig = JSON.parse(await readFile(configPath, 'utf8'));
    assert.deepEqual(branchedConfig.flows[0].paths, [
      { id: 'main', title: 'Checkout flow', steps: ['checkout', 'review-order', 'order-confirmed'] },
      { id: 'promo', title: 'Apply promo code', steps: ['checkout', 'promo-applied'] }
    ]);

    assert.ok(branchResult.report);
    assert.equal(branchResult.report.flows.length, 1);
    const [capturedFlow] = branchResult.report.flows;
    assert.deepEqual(capturedFlow.scenarios.map(s => s.id), ['main', 'promo']);
    assert.ok(capturedFlow.scenarios.every(s => s.status === 'verified'));
    const allFrames = capturedFlow.scenarios.flatMap(s => s.frames);
    assert.equal(allFrames.length, 5);
    const evidenceImagesDir = join(scratch, '.flow-atlas', 'evidence', 'images');
    for (const frame of allFrames) {
      assert.equal(frame.status, 'verified');
      assert.match(frame.image, /^\/evidence\/images\/[a-f0-9]{24}\.jpg$/);
      assert.equal(existsSync(join(evidenceImagesDir, basename(frame.image))), true);
    }
  } finally {
    if (prevEvidenceEnv === undefined) delete process.env.FLOW_EVIDENCE_DIR;
    else process.env.FLOW_EVIDENCE_DIR = prevEvidenceEnv;
    if (app) await new Promise(done => app.close(done));
    const path = await realpath(scratch);
    if (dirname(path) === await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-v02-record-')) {
      await rm(path, { recursive: true, force: true });
    }
  }
});

test('pinned baseline workflow works end-to-end through server.mjs and Compare captures UI', { timeout: 90000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-v02-baseline-'));
  let app, viewer, browser;
  try {
    let nextStatus = 'Approved';
    app = createServer((req, res) => {
      if (req.url !== '/review.html') {
        res.writeHead(404).end();
        return;
      }
      const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Release approval</title></head>
<body>
  <main id="widget">
    <h1>Release approval</h1>
    <output id="status">Draft</output>
    <button id="approve" type="button">Approve</button>
  </main>
  <script>
    document.querySelector('#approve').addEventListener('click', () => {
      document.querySelector('#status').textContent = ${JSON.stringify(nextStatus)};
    });
  </script>
</body>
</html>`;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const appBaseUrl = 'http://127.0.0.1:' + app.address().port + '/';

    const configPath = join(scratch, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'Baseline UI check',
      baseURL: appBaseUrl,
      checkpointTimeout: 200,
      flows: [{
        id: 'approval',
        title: 'Release approval',
        path: 'review.html',
        root: '#widget',
        observe: { Status: '#status' },
        steps: {
          draft: { title: 'Draft', expect: { Status: 'Draft' } },
          approved: { title: 'Approved', actions: [{ click: '#approve' }], expect: { Status: 'Approved' } }
        }
      }]
    }));

    const port = await freePort();
    const viewerUrl = 'http://127.0.0.1:' + port;
    viewer = spawn(process.execPath, [join(project, 'server.mjs')], {
      cwd: scratch,
      env: { ...cleanEnv(), PORT: String(port) },
      windowsHide: true,
      stdio: 'ignore'
    });

    const latestReport = () => fetch(viewerUrl + '/api/report').then(r => r.json()).catch(() => null);
    const latestStatus = () => fetch(viewerUrl + '/api/status').then(r => r.json()).catch(() => null);
    const baselineFile = join(scratch, '.flow-atlas', 'evidence', 'baseline.json');

    const initialReport = await waitFor(async () => {
      const [rep, st] = await Promise.all([latestReport(), latestStatus()]);
      return rep?.flows?.length === 1 && st && !st.running ? rep : null;
    }, 'completing initial capture');
    assert.equal(initialReport.baseline, null);
    assert.equal(initialReport.flows[0].scenarios[0].status, 'verified');

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));

    await page.goto(viewerUrl);
    await page.getByRole('heading', { name: 'Release approval' }).waitFor();

    // Open Compare and save current capture as baseline
    await page.locator('#compare').click();
    await page.locator('.baseline-bar').getByText(/No baseline saved yet/).waitFor();
    await page.getByRole('button', { name: 'Save as baseline' }).click();

    await page.locator('.baseline-bar').getByText('Baseline', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Update baseline' }).waitFor();
    await page.getByRole('button', { name: 'Clear baseline' }).waitFor();
    assert.equal(existsSync(baselineFile), true);
    const firstPinned = JSON.parse(await readFile(baselineFile, 'utf8'));
    assert.equal(firstPinned.baseline, firstPinned.captured);

    // Mutate served page and recheck directly from Compare header
    nextStatus = 'Needs sign-off';
    await page.getByRole('button', { name: 'Recheck now' }).click();
    await page.locator('section.changes[aria-label="Changes since the pinned baseline"]').waitFor({ timeout: 20000 });
    await page.locator('.change-grid .comparison-side').filter({ hasText: 'Before' })
      .getByText('Approved', { exact: true }).first().waitFor();
    await page.locator('.change-grid .comparison-side').filter({ hasText: 'Now' })
      .getByText('Needs sign-off', { exact: true }).first().waitFor();
    // Side-by-side is default and Swipe toggle switches cleanly
    await page.getByRole('button', { name: 'Side-by-side' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Side-by-side' }).getAttribute('aria-pressed'), 'true');
    await page.getByRole('button', { name: 'Swipe' }).click();
    assert.equal(await page.locator('[data-diff-pane="slider"]').first().isVisible(), true);
    await page.getByRole('button', { name: 'Side-by-side' }).click();
    await page.waitForFunction(() => !document.querySelector('#capture')?.disabled, { timeout: 20000 });

    // Recheck again with same mutated page: diff remains anchored to pinned baseline
    const beforeSecondRecheck = (await latestReport()).id;
    await page.getByRole('button', { name: 'Recheck now' }).click();
    await waitFor(async () => {
      const [rep, st] = await Promise.all([latestReport(), latestStatus()]);
      return rep && rep.id !== beforeSecondRecheck && st && !st.running ? rep : null;
    }, 'finishing second recheck');
    await page.waitForFunction(() => !document.querySelector('#capture')?.disabled, { timeout: 20000 });
    await page.locator('section.changes[aria-label="Changes since the pinned baseline"]').waitFor();
    await page.locator('.change-grid .comparison-side').filter({ hasText: 'Before' })
      .getByText('Approved', { exact: true }).first().waitFor();
    await page.locator('.change-grid .comparison-side').filter({ hasText: 'Now' })
      .getByText('Needs sign-off', { exact: true }).first().waitFor();

    // Update baseline to the current capture -> changes clear
    await page.getByRole('button', { name: 'Update baseline' }).click();
    await page.locator('.notice h3').filter({ hasText: 'No changes detected' }).waitFor();
    const updatedBaseline = JSON.parse(await readFile(baselineFile, 'utf8'));
    assert.notEqual(updatedBaseline.captured, firstPinned.captured);
    assert.equal(updatedBaseline.flows[0].scenarios[0].frames[1].facts.Status, 'Needs sign-off');

    // Clear baseline -> baseline.json removed and bar reverts to previous-run/latest mode
    await page.getByRole('button', { name: 'Clear baseline' }).click();
    await page.locator('.baseline-bar').getByText(/No baseline saved yet/).waitFor();
    await page.getByRole('button', { name: 'Save as baseline' }).waitFor();
    assert.equal(existsSync(baselineFile), false);
    assert.equal((await latestReport()).baseline, null);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    if (viewer && viewer.exitCode === null) {
      const closed = once(viewer, 'exit');
      viewer.kill();
      await closed;
    }
    if (app) await new Promise(done => app.close(done));
    const path = await realpath(scratch);
    if (dirname(path) === await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-v02-baseline-')) {
      await rm(path, { recursive: true, force: true });
    }
  }
});
