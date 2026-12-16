import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser } from '../lib/capture.mjs';
import { loadConfig, project } from '../lib/config.mjs';
import { discoverApp } from '../lib/discover.mjs';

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

test('discoverApp crawls a multi-page app safely, synthesizes cross-linked Atlas config, captures, and opens in Atlas view', { timeout: 90000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-discover-e2e-'));
  let app, viewer, browser;
  let deleteClicked = false;

  try {
    const pages = {
      '/': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Acme Home</title></head><body>
        <main>
          <h1>Welcome</h1>
          <a href="/pricing">View pricing</a>
          <a href="/dashboard">Open dashboard</a>
        </main></body></html>`,
      '/pricing': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Pricing</title></head><body>
        <main>
          <h1>Pricing</h1>
          <button type="button" data-testid="annual" onclick="document.querySelector('#plan-note').textContent='Annual billing selected'">Annual billing</button>
          <output id="plan-note">Monthly billing</output>
          <a href="/checkout">Start checkout</a>
        </main></body></html>`,
      '/checkout': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Checkout</title></head><body>
        <main>
          <h1>Checkout</h1>
          <a href="/checkout/confirm">Complete order</a>
        </main></body></html>`,
      '/checkout/confirm': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Confirmed</title></head><body>
        <main>
          <h1>Order confirmed</h1>
          <a href="/dashboard">Go to dashboard</a>
        </main></body></html>`,
      '/dashboard': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Dashboard</title></head><body>
        <main>
          <h1>Dashboard</h1>
          <button type="button" data-testid="open-details" onclick="document.querySelector('#details-dialog').showModal()">Open details</button>
          <button type="button" data-testid="delete-account" onclick="fetch('/api/delete',{method:'POST'})">Delete account</button>
          <dialog id="details-dialog"><h2>Account details</h2><p>Active workspace</p></dialog>
        </main></body></html>`,
      '/hidden-admin': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Admin Console</title></head><body>
        <main><h1>Admin Console</h1></main></body></html>`
    };

    app = createServer((req, res) => {
      if (req.url === '/api/delete' && req.method === 'POST') {
        deleteClicked = true;
        res.writeHead(200).end('deleted');
        return;
      }
      const html = pages[req.url];
      if (!html) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const baseURL = 'http://127.0.0.1:' + app.address().port + '/';

    // Seed an unlinked static route inside routesDir to verify static scanning + source attribution
    const routesDir = join(scratch, 'web');
    await mkdir(join(routesDir, 'app/hidden-admin'), { recursive: true });
    await writeFile(join(routesDir, 'app/hidden-admin/page.tsx'), 'export default function Admin() { return null; }');

    const configPath = join(scratch, 'flow-atlas.config.json');
    const result = await discoverApp({
      url: baseURL,
      configPath,
      routesDir,
      name: 'Demo SaaS',
      capture: true,
      progress: () => {}
    });

    assert.equal(deleteClicked, false, 'destructive button must never be clicked');
    assert.ok(result.summary.pagesVisited >= 6);
    assert.ok(result.summary.flowsGenerated >= 5);
    assert.ok(result.summary.linksCount >= 2);
    assert.ok(result.summary.interactionsFound >= 2);

    const loaded = loadConfig(configPath);
    const hiddenFlow = result.config.flows.find(f => f.id === 'hidden-admin');
    assert.ok(hiddenFlow, 'static route /hidden-admin should be seeded and visited');
    assert.deepEqual(hiddenFlow.source, ['web/app/hidden-admin/page.tsx']);

    const checkoutFlow = result.config.flows.find(f => f.id === 'checkout');
    assert.ok(checkoutFlow);
    assert.equal(checkoutFlow.paths[0].steps.length, 2, 'checkout -> checkout/confirm should form a 2-step path');

    const dashFlow = result.config.flows.find(f => f.id === 'dashboard');
    assert.ok(dashFlow);
    assert.ok(dashFlow.paths.length >= 2, 'dashboard should discover Open details dialog branch');

    assert.ok(loaded.flows.length >= 5);
    assert.ok(result.report);
    const scenarios = result.report.flows.flatMap(f => f.scenarios);
    assert.ok(scenarios.length >= 7);
    assert.ok(scenarios.every(s => s.status === 'verified'));

    // Launch live viewer and verify it opens directly on bird's-eye Atlas view
    const port = await freePort();
    const viewerUrl = 'http://127.0.0.1:' + port;
    viewer = spawn(process.execPath, [join(project, 'server.mjs')], {
      cwd: scratch,
      env: cleanEnv({ PORT: String(port) }),
      windowsHide: true,
      stdio: 'ignore'
    });

    await waitFor(async () => {
      const rep = await fetch(viewerUrl + '/api/report').then(r => r.json()).catch(() => null);
      return rep?.flows?.length === loaded.flows.length ? rep : null;
    }, 'serving discovered report');

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(viewerUrl);
    await page.locator('.map-atlas').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.atlas-cluster').count(), loaded.flows.length);
    assert.ok(await page.locator('.wires-wide .edge-cross').count() >= 2);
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
    if (dirname(path) === await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-discover-e2e-')) {
      await rm(path, { recursive: true, force: true });
    }
  }
});
