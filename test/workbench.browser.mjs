import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';
import { pathToFileURL } from 'node:url';
import { project } from '../lib/config.mjs';
import { launchBrowser } from '../lib/capture.mjs';

async function waitFor(check, message, timeout = 60000) {
  const deadline = Date.now() + timeout;
  do {
    const value = await check();
    if (value) return value;
    await delay(180);
  } while (Date.now() < deadline);
  throw Error('Timed out ' + message);
}
async function freePort() {
  const holder = createServer();
  holder.listen(0, '127.0.0.1'); await once(holder, 'listening');
  const { port } = holder.address();
  holder.close(); await once(holder, 'close');
  return port;
}
const portfolio = resolve(process.env.PORTFOLIO_DIR || join(project, '../Portfolio'));
test('record, replay and detect a real behavior change in an isolated portfolio copy', {
  timeout:180000, skip:!existsSync(join(portfolio, 'dev-portal.html')) && 'Optional portfolio checkout is unavailable'
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-qa-'));
  const target = join(scratch,'Portfolio');
  let server, browser;
  try {
    await mkdir(target);
    await Promise.all(['dev-portal.html','discounting.html','partner-growth-programs.html','css','js','fonts','images'].map(name =>
      cp(join(portfolio,name),join(target,name),{recursive:true})));
    const port = await freePort(), url = 'http://127.0.0.1:' + port;
    server = spawn(process.execPath, [join(project,'server.mjs')], { windowsHide:true,
      env:{...process.env, PORT:String(port), PORTFOLIO_DIR:target, FLOW_EVIDENCE_DIR:join(scratch,'evidence'), FLOW_RECORDINGS_DIR:join(scratch,'recordings'), FLOW_WATCH:'1'}, stdio:'inherit' });
    const latest = () => fetch(url+'/api/report').then(r=>r.json()).catch(()=>null);
    const baseline = await waitFor(async()=>{const r=await latest(); return r?.flows.length===3 && r;},'capturing the portfolio');
    const initialCases = baseline.flows.flatMap(f=>f.scenarios);
    assert.equal(initialCases.length,14);
    assert.ok(initialCases.every(s=>s.status === 'verified'));
    assert.ok(initialCases.flatMap(s=>s.frames).every(f=>f.image && f.checks.length));
    browser = await launchBrowser();
    const page = await browser.newPage({viewport:{width:1440,height:900}});
    const errors = []; page.on('pageerror', e=>errors.push(e.message));
    await page.goto(url);
    await page.getByRole('link', {name:/Watch the 9s demo/}).click();
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    const film = page.locator('video');
    assert.equal(await film.evaluate(v => v.duration), 9);
    await film.evaluate(v => {
      const seeked = new Promise(done => v.addEventListener('seeked', done, {once:true}));
      v.currentTime = 6;
      return seeked;
    });
    const segment = await fetch(url + '/walkthrough.mp4', {headers:{Range:'bytes=0-7'}});
    assert.equal(segment.status, 206);
    assert.equal(segment.headers.get('content-type'), 'video/mp4');
    assert.equal((await segment.arrayBuffer()).byteLength, 8);
    await page.getByRole('link', {name:'Explore the flow'}).click();
    await page.getByRole('heading', {name:'Promotion activation'}).waitFor();
    const picker = page.getByRole('combobox', {name:'Choose a walkthrough'});
    assert.equal(await picker.locator('option').count(), initialCases.length);
    assert.equal(await page.locator('#tools').evaluate(el=>el.open),false);
    assert.ok(await page.getByRole('region', {name:'Flow map'}).isVisible());
    assert.equal(await page.locator('.node[aria-pressed=true]').getAttribute('data-frame'),'edited');
    assert.match(await page.locator('.change-strip').innerText(), /Confirm activation[\s\S]*Review & go live/);
    const mapScale = () => page.locator('.graph-stage').evaluate(el => Number(el.style.getPropertyValue('--map-scale')));
    const initialScale = await mapScale();
    await page.getByRole('button', {name:'Zoom in'}).click();
    const enlarged = await mapScale();
    assert.ok(enlarged > initialScale);
    await page.locator('.node[aria-pressed=true]').press('ArrowRight');
    assert.equal(await page.locator('.node[aria-pressed=true]').getAttribute('data-frame'), 'rechecked');
    assert.equal(await mapScale(), enlarged);
    await page.locator('.node[aria-pressed=true]').press('ArrowLeft');
    await page.getByRole('button', {name:'Fit map to view'}).click();
    await page.setViewportSize({width:390,height:844});
    const proof = await page.locator('#state-evidence .shot').boundingBox(), map = await page.locator('#journey-map').boundingBox();
    assert.ok(map.y < 250 && map.y + map.height <= proof.y, 'lead with the open flow map on mobile');
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('button',{name:'Back to main path'}).click();
    assert.equal(await page.locator('.node[aria-pressed=true]').getAttribute('data-frame'),'review');
    const branch = page.getByRole('button',{name:/Edit after review/});
    await branch.focus(); await page.keyboard.press('Enter');
    await page.getByRole('button',{name:'Next state'}).click();
    const downloadSnapshot = async name => {
      await page.getByRole('button',{name:'Share walkthrough',exact:true}).click();
      const download = page.waitForEvent('download');
      await page.getByRole('button',{name:'Download HTML'}).click();
      const file = join(scratch,name);
      await (await download).saveAs(file);
      await page.getByRole('button',{name:'Close sharing'}).click();
      return pathToFileURL(file).href;
    };
    const offline = await browser.newContext({offline:true,viewport:{width:390,height:844}});
    const recipient = await offline.newPage(), requests = [];
    recipient.on('pageerror',error=>errors.push(error.message));
    recipient.on('request',request=>{ if (/^https?:/.test(request.url())) requests.push(request.url()); });
    const snapshot = await downloadSnapshot('walkthrough.html');
    await recipient.goto(snapshot);
    const embeddedMark = await recipient.locator('link[rel=icon]').getAttribute('href');
    assert.ok(embeddedMark.startsWith('data:image/svg+xml'));
    assert.equal(await recipient.locator('.brand img').getAttribute('src'),embeddedMark);
    const current = recipient.locator('[data-step]:visible');
    assert.equal(await current.count(),1);
    await recipient.getByRole('button', {name:'Fit map to view'}).click();
    assert.ok(await recipient.locator('[data-map]:visible .wires-narrow').isVisible());
    assert.ok(await recipient.locator('[data-map]:visible .edge-active').count());
    assert.match(await current.locator('h2').innerText(),/Updated terms/);
    await recipient.getByRole('link',{name:'Previous state',exact:false}).click();
    assert.match(await current.locator('h2').innerText(),/Review required again/);
    await current.locator('summary').click();
    assert.match(await current.locator('dl').innerText(),/Audience[\s\S]*Members/);
    assert.ok(await current.locator('img').evaluate(image=>image.complete && image.naturalWidth>0));
    await recipient.getByRole('button',{name:'Play walkthrough'}).click();
    await recipient.waitForFunction(()=>document.querySelector('[data-step]:not([hidden]) h2')?.textContent === 'Promotion settings');
    await recipient.getByRole('button',{name:'Pause walkthrough'}).click();
    await recipient.getByRole('link',{name:'Back to main path'}).click();
    await recipient.locator('#path-0').getByRole('link',{name:/Inspect step .*Activation preview/}).click();
    assert.equal(await current.getAttribute('data-path'),'0');
    assert.equal(await recipient.locator('.navigator .path').count(),2);
    assert.equal(await recipient.getByRole('button',{name:'Recheck live app'}).count(),0);
    assert.equal(await recipient.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    await picker.selectOption({label:'Refresh mid-setup'});
    assert.match(await page.locator('.change-strip').innerText(), /atlas-demo[\s\S]*staging-mesh/);
    await page.getByRole('button',{name:'Enlarge captured screen'}).click();
    assert.equal(await page.locator('#lightbox').evaluate(d=>d.open),true);
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Play walkthrough',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('.node[aria-pressed=true]')?.dataset.frame === 'refreshed');
    await picker.selectOption({label:'Activate a promotion'});
    await page.getByText('More tools',{exact:true}).click();
    await page.locator('[data-record]').click();
    const dialog = page.locator('.recorder');
    await dialog.locator('[name=scenario]').fill('Review promotions for members');
    await dialog.getByText('Starting state',{exact:true}).waitFor();
    const demo = page.frameLocator('.recorder iframe').locator('#pattern-activate');
    await demo.getByRole('button',{name:'Members',exact:true}).click();
    const checkpoint = dialog.getByRole('textbox',{name:'Name for checkpoint 2'});
    await checkpoint.fill('Members selected');
    await dialog.getByRole('checkbox',{name:'Include checkpoint 2'}).uncheck();
    await demo.getByRole('button',{name:'Review & go live',exact:true}).click();
    await dialog.getByRole('textbox',{name:'Name for checkpoint 3'}).fill('Review <members> & confirm');
    await dialog.getByRole('button',{name:'Save & verify'}).click();
    const recorded = await waitFor(async()=>{
      const r = await latest(); return r?.flows.find(f=>f.id==='activation')?.scenarios.find(s=>s.kind==='Recorded');
    },'verifying a recorded scenario');
    assert.equal(recorded.status,'verified');
    assert.equal(recorded.frames.at(-1).facts.Audience,'Members');
    assert.equal(recorded.frames.length,2);
    assert.equal(recorded.frames.at(-1).title,'Review <members> & confirm');
    await page.locator('.fork-choice[aria-pressed=true]').filter({hasText:recorded.title}).waitFor();
    for (const width of [1440,1024,768,390,320]) {
      await page.setViewportSize({width,height:820});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth), 'page overflow at '+width);
    }
    await picker.selectOption({label:'Use the minimum value'});
    assert.match(await page.locator('.facts').textContent(),/\$0\.00/);
    await recipient.goto(await downloadSnapshot('discount-boundary.html'));
    assert.equal(await recipient.locator('.navigator .path').count(),2);
    await picker.selectOption({label:'Adjust a room rate'});
    await recipient.goto(await downloadSnapshot('discount-main.html'));
    assert.equal(await recipient.locator('.navigator .path').count(),7);
    await page.goto(url+'/?flow=activation&view=example');
    await page.locator('.example-action strong').filter({hasText:'Confirm activation'}).waitFor();
    await recipient.goto(await downloadSnapshot('comparison.html'));
    assert.match(await recipient.locator('body').innerText(),/Tested comparison/);
    assert.match(await recipient.locator('.pair').innerText(),/Confirm activation/);
    assert.equal(await recipient.locator('.captures img').count(),2);
    const source = join(target,'js/demo-controls.mjs');
    const original = await readFile(source,'utf8');
    const reset = 'reviewed = false; button.textContent = label;';
    assert.ok(original.includes(reset));
    // Simulate a behavioral regression in the temporary checkout only.
    await writeFile(source,original.replace(reset,"reviewed = true; button.textContent = 'Confirm activation';"));
    const change = await waitFor(async()=>{
      const r = await latest(); return r?.changes.find(c=>c.flow==='activation' && c.frame==='edited' &&
        c.fields.some(f=>f.name==='Action' && f.from==='Review & go live' && f.to==='Confirm activation'));
    },'watching and comparing a portfolio edit');
    assert.equal(change.frame,'edited');
    await picker.selectOption({label:'Activate a promotion'});
    await page.getByText('More tools',{exact:true}).click();
    await page.getByRole('button',{name:'Compare captures'}).click();
    await page.locator('.change-grid .comparison-side').filter({hasText:'Now'})
      .getByText('Confirm activation',{exact:true}).first().waitFor();
    const changedReport = await latest();
    const changedFlow = changedReport.flows.find(f=>f.id==='activation');
    const changedCase = changedFlow.scenarios.find(s=>s.id==='edit-review');
    assert.equal(changedCase.status,'mismatch');
    assert.equal(changedCase.frames.find(f=>f.id==='rechecked').status,'unverified');
    await recipient.goto(await downloadSnapshot('latest-changes.html'));
    assert.match(await recipient.locator('main').innerText(),/Review & go live[\s\S]*Confirm activation/);
    assert.deepEqual(requests,[]);
    await offline.close();
    if (process.env.FLOW_EXPORT_EXAMPLE==='1') {
      const folder = join(project,'public/examples');
      await mkdir(folder,{recursive:true});
      const sample = { title:'Audience edits skip re-review', flow:'activation', action:'Change the audience after reviewing the promotion.',
        previous:changedFlow.previous, captured:changedFlow.captured, fields:change.fields.filter(f=>f.name==='Action') };
      for (const key of ['beforeImage','afterImage']) {
        const name = basename(change[key]);
        await cp(join(scratch,'evidence','images',name),join(folder,name));
        sample[key] = '/examples/' + name;
      }
      await writeFile(join(folder,'activation-review.json'),JSON.stringify(sample,null,2)+'\n');
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser?.close();
    if (server && server.exitCode===null) { const closed=once(server,'exit'); server.kill(); await closed; }
    const path = await realpath(scratch);
    if (dirname(path) === await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-qa-')) await rm(path,{recursive:true,force:true});
  }
});
