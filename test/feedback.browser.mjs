import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from '../lib/capture.mjs';
import { project } from '../lib/config.mjs';
import { exportWalkthrough } from '../lib/export.mjs';
import { encodePinsTokenSync, feedbackMarkdownPath } from '../lib/feedback.mjs';

function cleanEnv(extra = {}) {
  const env = { ...process.env, FLOW_WATCH: '0', ...extra };
  for (const key of ['FLOW_ATLAS_CONFIG', 'PORTFOLIO_DIR', 'FLOW_RECORDINGS_DIR', 'FLOW_EVIDENCE_DIR', 'FLOW_FEEDBACK_FILE']) {
    if (!Object.hasOwn(extra, key)) delete env[key];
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

test('live viewer captures hit-maps, drops pins persisted to feedback.json, and offline HTML supports interactive pinning', { timeout: 90000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-pin-e2e-'));
  const evidenceDir = join(scratch, 'evidence');
  const feedbackFile = join(scratch, 'feedback.json');
  const recordingsDir = join(scratch, 'recordings');
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  let server;
  let browser;
  try {
    server = spawn(process.execPath, [join(project, 'server.mjs')], {
      cwd: project,
      env: cleanEnv({
        PORT: String(port),
        FLOW_EVIDENCE_DIR: evidenceDir,
        FLOW_FEEDBACK_FILE: feedbackFile,
        FLOW_RECORDINGS_DIR: recordingsDir
      }),
      stdio: ['ignore', 'pipe', 'pipe']
    });

    await waitFor(async () => {
      try {
        const res = await fetch(baseUrl + '/api/status');
        return res.ok;
      } catch { return false; }
    }, 'waiting for server');

    // Trigger fresh capture so frames include DOM hit-maps
    const capRes = await fetch(baseUrl + '/api/capture?flow=review', {
      method: 'POST',
      headers: { 'x-flow-atlas': 'capture' }
    });
    assert.equal(capRes.status, 202);

    const report = await waitFor(async () => {
      const status = await fetch(baseUrl + '/api/status').then(r => r.json());
      if (status.running) return null;
      const rep = await fetch(baseUrl + '/api/report').then(r => r.json());
      const frame = rep?.flows?.[0]?.scenarios?.[0]?.frames?.[0];
      return frame?.elements?.length ? rep : null;
    }, 'waiting for capture with DOM hit-maps');

    const firstFrame = report.flows[0].scenarios[0].frames[0];
    assert.ok(firstFrame.captureBox?.width > 0 && firstFrame.captureBox?.height > 0);
    assert.ok(firstFrame.elements.length >= 2);

    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await page.goto(baseUrl + '/', { waitUntil: 'networkidle' });
    await page.locator('.node').first().waitFor({ state: 'visible' });

    // Click node directly to open unified screenshot modal
    await page.locator('.node').first().click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    const img = page.locator('#large-image');
    await img.waitFor({ state: 'visible' });
    const box = await img.boundingBox();
    assert.ok(box && box.width > 50 && box.height > 50);

    // Click inside screenshot to drop a pin
    await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.35);
    await page.locator('#pin-note-input').waitFor({ state: 'visible' });
    await page.locator('#pin-note-input').fill('Tighten header spacing on this state');
    await page.locator('#pin-save-btn').click();

    // Verify pin appears in lightbox rail and persists on disk
    await page.locator('.pin-card').first().waitFor({ state: 'visible' });
    const savedOnDisk = JSON.parse(await readFile(feedbackFile, 'utf8'));
    assert.equal(savedOnDisk.pins.length, 1);
    assert.equal(savedOnDisk.pins[0].note, 'Tighten header spacing on this state');

    // Close lightbox and verify badge appears on canvas card and Feedback drawer button
    await page.locator('#close-dialog').click();
    await page.locator('#feedback-btn .pin-count-pill').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#feedback-btn .pin-count-pill').textContent(), '1');
    const visibleBadges = await page.locator('.node-pin-badge:not([hidden])').count();
    assert.ok(visibleBadges >= 1);

    // Open Feedback drawer, Copy for Agent, and test Import link into .flow-atlas/feedback.json + FEEDBACK.md
    await page.locator('#feedback-btn').click();
    await page.locator('#feedback-drawer:not([hidden])').waitFor({ state: 'visible' });
    await page.locator('#feedback-copy-all').click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.match(copied, /Tighten header spacing on this state/);
    assert.match(copied, /npx flow-atlas capture review/);

    const importToken = encodePinsTokenSync([{
      id: 'pin_from_link01',
      flowId: 'review',
      flowTitle: 'Review a change',
      scenarioId: 'main',
      pathTitle: 'Approve a change',
      stepId: 'review',
      stepTitle: 'In review',
      x: 0.25,
      y: 0.35,
      note: 'Imported from review link'
    }]);
    await page.locator('#feedback-import-btn').click();
    await page.locator('#feedback-import-input').fill(`https://example.com/walkthrough.html#pins=${importToken}`);
    await page.locator('#feedback-import-submit').click();
    await page.locator('.drawer-pin-note', { hasText: 'Imported from review link' }).waitFor({ state: 'visible' });

    const afterImportDisk = JSON.parse(await readFile(feedbackFile, 'utf8'));
    assert.equal(afterImportDisk.pins.length, 2);
    const mdAfterImport = await readFile(feedbackMarkdownPath(feedbackFile), 'utf8');
    assert.match(mdAfterImport, /Imported from review link/);

    // Export offline HTML with existing pins and verify interactive offline pinning + compressed review link with zero CSP errors
    const outHtml = join(scratch, 'review-walkthrough.html');
    await exportWalkthrough({
      out: outHtml,
      flowId: 'review',
      evidenceDir,
      seedDir: null,
      feedbackFile,
      rootDir: project
    });
    const offlinePage = await context.newPage();
    await offlinePage.addInitScript(() => {
      let copied = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async text => { copied = String(text); },
          readText: async () => copied
        }
      });
    });
    const offlineErrors = [];
    offlinePage.on('pageerror', err => offlineErrors.push(err.message));
    offlinePage.on('console', msg => {
      if (msg.type() === 'error') offlineErrors.push(msg.text());
    });
    await offlinePage.goto('file:///' + outHtml.replace(/\\/g, '/'), { waitUntil: 'load' });
    await offlinePage.locator('#feedback-btn .pin-count-pill').waitFor({ state: 'visible' });
    assert.equal(await offlinePage.locator('#feedback-btn .pin-count-pill').textContent(), '2');
    // Click step node directly in offline HTML to open screenshot modal and drop a new pin
    await offlinePage.locator('[data-map]:not([hidden]) .node').first().click();
    await offlinePage.locator('#lightbox[open]').waitFor({ state: 'visible' });
    const offBox = await offlinePage.locator('#large-image').boundingBox();
    assert.ok(offBox && offBox.width > 50);
    await offlinePage.mouse.click(offBox.x + offBox.width * 0.4, offBox.y + offBox.height * 0.4);
    await offlinePage.locator('#pin-note-input').fill('Offline reviewer pin');
    await offlinePage.locator('#pin-save-btn').click();
    await offlinePage.locator('.pin-note', { hasText: 'Offline reviewer pin' }).waitFor({ state: 'visible' });
    assert.equal(await offlinePage.locator('#pin-send-all:visible').count(), 0);
    assert.equal(await offlinePage.locator('#lightbox [data-pin-send]').count(), 0);
    await offlinePage.locator('#close-dialog').click();

    // Reload offline HTML and verify localStorage persistence
    await offlinePage.reload({ waitUntil: 'load' });
    await offlinePage.locator('#feedback-btn').click();
    await offlinePage.locator('.drawer-pin-note', { hasText: 'Offline reviewer pin' }).waitFor({ state: 'visible' });

    // Copy compressed review link/token and verify it loads in a brand-new context with empty localStorage
    await offlinePage.locator('#feedback-copy-link').click();
    await offlinePage.locator('#toast', { hasText: /Review (link|token) copied/ }).waitFor({ state: 'visible' });
    const copiedReviewToken = await offlinePage.evaluate(() => navigator.clipboard.readText());
    const tokenOnly = copiedReviewToken.replace(/^flow-atlas-pins:/, '');
    assert.match(tokenOnly, /^(z1|u1)\.[A-Za-z0-9_-]+$/);

    const freshContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const freshPage = await freshContext.newPage();
    freshPage.on('pageerror', err => offlineErrors.push(err.message));
    freshPage.on('console', msg => {
      if (msg.type() === 'error') offlineErrors.push(msg.text());
    });
    await freshPage.goto('file:///' + outHtml.replace(/\\/g, '/') + '#pins=' + tokenOnly, { waitUntil: 'load' });
    await freshPage.locator('#feedback-btn .pin-count-pill').waitFor({ state: 'visible' });
    await freshPage.waitForFunction(() => document.querySelector('#feedback-btn .pin-count-pill')?.textContent === '3');
    await freshPage.locator('#feedback-btn').click();
    await freshPage.locator('.drawer-pin-note', { hasText: 'Offline reviewer pin' }).waitFor({ state: 'visible' });
    await freshContext.close();

    // Separated topbar Agent popover opt-in, skip, reconnect from Feedback footer, and auto-resolve dispatch
    const mockAgent = join(scratch, 'mock-cli-agent.mjs');
    await writeFile(mockAgent, "console.log('Fixed button spacing via local CLI agent');\n", 'utf8');
    // Feedback drawer stays focused on pins (no embedded agent setup card)
    assert.equal(await page.locator('#feedback-drawer [data-agent-command]').count(), 0);
    await page.locator('#agent-btn').click();
    await page.locator('#agent-popover .agent-setup-title', { hasText: 'Connect a local agent' }).waitFor({ state: 'visible' });
    await page.locator('#agent-popover [data-agent-skip]').click();
    await page.locator('#agent-popover').waitFor({ state: 'hidden' });
    // Reconnect cleanly from the quiet footer link inside Feedback drawer
    await page.locator('#feedback-btn').click();
    await page.locator('#feedback-agent-reconnect').waitFor({ state: 'visible' });
    await page.locator('#feedback-agent-reconnect').click();
    await page.locator('#agent-popover [data-agent-preset="custom"]').click();
    await page.locator('#agent-popover [data-agent-command]').fill(`${JSON.stringify(process.execPath)} ${JSON.stringify(mockAgent)}`);
    await page.locator('#agent-popover [data-agent-connect]').click();
    await page.locator('#agent-btn.is-connected').waitFor({ state: 'visible' });
    // Dispatch directly from inside the screenshot lightbox and verify live auto-resolve
    await page.locator('#agent-btn').click();
    await page.locator('#agent-popover').waitFor({ state: 'hidden' });
    await page.locator('.node').first().click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    await page.locator('#pin-send-all').waitFor({ state: 'visible' });
    assert.ok((await page.locator('#lightbox [data-pin-send]').count()) >= 1);
    await page.locator('#pin-send-all').click();
    await page.locator('#lightbox .drawer-pin-resolution', { hasText: 'Fixed button spacing via local CLI agent' }).first().waitFor({ state: 'visible', timeout: 10000 });
    await page.locator('#close-dialog').click();
    await page.locator('#feedback-btn').click();
    await page.waitForFunction(() => document.querySelector('#feedback-tab-open')?.textContent === 'Open (0)', { timeout: 10000 });
    await page.locator('#feedback-tab-resolved').click();
    await page.locator('.drawer-pin-resolution', { hasText: 'Fixed button spacing via local CLI agent' }).first().waitFor({ state: 'visible' });

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(offlineErrors, []);
    await context.close();
  } finally {
    await browser?.close();
    if (server && server.exitCode === null) server.kill();
    await rm(scratch, { recursive: true, force: true });
  }
});
