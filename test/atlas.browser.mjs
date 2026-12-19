import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { launchBrowser } from '../lib/capture.mjs';
import { project } from '../lib/config.mjs';

const exec = promisify(execFile);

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

test('bird-eye Atlas overview connects multiple flows, drills into all-branch flows, and exports offline Atlas HTML', { timeout: 90000 }, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-birdseye-'));
  let app, viewer, browser;
  try {
    const pages = {
      '/signup': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign up</title></head><body>
        <main id="app"><h1>Create account</h1><output id="status">Ready</output>
        <a id="go-dash" href="/dashboard">Continue to dashboard</a></main></body></html>`,
      '/dashboard': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Dashboard</title></head><body>
        <main id="app"><h1>Dashboard</h1><output id="status">Overview</output>
        <button id="filter" type="button" onclick="document.querySelector('#status').textContent='Filtered'">Filter</button>
        <button id="export" type="button" onclick="document.querySelector('#status').textContent='Exported'">Export</button>
        <button id="archive" type="button" onclick="document.querySelector('#status').textContent='Archived'">Archive</button>
        </main></body></html>`,
      '/settings': `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Settings</title></head><body>
        <main id="app"><h1>Settings</h1><output id="status">Defaults</output>
        <button id="save" type="button" onclick="document.querySelector('#status').textContent='Saved'">Save</button>
        </main></body></html>`
    };

    app = createServer((req, res) => {
      const html = pages[req.url];
      if (!html) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
    });
    app.listen(0, '127.0.0.1');
    await once(app, 'listening');
    const baseURL = 'http://127.0.0.1:' + app.address().port + '/';

    const configPath = join(scratch, 'flow-atlas.config.json');
    await writeFile(configPath, JSON.stringify({
      name: 'Acme Suite',
      baseURL,
      checkpointTimeout: 300,
      flows: [
        {
          id: 'signup',
          title: 'Sign up',
          path: '/signup',
          root: '#app',
          observe: { Status: '#status' },
          steps: {
            form: { title: 'Sign up form', expect: { Status: 'Ready' } },
            entered: { title: 'Enter dashboard', actions: [{ click: '#go-dash' }], expect: { Status: 'Overview' } }
          }
        },
        {
          id: 'dashboard',
          title: 'Dashboard',
          path: '/dashboard',
          root: '#app',
          observe: { Status: '#status' },
          links: [{ to: 'settings', fromStep: 'overview', toStep: 'prefs', label: 'Configure' }],
          steps: {
            overview: { title: 'Overview', expect: { Status: 'Overview' } },
            filtered: { title: 'Filtered', actions: [{ click: '#filter' }], expect: { Status: 'Filtered' } },
            exported: { title: 'Exported', actions: [{ click: '#export' }], expect: { Status: 'Exported' } },
            archived: { title: 'Archived', actions: [{ click: '#archive' }], expect: { Status: 'Archived' } }
          },
          paths: [
            { id: 'main', title: 'Overview', steps: ['overview', 'filtered'] },
            { id: 'export', title: 'Export report', steps: ['overview', 'exported'] },
            { id: 'archive', title: 'Archive view', steps: ['overview', 'archived'] }
          ]
        },
        {
          id: 'settings',
          title: 'Settings',
          path: '/settings',
          root: '#app',
          observe: { Status: '#status' },
          steps: {
            prefs: { title: 'Preferences', expect: { Status: 'Defaults' } },
            saved: { title: 'Saved', actions: [{ click: '#save' }], expect: { Status: 'Saved' } }
          }
        }
      ]
    }));

    await exec(process.execPath, [join(project, 'capture.mjs'), '--config', configPath], {
      env: cleanEnv(),
      windowsHide: true
    });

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
      return rep?.flows?.length === 3 ? rep : null;
    }, 'serving 3-flow report');

    browser = await launchBrowser();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = [];
    page.on('pageerror', err => errors.push(err.message));

    await page.goto(viewerUrl);
    await page.locator('.map-atlas').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.atlas-cluster').count(), 3);
    assert.ok(await page.locator('.wires-wide .edge-cross').count() >= 2, 'expected cross-flow stitch edges');
    assert.equal(await page.locator('#view-switch [data-view="atlas"]').getAttribute('aria-pressed'), 'true');
    const liveLayerAudit = await page.evaluate(() => {
      const clustersZ = Number(getComputedStyle(document.querySelector('.atlas-clusters')).zIndex) || 0;
      const wiresZ = Number(getComputedStyle(document.querySelector('.wires-wide')).zIndex) || 0;
      const verts = [...document.querySelectorAll('.map-atlas .vertex')].map(el => el.getBoundingClientRect());
      const pills = [...document.querySelectorAll('.map-atlas .edge-pill-cross')].map(el => el.getBoundingClientRect());
      const pillOverlaps = pills.some(p => verts.some(v =>
        Math.min(p.right, v.right) - Math.max(p.left, v.left) > 1 &&
        Math.min(p.bottom, v.bottom) - Math.max(p.top, v.top) > 1
      ));
      const intraOther = [...document.querySelectorAll('.map-atlas .wires-wide .edge-other')].map(el => {
        const s = getComputedStyle(el);
        return { stroke: s.stroke, width: parseFloat(s.strokeWidth), opacity: parseFloat(s.opacity) };
      });
      return { clustersZ, wiresZ, pillOverlaps, intraOther };
    });
    assert.ok(liveLayerAudit.wiresZ > liveLayerAudit.clustersZ, 'wires must layer above cluster panels');
    assert.equal(liveLayerAudit.pillOverlaps, false, 'cross-link pills must not overlap step cards');
    assert.ok(liveLayerAudit.intraOther.length > 0, 'expected intra-cluster branch edges');
    for (const e of liveLayerAudit.intraOther) {
      assert.ok(e.width >= 2.2, 'intra-cluster branch edge width must be >= 2.2px, got ' + e.width);
      assert.ok(e.opacity >= 0.9, 'intra-cluster branch edge opacity must be >= 0.9, got ' + e.opacity);
      assert.notEqual(e.stroke, 'rgb(212, 212, 210)', 'intra-cluster branch edge must be darker than --line-strong');
    }

    // Drill into Dashboard flow by clicking its cluster header; opens clean canvas, then clicking a step opens unified screenshot modal
    await page.locator('.atlas-cluster-head[data-atlas-flow="dashboard"]').click();
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    await page.locator('.map-multi').waitFor({ state: 'visible' });
    assert.equal(await page.locator('[data-map-branches="toggle"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('#lightbox').evaluate(el => el.open), false);
    await page.locator('.map-multi .node[data-frame="overview"]').click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#dialog-title').textContent(), 'Overview');
    assert.ok(await page.locator('#lightbox .inspector-branch-btn').count() >= 2, 'expected outgoing branch chips on Overview fork');
    await page.keyboard.press('Escape');
    await page.locator('#lightbox[open]').waitFor({ state: 'hidden' });

    // In-place branch switching preserves current zoom/pan in multi-branch view
    await page.locator('[data-map-zoom="in"]').click();
    const zoomedScale = await page.locator('.graph-stage').evaluate(el => Number(el.style.getPropertyValue('--map-scale')));
    await page.locator('.map-multi .node[data-frame="exported"]').click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#dialog-title').textContent(), 'Exported');
    const afterBranchScale = await page.locator('.graph-stage').evaluate(el => Number(el.style.getPropertyValue('--map-scale')));
    assert.equal(afterBranchScale, zoomedScale, 'in-place branch click must preserve zoom scale');
    await page.keyboard.press('Escape');
    await page.locator('#lightbox[open]').waitFor({ state: 'hidden' });

    // Return to bird's-eye Atlas via view-switch
    await page.locator('#view-switch [data-view="atlas"]').click();
    await page.locator('.map-atlas').waitFor({ state: 'visible' });

    // Jump straight to Settings -> Saved by clicking a step card on the Atlas
    await page.locator('.map-atlas .node[data-flow="settings"][data-frame="saved"]').click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#dialog-title').textContent(), 'Saved');
    assert.equal(await page.locator('#flow-title').textContent(), 'Settings');
    await page.keyboard.press('Escape');
    await page.locator('#lightbox[open]').waitFor({ state: 'hidden' });

    // Responsive check in Atlas view across desktop and mobile widths
    await page.locator('#view-switch [data-view="atlas"]').click();
    await page.locator('.map-atlas').waitFor({ state: 'visible' });
    for (const width of [1440, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 820 });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'overflow at ' + width);
    }

    // Download offline Atlas HTML from Share dialog and verify it works offline with zero errors
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.getByRole('button', { name: 'Share walkthrough', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Download HTML' }).click();
    const outHtml = join(scratch, 'atlas-overview.html');
    await (await download).saveAs(outHtml);
    await page.getByRole('button', { name: 'Close sharing' }).click();

    const offlineContext = await browser.newContext({ offline: true, viewport: { width: 1280, height: 860 } });
    const offlinePage = await offlineContext.newPage();
    const offlineErrors = [];
    const externalRequests = [];
    offlinePage.on('pageerror', err => offlineErrors.push(err.message));
    offlinePage.on('console', msg => { if (msg.type() === 'error') offlineErrors.push(msg.text()); });
    offlinePage.on('request', req => { if (/^https?:/.test(req.url())) externalRequests.push(req.url()); });

    await offlinePage.goto(pathToFileURL(outHtml).href, { waitUntil: 'load' });
    await offlinePage.locator('[data-atlas-overview] .map-atlas').waitFor({ state: 'visible' });
    assert.equal(await offlinePage.locator('[data-atlas-overview] .atlas-cluster').count(), 3);
    assert.ok(await offlinePage.locator('[data-atlas-overview] .wires-wide .edge-cross').count() >= 2);
    const offlineLayerAudit = await offlinePage.evaluate(() => {
      const root = document.querySelector('[data-atlas-overview]');
      const clustersZ = Number(getComputedStyle(root.querySelector('.atlas-clusters')).zIndex) || 0;
      const wiresZ = Number(getComputedStyle(root.querySelector('.wires-wide')).zIndex) || 0;
      const verts = [...root.querySelectorAll('.vertex')].map(el => el.getBoundingClientRect());
      const pills = [...root.querySelectorAll('.edge-pill-cross')].map(el => el.getBoundingClientRect());
      const pillOverlaps = pills.some(p => verts.some(v =>
        Math.min(p.right, v.right) - Math.max(p.left, v.left) > 1 &&
        Math.min(p.bottom, v.bottom) - Math.max(p.top, v.top) > 1
      ));
      const intraOther = [...root.querySelectorAll('.wires-wide .edge-other')].map(el => {
        const s = getComputedStyle(el);
        return { stroke: s.stroke, width: parseFloat(s.strokeWidth), opacity: parseFloat(s.opacity) };
      });
      return { clustersZ, wiresZ, pillOverlaps, intraOther };
    });
    assert.ok(offlineLayerAudit.wiresZ > offlineLayerAudit.clustersZ, 'offline wires must layer above cluster panels');
    assert.equal(offlineLayerAudit.pillOverlaps, false, 'offline cross-link pills must not overlap step cards');
    assert.ok(offlineLayerAudit.intraOther.length > 0, 'expected offline intra-cluster branch edges');
    for (const e of offlineLayerAudit.intraOther) {
      assert.ok(e.width >= 2.2, 'offline intra-cluster branch edge width must be >= 2.2px, got ' + e.width);
      assert.ok(e.opacity >= 0.9, 'offline intra-cluster branch edge opacity must be >= 0.9, got ' + e.opacity);
      assert.notEqual(e.stroke, 'rgb(212, 212, 210)', 'offline intra-cluster branch edge must be darker than --line-strong');
    }

    // Verify zoom reaches 100% and zooms past 200% up to 300% without capping below 100%
    await offlinePage.locator('[data-atlas-overview] [data-map-zoom="actual"]').click();
    const actualScale = await offlinePage.locator('[data-atlas-overview] .graph-stage').evaluate(el => Number(el.style.getPropertyValue('--map-scale')));
    assert.ok(actualScale >= 0.99 && actualScale <= 1.01, 'expected 100% actual scale, got ' + actualScale);
    assert.equal(await offlinePage.locator('[data-atlas-overview] [data-zoom-pct]').textContent(), '100%');
    const zoomInBtn = offlinePage.locator('[data-atlas-overview] [data-map-zoom="in"]');
    for (let i = 0; i < 8; i++) {
      if (await zoomInBtn.isDisabled()) break;
      await zoomInBtn.click();
    }
    const maxZoomedScale = await offlinePage.locator('[data-atlas-overview] .graph-stage').evaluate(el => Number(el.style.getPropertyValue('--map-scale')));
    assert.ok(maxZoomedScale >= 2.0 && maxZoomedScale <= 3.01, 'expected zoom between 200% and 300%, got ' + maxZoomedScale);
    assert.equal(await zoomInBtn.isDisabled(), true, 'expected Zoom in button disabled at 300% cap');
    await offlinePage.locator('[data-atlas-overview] [data-map-zoom="fit"]').click();

    // Verify offline Atlas fits without horizontal overflow on mobile (390px and 320px)
    for (const [w, h] of [[390, 844], [320, 640]]) {
      await offlinePage.setViewportSize({ width: w, height: h });
      await delay(80);
      assert.ok(await offlinePage.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'offline overflow at ' + w);
    }
    await offlinePage.setViewportSize({ width: 1280, height: 860 });

    const dashCluster = offlinePage.locator('[data-atlas-overview] .atlas-cluster[data-cluster-flow="dashboard"]');
    await waitFor(async () => {
      const ok = await dashCluster.evaluate(el => {
        const targetH = parseFloat(el.style.getPropertyValue('--height'));
        return Number.isFinite(targetH) && Math.abs(el.offsetHeight - targetH) <= 2;
      });
      return ok ? true : null;
    }, 'dashboard cluster settled to wide dimensions', 3000);

    // Verify per-cluster branch collapse/expand hides BOTH branch nodes & SVG edges, keeps cross-wires anchored, and restores cleanly
    const verifyCrossWiresAnchored = async label => {
      const floating = await offlinePage.evaluate(() => {
        const root = document.querySelector('[data-atlas-overview]');
        const clusters = new Map();
        for (const c of root.querySelectorAll('.atlas-cluster[data-cluster-flow]')) {
          const collapsed = c.dataset.branchesCollapsed === 'true' && c.style.getPropertyValue('--col-width');
          const p = collapsed ? 'col-' : '';
          clusters.set(c.dataset.clusterFlow, {
            x: parseFloat(c.style.getPropertyValue('--' + p + 'x')),
            y: parseFloat(c.style.getPropertyValue('--' + p + 'y')),
            width: parseFloat(c.style.getPropertyValue('--' + p + 'width')),
            height: parseFloat(c.style.getPropertyValue('--' + p + 'height'))
          });
        }
        const distToBox = (pt, box) => Math.hypot(
          Math.max(box.x - pt.x, 0, pt.x - (box.x + box.width)),
          Math.max(box.y - pt.y, 0, pt.y - (box.y + box.height))
        );
        const bad = [];
        for (const edge of root.querySelectorAll('.wires-wide .edge-cross')) {
          const fromBox = clusters.get(edge.dataset.crossFrom);
          const toBox = clusters.get(edge.dataset.crossTo);
          const total = edge.getTotalLength();
          const start = edge.getPointAtLength(0);
          const end = edge.getPointAtLength(total);
          const d0 = distToBox(start, fromBox);
          const d1 = distToBox(end, toBox);
          if (d0 > 6 || d1 > 6) bad.push({ from: edge.dataset.crossFrom, to: edge.dataset.crossTo, d0, d1 });
        }
        return bad;
      });
      assert.deepEqual(floating, [], `floating cross wires (${label})`);
    };

    const dashExpandedBox = await dashCluster.evaluate(el => ({ width: el.offsetWidth, height: el.offsetHeight }));
    const dashToggle = offlinePage.locator('[data-atlas-overview] .atlas-branch-toggle[data-atlas-toggle-branches="dashboard"]');
    await dashToggle.click();
    assert.equal(await dashCluster.getAttribute('data-branches-collapsed'), 'true');
    assert.equal(await dashToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await offlinePage.locator('[data-atlas-overview] .vertex[data-cluster-owner="dashboard"][data-is-branch="true"]:not([hidden])').count(), 0);
    assert.equal(await offlinePage.locator('[data-atlas-overview] .edge-pill[data-cluster-owner="dashboard"][data-is-branch="true"]:not([hidden])').count(), 0);
    assert.equal(await offlinePage.locator('[data-atlas-overview] .wires-wide .route-edge[data-cluster-owner="dashboard"][data-is-branch="true"]:not([hidden])').count(), 0);
    const branchEdgeDisplayCollapsed = await offlinePage.locator('[data-atlas-overview] .wires-wide .route-edge[data-cluster-owner="dashboard"][data-is-branch="true"]').first().evaluate(el => getComputedStyle(el).display);
    assert.equal(branchEdgeDisplayCollapsed, 'none');
    await waitFor(async () => {
      const box = await dashCluster.evaluate(el => ({ width: el.offsetWidth, height: el.offsetHeight }));
      return box.height < dashExpandedBox.height || box.width < dashExpandedBox.width ? box : null;
    }, 'collapsed cluster dimensions should shrink', 3000);
    await verifyCrossWiresAnchored('collapsed');

    await dashToggle.click();
    assert.equal(await dashToggle.getAttribute('aria-expanded'), 'true');
    assert.ok(await offlinePage.locator('[data-atlas-overview] .vertex[data-cluster-owner="dashboard"][data-is-branch="true"]:not([hidden])').count() >= 2);
    const expandedBranchEdges = await offlinePage.locator('[data-atlas-overview] .wires-wide .route-edge[data-cluster-owner="dashboard"][data-is-branch="true"]').evaluateAll(els =>
      els.map(el => ({ hidden: el.hasAttribute('hidden'), display: getComputedStyle(el).display }))
    );
    assert.ok(expandedBranchEdges.length >= 2);
    for (const st of expandedBranchEdges) {
      assert.equal(st.hidden, false, 'expanded branch SVG edge must not remain hidden');
      assert.notEqual(st.display, 'none', 'expanded branch SVG edge must render visually');
    }
    await verifyCrossWiresAnchored('expanded');

    // Drag an Atlas cluster by its header -> moves cluster + inner steps, re-anchors cross-links, does not drill into flow, and resets cleanly
    const dashBefore = await dashCluster.evaluate(el => ({
      x: parseFloat(el.style.getPropertyValue('--x')),
      y: parseFloat(el.style.getPropertyValue('--y')),
      nodeX: parseFloat(document.querySelector('[data-atlas-overview] .vertex[data-cluster-owner="dashboard"]')?.style.getPropertyValue('--x'))
    }));
    const dashHeadBox = await offlinePage.locator('[data-atlas-overview] .atlas-cluster-head[data-atlas-flow="dashboard"]').boundingBox();
    assert.ok(dashHeadBox, 'expected dashboard cluster header bounding box');
    await offlinePage.mouse.move(dashHeadBox.x + dashHeadBox.width / 2, dashHeadBox.y + dashHeadBox.height / 2);
    await offlinePage.mouse.down();
    await offlinePage.mouse.move(dashHeadBox.x + dashHeadBox.width / 2 + 40, dashHeadBox.y + dashHeadBox.height / 2 + 55, { steps: 6 });
    await offlinePage.mouse.up();
    assert.equal(await offlinePage.locator('[data-atlas-overview] .map-atlas').isVisible(), true, 'dragging cluster header should not drill into flow');
    const dashAfterDrag = await dashCluster.evaluate(el => ({
      x: parseFloat(el.style.getPropertyValue('--x')),
      y: parseFloat(el.style.getPropertyValue('--y')),
      nodeX: parseFloat(document.querySelector('[data-atlas-overview] .vertex[data-cluster-owner="dashboard"]')?.style.getPropertyValue('--x'))
    }));
    assert.ok(Math.abs(dashAfterDrag.x - dashBefore.x) > 20, 'cluster x should shift on drag');
    assert.ok(Math.abs(dashAfterDrag.y - dashBefore.y) > 20, 'cluster y should shift on drag');
    assert.ok(Math.abs((dashAfterDrag.nodeX - dashBefore.nodeX) - (dashAfterDrag.x - dashBefore.x)) <= 1, 'inner nodes should translate with their cluster');
    await verifyCrossWiresAnchored('after cluster drag');
    const atlasResetBtn = offlinePage.locator('[data-atlas-overview] [data-map-reset]');
    await atlasResetBtn.waitFor({ state: 'visible' });
    await atlasResetBtn.click();
    const dashAfterReset = await dashCluster.evaluate(el => ({
      x: parseFloat(el.style.getPropertyValue('--x')),
      y: parseFloat(el.style.getPropertyValue('--y'))
    }));
    assert.equal(dashAfterReset.x, dashBefore.x, 'reset should restore original cluster x');
    assert.equal(dashAfterReset.y, dashBefore.y, 'reset should restore original cluster y');
    await verifyCrossWiresAnchored('after cluster reset');

    // Verify single-flow branch toggle hides and restores SVG edges too
    await offlinePage.locator('[data-atlas-overview] .atlas-cluster-head[data-atlas-flow="dashboard"]').click();
    const flowBranchBtn = offlinePage.locator('[data-flow-panel]:visible [data-flow-toggle-branches]').first();
    await flowBranchBtn.waitFor({ state: 'visible' });
    await flowBranchBtn.click();
    assert.equal(await offlinePage.locator('[data-flow-panel]:visible .wires-wide .route-edge[data-is-branch="true"]:not([hidden])').count(), 0);
    await flowBranchBtn.click();
    assert.ok(await offlinePage.locator('[data-flow-panel]:visible .wires-wide .route-edge[data-is-branch="true"]:not([hidden])').count() >= 2);
    await offlinePage.locator('#atlas-back').click();
    await offlinePage.locator('[data-atlas-overview] .map-atlas').waitFor({ state: 'visible' });

    // Click a step inside the offline Atlas -> drills into that flow panel and opens unified screenshot modal
    await offlinePage.locator('[data-atlas-overview] .node[data-flow="settings"][data-frame="saved"]').click();
    await offlinePage.locator('#lightbox[open]').waitFor({ state: 'visible' });
    assert.equal(await offlinePage.locator('#dialog-title').textContent(), 'Saved');
    await offlinePage.locator('#close-dialog').click();
    await offlinePage.locator('#lightbox[open]').waitFor({ state: 'hidden' });
    await offlinePage.locator('#atlas-back').waitFor({ state: 'visible' });

    // Return to offline Atlas overview
    await offlinePage.locator('#atlas-back').click();
    await offlinePage.locator('[data-atlas-overview] .map-atlas').waitFor({ state: 'visible' });

    await offlineContext.close();
    assert.deepEqual(errors, []);
    assert.deepEqual(offlineErrors, []);
    assert.deepEqual(externalRequests, []);
  } finally {
    await browser?.close();
    if (viewer && viewer.exitCode === null) {
      const closed = once(viewer, 'exit');
      viewer.kill();
      await closed;
    }
    if (app) await new Promise(done => app.close(done));
    const path = await realpath(scratch);
    if (dirname(path) === await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-birdseye-')) {
      await rm(path, { recursive: true, force: true });
    }
  }
});
