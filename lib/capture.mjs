import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { delimiter, dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { readFields } from '../public/read-fields.js';
import { compareCaptures } from './compare.mjs';
import { project, target, evidence } from './config.mjs';
import { recordedScenarios } from './recordings.mjs';

const require = createRequire(import.meta.url);
const { flows } = target;
export async function launchBrowser() {
  const module = require.resolve('playwright', {
    paths: [project, resolve(dirname(process.execPath), '..'), ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(delimiter).filter(Boolean) : [])]
  });
  const { chromium } = require(module);
  const executablePath = [
    process.env.CHROME_PATH, chromium.executablePath(), 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].find(path => path && existsSync(path));
  try {
    return await chromium.launch({ executablePath, headless: true });
  } catch (error) {
    if (!executablePath && error.message.includes("Executable doesn't exist")) {
      throw Error('Capture needs Chromium. Run npx playwright install chromium, then retry.', { cause: error });
    }
    throw error;
  }
}
export async function readReport() {
  try { return JSON.parse(await readFile(join(evidence, 'report.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (target.seed && existsSync(join(target.seed, 'report.json'))) return JSON.parse(await readFile(join(target.seed, 'report.json'), 'utf8'));
  return null;
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const cleanError = error => String(error.message).replace(/\x1b\[[0-9;]*m/g, '').split('\nCall log:')[0].slice(0, 700);
const flowTimeout = flow => flow.timeout ?? target.timeout ?? 6500;
const flowViewport = flow => flow.viewport ?? target.viewport ?? { width: 1280, height: 900 };
export function matchCheck(actual, expected) {
  const value = actual ?? '';
  if (expected instanceof RegExp) {
    expected.lastIndex = 0;
    return expected.test(value);
  }
  if (expected && typeof expected === 'object') {
    if (typeof expected.contains === 'string') return value.includes(expected.contains);
    if (typeof expected.match === 'string') return new RegExp(expected.match).test(value);
  }
  return value === expected;
}
export function formatExpected(expected) {
  if (expected && typeof expected === 'object' && !(expected instanceof RegExp)) {
    if (typeof expected.contains === 'string') return 'contains "' + expected.contains + '"';
    if (typeof expected.match === 'string') return '/' + expected.match + '/';
  }
  return String(expected);
}
async function openPage(context, url, flow) {
  const page = await context.newPage();
  const timeout = flowTimeout(flow);
  page.setDefaultTimeout(timeout);
  try {
    const response = await page.goto(new URL(flow.path, url).href, { waitUntil: 'domcontentloaded', timeout: Math.max(18000, timeout * 2) });
    if (!response?.ok()) throw Error('Target page returned HTTP ' + response?.status());
    const root = page.locator(flow.root);
    await root.locator(flow.ready).waitFor();
    await root.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready);
    return { page, root };
  } catch (error) { await page.close(); throw error; }
}
async function screenshot(targetNode, options = {}, imageDir = join(evidence, 'images')) {
  const bytes = await targetNode.screenshot({ type: 'jpeg', quality: 77, animations: 'disabled', caret: 'hide', ...options });
  const name = hash(bytes).slice(0, 24) + '.jpg';
  const path = join(imageDir, name);
  if (!existsSync(path)) {
    await mkdir(imageDir, { recursive: true });
    await writeFile(path, bytes);
  }
  return '/evidence/images/' + name;
}
async function checkpointFacts(root, flow, expected) {
  if (!flow.observe) return root.evaluate(flow.read);
  const timeout = flowTimeout(flow);
  const budget = flow.checkpointTimeout ?? target.checkpointTimeout ?? Math.min(timeout, Math.max(250, Math.round(timeout * 2500 / 6500)));
  const deadline = Date.now() + budget;
  for (;;) {
    try {
      const facts = await root.evaluate(readFields, flow.observe);
      if (Object.entries(expected).every(([name, value]) => matchCheck(facts[name], value)) || Date.now() >= deadline) return facts;
    } catch (error) { if (Date.now() >= deadline) throw error; }
    await delay(75);
  }
}
export async function captureScenario(browser, url, flow, definition, imageDir = join(evidence, 'images')) {
  const { steps, ...result } = definition;
  result.frames = [];
  const context = await browser.newContext({ viewport: flowViewport(flow), deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'en-US' });
  let stopReason;
  try {
    let handles;
    for (const { id, title, trigger, run, check } of steps) {
      const frame = { id, title, trigger, status: 'unverified', facts: {}, checks: [] };
      result.frames.push(frame);
      if (stopReason) { frame.reason = stopReason; continue; }
      try {
        handles ??= await openPage(context, url, flow);
        const { root, page } = handles;
        if (run) await run(root, page);
        frame.facts = await checkpointFacts(root, flow, check);
        frame.image = await screenshot(root, {}, imageDir);
        frame.checks = Object.entries(check).map(([label, expected]) => ({
          label, actual: frame.facts[label] ?? '', expected: formatExpected(expected),
          passed: matchCheck(frame.facts[label], expected)
        }));
        frame.status = frame.checks.every(c => c.passed) ? 'verified' : 'mismatch';
        if (frame.status === 'mismatch') stopReason = 'The preceding state differed from the scenario.';
      } catch (error) {
        frame.reason = cleanError(error);
        if (handles) {
          try { frame.image = await screenshot(handles.root, { timeout: 1500 }, imageDir); } catch {
            try {
              if (handles.page && !handles.page.isClosed()) {
                frame.image = await screenshot(handles.page, { timeout: 1500 }, imageDir);
              }
            } catch {}
          }
        }
        stopReason = 'The preceding action could not be completed.';
      }
    }
  } finally { await context.close(); }
  result.status = result.frames.some(f => f.status === 'mismatch') ? 'mismatch'
    : result.frames.every(f => f.status === 'verified') ? 'verified' : 'unverified';
  return result;
}
export async function resolveScenarios(browser, url, flow, progress = () => {}) {
  const needsPage = flow.dynamicScenarios ?? flow.scenarios.length > 0;
  if (!needsPage) return flow.scenarios();
  progress(flow.title + ' · inspecting controls');
  const ctx = await browser.newContext({ viewport: flowViewport(flow), reducedMotion: 'reduce' });
  try { const { root } = await openPage(ctx, url, flow); return await flow.scenarios(root); }
  finally { await ctx.close(); }
}
export async function inspectSources(flow) {
  const files = new Map(await Promise.all(flow.source.map(async name => [name, await readFile(join(target.sourceRoot, name), 'utf8')])));
  const rules = flow.rules.flatMap(rule => {
    const content = files.get(rule.file);
    const offset = content.indexOf(rule.find);
    return offset < 0 ? [] : [{ file: rule.file, line: content.slice(0, offset).split('\n').length,
      label: rule.label, covers: rule.covers, excerpt: content.slice(offset).split('\n')[0].trim() }];
  });
  const contents = [...files.values()].join('\0');
  const signature = flow.fingerprintSeed ? flow.fingerprintSeed + contents.replace(/\r\n/g, '\n') : contents;
  return { fingerprint: hash(signature).slice(0, 12), rules };
}
export async function capture({ url, ids = flows.map(f => f.id), progress = () => {} }) {
  await mkdir(join(evidence, 'images'), { recursive: true });
  // An OS-owned reservation releases automatically if the runner is interrupted.
  const lock = createServer(socket => socket.end());
  const key = hash(process.platform === 'win32' ? evidence.toLowerCase() : evidence).slice(0,24);
  const endpoint = process.platform === 'win32' ? {path:'\\\\.\\pipe\\flow-atlas-' + key}
    : process.platform === 'linux' ? {path:'\0flow-atlas-' + key}
    : {port:23500 + parseInt(key.slice(0,8),16) % 18000,host:'127.0.0.1'};
  await new Promise((ok, fail) => lock.once('error', e => fail(e.code === 'EADDRINUSE'
    ? Error('The capture lock is busy. Retry after the current run finishes.') : e)).listen(endpoint, ok));
  let browser;
  const temporary = join(evidence, randomUUID() + '.tmp');
  try {
    const before = await readReport();
    const collected = new Map((before?.flows || []).map(flow => [flow.id, flow]));
    browser = await launchBrowser();
    for (const flow of flows.filter(item => ids.includes(item.id))) {
      const definitions = await resolveScenarios(browser, url, flow, progress);
      definitions.push(...await recordedScenarios(flow.id, definitions[0].steps[0].id));
      const source = await inspectSources(flow);
      const scenarios = [];
      for (const def of definitions) {
        progress(flow.title + ' · ' + def.title);
        scenarios.push(await captureScenario(browser, url, flow, def));
      }
      const entry = { id: flow.id, title: flow.title, product: flow.product, icon: flow.icon, path: flow.path,
        surface: { root: flow.root, ready: flow.ready, observe: flow.observe }, captured: new Date().toISOString(), source, scenarios };
      const previous = collected.get(flow.id);
      entry.previous = previous?.captured || null;
      entry.changes = previous ? compareCaptures({ flows: [previous] }, { flows: [entry] }) : [];
      collected.set(flow.id, entry);
    }
    const report = { version: 1, id: randomUUID(), captured: new Date().toISOString(), previous: before?.captured || null,
      browser: 'Chromium ' + browser.version(), flows: flows.map(f => collected.get(f.id)).filter(Boolean) };
    report.changes = report.flows.flatMap(flow => flow.changes || []);
    await writeFile(temporary, JSON.stringify(report, null, 2) + '\n');
    await rename(temporary, join(evidence, 'report.json'));
    return report;
  } finally {
    try { await browser?.close(); } finally {
      await unlink(temporary).catch(() => {});
      lock.close();
    }
  }
}
