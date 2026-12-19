import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { project } from '../lib/config.mjs';
import { launchBrowser } from '../lib/capture.mjs';

const exec = promisify(execFile);

test('record a static project and map a running app on first launch', {timeout:90000}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-project-'));
  const own = join(scratch, 'Task tracker'), remote = join(scratch, 'Running app');
  const site = join(own, 'published');
  const env = { ...process.env, FLOW_WATCH:'0' };
  for (const key of ['FLOW_ATLAS_CONFIG','PORTFOLIO_DIR','FLOW_RECORDINGS_DIR','FLOW_EVIDENCE_DIR']) delete env[key];
  const html = `<main id="ticket"><input aria-label="Task" value="Initial"><output>Open</output>
    <button onclick="setTimeout(() => document.querySelector('output').textContent = 'Done', 180)">Finish</button></main>`;
  const flow = { id:'activation', title:'Finish a task', path:'ticket.html', root:'#ticket',
    observe:{ State:'output', Task:{selector:'input',property:'value'} },
    steps:{
      open:{title:'Open',expect:{State:'Open'}},
      rename:{title:'Rename',actions:[{fill:'input',value:'Updated'}],expect:{Task:'Updated'}},
      done:{title:'Done',actions:[{click:'button'}],expect:{State:'Done'}}
    }, paths:[{id:'main',title:'Finish',steps:['open','done']},{id:'rename',title:'Rename first',steps:['open','rename','done']}] };
  const report = dir => readFile(join(dir,'.flow-atlas','evidence','report.json'),'utf8').then(JSON.parse);
  let app, viewer, browser;
  try {
    await Promise.all([mkdir(site,{recursive:true}),mkdir(remote)]);
    await writeFile(join(site,'ticket.html'),html);
    const config = join(own,'flow-atlas.config.json');
    await writeFile(config, JSON.stringify({name:'Task tracker',publicDir:'published',flows:[flow]}));
    await exec(process.execPath,[join(project,'capture.mjs'),'--config',config,'activation'],{env,windowsHide:true});
    const baseline = await report(own);
    assert.deepEqual(baseline.flows[0].scenarios.map(s=>s.status), ['verified','verified']);
    assert.equal(baseline.flows[0].scenarios[1].frames.at(-1).facts.Task,'Updated');

    // Reserve a free port and release it immediately before starting the viewer.
    const holder = createServer();
    holder.listen(0,'127.0.0.1'); await once(holder,'listening');
    const port = holder.address().port;
    await new Promise(done=>holder.close(done));
    const url = 'http://127.0.0.1:' + port;
    viewer = spawn(process.execPath,[join(project,'server.mjs')],{cwd:own,env:{...env,PORT:String(port)},windowsHide:true,stdio:'ignore'});
    for (let i=0;i<80;i++) {
      if (await fetch(url+'/api/status').then(r=>r.ok).catch(()=>false)) break;
      await delay(100);
    }
    browser = await launchBrowser();
    const page = await browser.newPage({viewport:{width:390,height:844}});
    await page.goto(url);
    await page.getByRole('heading',{name:'Finish a task'}).waitFor();
    assert.equal(await page.locator('.workspace').textContent(),'Task tracker');
    await page.getByRole('button',{name:'Inspect step 2, Rename'}).click();
    await page.locator('#lightbox[open]').waitFor({ state: 'visible' });
    assert.match(await page.locator('#lightbox .change-strip').innerText(),/Initial[\s\S]*Updated/);
    await page.keyboard.press('Escape');
    await page.locator('#lightbox[open]').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.route-note').innerText(),'Branches at Open · Rejoins at Done');
    for (const width of [320,768,1024,1440]) {
      await page.setViewportSize({width,height:820});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      const nodes = await page.locator('.node').all();
      assert.ok(nodes.length && await Promise.all(nodes.map(n=>n.isVisible())).then(all=>all.every(Boolean)));
    }
    await page.locator('#tools > summary').click();
    await page.getByRole('button',{name:'Record a walkthrough'}).click();
    const dialog = page.locator('.recorder');
    await dialog.getByText('Starting state',{exact:true}).waitFor();
    await dialog.locator('[name=scenario]').fill('Finish from recorder');
    await page.frameLocator('.recorder iframe').getByRole('button',{name:'Finish'}).click();
    await dialog.getByRole('textbox',{name:'Name for checkpoint 2'}).waitFor();
    await dialog.getByRole('button',{name:'Save & verify'}).click();
    await page.locator('.fork-choice[aria-pressed=true]').filter({hasText:'Finish from recorder'}).waitFor();
    const recorded = (await report(own)).flows[0].scenarios.find(s=>s.title==='Finish from recorder');
    assert.equal(recorded.status,'verified');
    assert.equal(recorded.frames.at(-1).facts.State,'Done');

    app = createServer((req,res) => {
      if (req.url !== '/app/ticket.html') return res.writeHead(404).end();
      res.writeHead(200,{'content-type':'text/html'}).end(html);
    });
    app.listen(0,'127.0.0.1'); await once(app,'listening');
    const baseURL = 'http://127.0.0.1:' + app.address().port + '/app/';
    const cli = join(project,'bin','flow-atlas.mjs');
    const remoteConfig = join(remote,'flow-atlas.config.json');
    await exec(process.execPath,[cli,'init'],{cwd:remote,env,windowsHide:true});
    const configData = JSON.parse(await readFile(remoteConfig,'utf8'));
    configData.baseURL = baseURL;
    const [starter] = configData.flows;
    starter.path = 'ticket.html';
    starter.steps.draft.expect.Status = 'Open';
    starter.steps.review.actions = [{click:'button'}];
    starter.steps.review.expect.Status = 'Done';
    await writeFile(remoteConfig,JSON.stringify(configData));
    await exec(process.execPath,[cli,'init'],{cwd:remote,env,windowsHide:true});
    assert.deepEqual(JSON.parse(await readFile(remoteConfig,'utf8')),configData);

    const stopped = once(viewer,'exit');
    viewer.kill();
    await stopped;
    viewer = spawn(process.execPath,[cli],{cwd:remote,env:{...env,PORT:String(port)},windowsHide:true,stdio:['ignore','pipe','inherit']});
    await once(viewer.stdout,'data');
    await page.goto(url);
    await page.getByRole('heading',{name:starter.title,exact:true}).waitFor();
    const [scenario] = (await report(remote)).flows[0].scenarios;
    assert.equal(scenario.id,'main');
    assert.equal(scenario.status,'verified');
    assert.deepEqual(scenario.frames.map(f=>f.facts.Status),['Open','Done']);
    assert.equal(await page.locator('#tools').evaluate(el=>el.open),false);
    assert.equal((await report(own)).id === (await report(remote)).id,false);
  } finally {
    await browser?.close();
    if (viewer && viewer.exitCode===null) {const end=once(viewer,'exit');viewer.kill();await end;}
    if (app) await new Promise(done=>app.close(done));
    const path = await realpath(scratch);
    if (dirname(path)===await realpath(tmpdir()) && basename(path).startsWith('flow-atlas-project-')) await rm(path,{recursive:true,force:true});
  }
});
