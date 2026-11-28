import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const [packageDir, projectDir, outputDir] = process.argv.slice(2);
if (!outputDir) throw Error('Usage: node exports.mjs <installed flow-atlas directory> <repeat results>/projects <new output directory>');
const pkg = resolve(packageDir), output = resolve(outputDir);
const { launchBrowser } = await import(pathToFileURL(join(pkg, 'lib', 'capture.mjs')));
await mkdir(output);
const browser = await launchBrowser();
const results = {};
try {
  for (const app of ['pdfjs', 'tiddlywiki', 'svgedit']) {
    const cwd = resolve(projectDir, app), target = join(output, app + '.html');
    const report = JSON.parse(await readFile(join(cwd, '.flow-atlas', 'evidence', 'report.json'), 'utf8'));
    const [main, branch] = report.flows[0].scenarios;
    const reservation = createServer().listen(0, '127.0.0.1');
    await once(reservation, 'listening');
    const port = reservation.address().port, url = 'http://127.0.0.1:' + port;
    await new Promise(r => reservation.close(r));
    const env = { ...process.env, FLOW_WATCH: '0', PORT: String(port) };
    for (const key of ['FLOW_ATLAS_CONFIG', 'FLOW_EVIDENCE_DIR', 'FLOW_RECORDINGS_DIR', 'PORTFOLIO_DIR']) delete env[key];
    const viewer = spawn(process.execPath, [join(pkg, 'server.mjs')], { cwd, env, stdio: 'ignore', windowsHide: true });
    const online = await browser.newContext();
    try {
      let ready = false;
      for (let i = 0; !ready && i < 100; i++) {
        ready = await fetch(url + '/api/status').then(r => r.ok).catch(() => false);
        if (!ready) await delay(75);
      }
      assert.ok(ready, 'Viewer started');
      const page = await online.newPage();
      await page.goto(url);
      await page.getByRole('button', {name: 'Share walkthrough', exact: true}).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button', {name: 'Download HTML'}).click();
      await (await download).saveAs(target);
    } finally {
      await online.close();
      if (viewer.exitCode === null && viewer.signalCode === null) {
        const done = once(viewer, 'exit'); viewer.kill(); await done;
      }
    }
    const offline = await browser.newContext({offline: true});
    try {
      const page = await offline.newPage(), requests = [], errors = [];
      page.on('request', r => { if (/^https?:/.test(r.url())) requests.push(r.url()); });
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(pathToFileURL(target).href);
      for (const width of [390, 1280]) {
        await page.setViewportSize({width, height: 850});
        await page.locator('#path-0 .node').first().click();
        const link = page.locator('#path-0 .fork-choice');
        await link.focus(); await link.press('Enter');
        const shown = page.locator('[data-step]:visible');
        assert.equal(await shown.locator('h2').innerText(), branch.frames.find(f => f.id === branch.focus).title);
        await shown.locator('img').evaluate(img => img.decode());
        await shown.locator('summary').click();
        assert.ok((await shown.locator('dl').textContent()).trim());
        await page.getByRole('link', {name: 'Back to main path'}).click();
        assert.equal(await shown.getAttribute('data-path'), '0');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      }
      const frames = page.locator('[data-step]');
      assert.equal(await frames.count(), main.frames.length + branch.frames.length);
      const photos = frames.locator('figure img');
      const decoded = await photos.evaluateAll(elements => Promise.all(elements.map(async img => {await img.decode(); return img.naturalWidth;})));
      assert.equal(decoded.filter(Boolean).length, await frames.count());
      assert.deepEqual(requests, []); assert.deepEqual(errors, []);
      results[app] = { bytes: (await stat(target)).size, paths: 2, frames: await frames.count(), decoded: decoded.length,
        httpRequests: requests.length, viewports: [390, 1280], keyboardBranch: true };
      console.log(app, results[app]);
    } finally { await offline.close(); }
  }
  await writeFile(join(output, 'exports.json'), JSON.stringify(results, null, 2) + '\n');
} finally { await browser.close(); }
