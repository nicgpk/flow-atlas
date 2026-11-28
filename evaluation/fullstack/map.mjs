import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [packageDir, html] = process.argv.slice(2);
if (!html) throw Error('Usage: node map.mjs <installed flow-atlas> <saved walkthrough.html>');
const { launchBrowser } = await import(pathToFileURL(resolve(packageDir, 'lib/capture.mjs')));
const browser = await launchBrowser();
try {
  for (const width of [390, 1280]) {
    const context = await browser.newContext({ offline: true, viewport: { width, height: 900 } });
    const page = await context.newPage();
    const http = [], errors = [];
    page.on('request', req => { if (/^https?:/.test(req.url())) http.push(req.url()); });
    page.on('pageerror', err => errors.push(err.message));
    await page.goto(pathToFileURL(resolve(html)).href);
    await page.locator('.map .node').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const { report } = await page.locator('#saved-captures').evaluate(el => JSON.parse(el.textContent));
    let paths = 0, frames = 0, screenshots = 0, minDefaultFont = Infinity, minFitFont = Infinity;
    for (const flow of report.flows) {
      for (const scenario of flow.scenarios) {
        const picker = page.locator('#walkthrough');
        const option = picker.locator('option').filter({ hasText: scenario.title });
        const value = (await option.evaluateAll(opts => opts.map(o => o.value))).find(v =>
          new URLSearchParams(v.slice(1)).get('flow') === flow.id);
        await picker.selectOption(value);
        const map = page.locator('.map');
        assert.equal(await map.locator('.fork-choice').count(), flow.scenarios.length - 1);
        const normal = await map.evaluate(el => {
          const nodes = [...el.querySelectorAll('.node')];
          const scale = parseFloat(getComputedStyle(el.querySelector('.graph-stage')).getPropertyValue('--map-scale'));
          const clipped = nodes.filter(node => {
            const box = node.getBoundingClientRect(), label = node.lastElementChild.getBoundingClientRect();
            return label.top < box.top - 1 || label.bottom > box.bottom + 1 ||
              label.left < box.left - 1 || label.right > box.right + 1;
          }).map(n => n.textContent);
          return { font: parseFloat(getComputedStyle(nodes[0]).fontSize) * scale, clipped };
        });
        assert.deepEqual(normal.clipped, [], 'Clipped default labels at ' + width);
        minDefaultFont = Math.min(minDefaultFont, normal.font);
        await map.locator('[data-map-zoom=fit]').click();
        const geometry = await map.evaluate(el => {
          const boxes = [...el.querySelectorAll('.node')].map(n => n.getBoundingClientRect());
          const plot = el.querySelector('.plot').getBoundingClientRect();
          const intersects = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1;
          const stage = el.querySelector('.graph-stage');
          return {
            overlap: boxes.some((a, i) => boxes.slice(i + 1).some(b => intersects(a, b))),
            fits: boxes.every(n => n.left >= plot.left - 2 && n.right <= plot.right + 2 &&
              n.top >= plot.top - 2 && n.bottom <= plot.bottom + 2),
            pageFits: document.documentElement.scrollWidth <= innerWidth,
            font: parseFloat(getComputedStyle(el.querySelector('.node')).fontSize) *
              parseFloat(getComputedStyle(stage).getPropertyValue('--map-scale'))
          };
        });
        assert.ok(!geometry.overlap && geometry.fits && geometry.pageFits, JSON.stringify({ width, flow: flow.id, scenario: scenario.id, geometry }));
        minFitFont = Math.min(minFitFont, geometry.font);
        for (const frame of scenario.frames) {
          await map.locator('.node[data-track="' + scenario.id + '"][data-frame="' + frame.id + '"]').click();
          assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('step'), frame.id);
          const image = page.locator('#state-evidence .shot img');
          if (frame.image) {
            await image.evaluate(async img => { await img.decode(); if (!img.naturalWidth) throw Error('Empty image'); });
            screenshots++;
          } else assert.equal(await image.count(), 0);
          frames++;
        }
        paths++;
      }
    }
    assert.deepEqual(http, []);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ width, paths, frames, screenshots, overlappingNodes: 0, httpRequests: http.length,
      clippedDefaultLabels: 0, smallestDefaultLabelPx: Number(minDefaultFont.toFixed(1)),
      smallestFittedLabelPx: Number(minFitFont.toFixed(1)) }));
    await context.close();
  }
} finally { await browser.close(); }
