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
function resolvePlaywright() {
  const paths = [
    project,
    process.cwd(),
    resolve(dirname(process.execPath), '..'),
    ...(process.env.NODE_PATH ? process.env.NODE_PATH.split(delimiter).filter(Boolean) : [])
  ];
  for (const pkg of ['playwright', 'playwright-core']) {
    try { return require.resolve(pkg, { paths }); } catch {}
    try { return require.resolve(pkg); } catch {}
  }
  throw Error('Capture needs playwright (or playwright-core). Run npm install and npx playwright install chromium.');
}
export async function launchBrowser({ headless = true } = {}) {
  const { chromium } = require(resolvePlaywright());
  let bundledPath = null;
  try { bundledPath = chromium.executablePath(); } catch {}
  const executablePath = [
    process.env.CHROME_PATH, bundledPath, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ].find(path => path && existsSync(path));
  try {
    return await chromium.launch({ executablePath, headless });
  } catch (error) {
    if (!executablePath && error.message.includes("Executable doesn't exist")) {
      throw Error('Capture needs Chromium. Run npx playwright install chromium, then retry.', { cause: error });
    }
    throw error;
  }
}
export async function readReport(evidenceDir = evidence, seedDir = target.seed) {
  try { return JSON.parse(await readFile(join(evidenceDir, 'report.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (seedDir && existsSync(join(seedDir, 'report.json'))) return JSON.parse(await readFile(join(seedDir, 'report.json'), 'utf8'));
  return null;
}
async function atomicWriteJson(file, data) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const temporary = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, JSON.stringify(data, null, 2) + '\n');
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return data;
}
export async function readBaseline(evidenceDir = evidence) {
  try { return JSON.parse(await readFile(join(evidenceDir, 'baseline.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return null;
}
export async function saveBaseline(report, evidenceDir = evidence) {
  const data = report ?? await readReport(evidenceDir, null);
  if (!data) throw Error('No captured report found. Run flow-atlas capture first.');
  return atomicWriteJson(join(evidenceDir, 'baseline.json'), data);
}
export async function clearBaseline(evidenceDir = evidence) {
  try { await unlink(join(evidenceDir, 'baseline.json')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export async function pinBaseline(evidenceDir = evidence, seedDir = null) {
  const current = await readReport(evidenceDir, seedDir);
  if (!current) throw Error('No captured report found. Run flow-atlas capture first.');
  const baselineTime = current.captured || new Date().toISOString();
  const pinned = {
    ...current,
    id: randomUUID(),
    captured: current.captured || baselineTime,
    previous: baselineTime,
    baseline: baselineTime,
    flows: (current.flows || []).map(flow => ({
      ...flow,
      previous: flow.captured || baselineTime,
      baseline: flow.captured || baselineTime,
      changes: []
    })),
    changes: []
  };
  await saveBaseline(pinned, evidenceDir);
  await atomicWriteJson(join(evidenceDir, 'report.json'), pinned);
  return pinned;
}
export async function unpinBaseline(evidenceDir = evidence, seedDir = null) {
  await clearBaseline(evidenceDir);
  const current = await readReport(evidenceDir, seedDir);
  if (!current) return null;
  const hadTopBaseline = Boolean(current.baseline);
  const flows = (current.flows || []).map(flow => (
    hadTopBaseline || flow.baseline
      ? { ...flow, baseline: null, previous: null, changes: [] }
      : { ...flow, baseline: null }
  ));
  const updated = {
    ...current,
    id: randomUUID(),
    baseline: null,
    ...(hadTopBaseline ? { previous: null } : {}),
    flows,
    changes: flows.flatMap(flow => flow.changes || [])
  };
  await atomicWriteJson(join(evidenceDir, 'report.json'), updated);
  return updated;
}
function isVisualOnlyFlow(flow) {
  const observe = flow?.surface?.observe ?? flow?.observe;
  return Boolean(observe && Object.keys(observe).length === 0);
}
function compareFlowAgainstBaseline(flow, baselineEntry) {
  if (!baselineEntry) {
    return { ...flow, baseline: null, previous: null, changes: [] };
  }
  const pinned = baselineEntry.captured || null;
  return {
    ...flow,
    baseline: pinned,
    previous: pinned,
    changes: compareCaptures({ flows: [baselineEntry] }, { flows: [flow] }, {
      includeVisual: isVisualOnlyFlow(flow)
    })
  };
}
export function reconcileReportBaseline(report, baseline) {
  if (!report) return null;
  const validBaseline = baseline && typeof baseline === 'object' && Array.isArray(baseline.flows) ? baseline : null;
  const pinned = validBaseline?.captured || null;
  if (!validBaseline) {
    const hadTopBaseline = Boolean(report.baseline);
    const hadAnyFlowBaseline = (report.flows || []).some(flow => Boolean(flow.baseline));
    if (!hadTopBaseline && !hadAnyFlowBaseline) return report;
    const flows = (report.flows || []).map(flow => (
      hadTopBaseline || flow.baseline
        ? { ...flow, baseline: null, previous: null, changes: [] }
        : { ...flow, baseline: null }
    ));
    return {
      ...report,
      baseline: null,
      ...(hadTopBaseline ? { previous: null } : {}),
      flows,
      changes: flows.flatMap(flow => flow.changes || [])
    };
  }
  const baselineFlows = new Map(validBaseline.flows.map(flow => [flow.id, flow]));
  const inSync = (report.baseline || null) === pinned &&
    (report.flows || []).every(flow => (flow.baseline || null) === (baselineFlows.get(flow.id)?.captured || null));
  if (inSync) return report;
  const flows = (report.flows || []).map(flow => compareFlowAgainstBaseline(flow, baselineFlows.get(flow.id)));
  return {
    ...report,
    baseline: pinned,
    previous: pinned,
    flows,
    changes: flows.flatMap(flow => flow.changes || [])
  };
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const cleanError = error => String(error.message).replace(/\x1b\[[0-9;]*m/g, '').split('\nCall log:')[0].slice(0, 700);
const flowTimeout = (flow, projectTarget = target) => flow.timeout ?? projectTarget.timeout ?? 6500;
const flowViewport = (flow, projectTarget = target) => flow.viewport ?? projectTarget.viewport ?? { width: 1280, height: 900 };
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
async function openPage(context, url, flow, projectTarget = target) {
  const page = await context.newPage();
  const timeout = flowTimeout(flow, projectTarget);
  page.setDefaultTimeout(timeout);
  try {
    const response = await page.goto(new URL(flow.path, url).href, { waitUntil: 'domcontentloaded', timeout: Math.max(18000, timeout * 2) });
    if (!response?.ok()) throw Error('Target page returned HTTP ' + response?.status());
    const root = page.locator(flow.root);
    if (flow.ready) await root.locator(flow.ready).waitFor();
    else await root.waitFor({ state: 'visible' });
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
async function checkpointFacts(root, flow, expected, projectTarget = target) {
  if (!flow.observe && flow.read) return root.evaluate(flow.read);
  if (!flow.observe || !Object.keys(flow.observe).length) {
    if (typeof root.waitFor === 'function') await root.waitFor({ state: 'visible' });
    await delay(120);
    return {};
  }
  const timeout = flowTimeout(flow, projectTarget);
  const budget = flow.checkpointTimeout ?? projectTarget.checkpointTimeout ?? Math.min(timeout, Math.max(250, Math.round(timeout * 2500 / 6500)));
  const deadline = Date.now() + budget;
  for (;;) {
    try {
      const facts = await root.evaluate(readFields, flow.observe);
      if (Object.entries(expected).every(([name, value]) => matchCheck(facts[name], value)) || Date.now() >= deadline) return facts;
    } catch (error) { if (Date.now() >= deadline) throw error; }
    await delay(75);
  }
}
export async function captureScenario(browser, url, flow, definition, imageDir = join(evidence, 'images'), projectTarget = target) {
  const { steps, ...result } = definition;
  result.frames = [];
  const context = await browser.newContext({ viewport: flowViewport(flow, projectTarget), deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'en-US' });
  let stopReason;
  try {
    let handles;
    for (const { id, title, trigger, run, check } of steps) {
      const frame = { id, title, trigger, status: 'unverified', facts: {}, checks: [] };
      result.frames.push(frame);
      if (stopReason) { frame.reason = stopReason; continue; }
      try {
        handles ??= await openPage(context, url, flow, projectTarget);
        const { root, page } = handles;
        if (run) await run(root, page);
        frame.facts = await checkpointFacts(root, flow, check, projectTarget);
        frame.image = await screenshot(root, {}, imageDir);
        const entries = Object.entries(check || {});
        frame.checks = entries.map(([label, expected]) => ({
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
export async function resolveScenarios(browser, url, flow, progress = () => {}, projectTarget = target) {
  const needsPage = flow.dynamicScenarios ?? flow.scenarios.length > 0;
  if (!needsPage) return flow.scenarios();
  progress(flow.title + ' · inspecting controls');
  const ctx = await browser.newContext({ viewport: flowViewport(flow, projectTarget), reducedMotion: 'reduce' });
  try { const { root } = await openPage(ctx, url, flow, projectTarget); return await flow.scenarios(root); }
  finally { await ctx.close(); }
}
export async function inspectSources(flow, sourceRoot = target.sourceRoot) {
  const files = new Map(await Promise.all(flow.source.map(async name => [name, await readFile(join(sourceRoot, name), 'utf8')])));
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
export async function capture({ url, ids, progress = () => {}, projectTarget = target, evidenceDir = evidence, saveBaseline: pin = false, browser: externalBrowser = null }) {
  const activeFlows = projectTarget.flows;
  const targetIds = ids ?? activeFlows.map(f => f.id);
  const imageDir = join(evidenceDir, 'images');
  await mkdir(imageDir, { recursive: true });
  // An OS-owned reservation releases automatically if the runner is interrupted.
  const lock = createServer(socket => socket.end());
  const key = hash(process.platform === 'win32' ? evidenceDir.toLowerCase() : evidenceDir).slice(0,24);
  const endpoint = process.platform === 'win32' ? {path:'\\\\.\\pipe\\flow-atlas-' + key}
    : process.platform === 'linux' ? {path:'\0flow-atlas-' + key}
    : {port:23500 + parseInt(key.slice(0,8),16) % 18000,host:'127.0.0.1'};
  await new Promise((ok, fail) => lock.once('error', e => fail(e.code === 'EADDRINUSE'
    ? Error('The capture lock is busy. Retry after the current run finishes.') : e)).listen(endpoint, ok));
  let browser;
  try {
    const before = await readReport(evidenceDir, projectTarget.seed);
    const rawBaseline = await readBaseline(evidenceDir);
    const baseline = rawBaseline && typeof rawBaseline === 'object' && Array.isArray(rawBaseline.flows) ? rawBaseline : null;
    const collected = new Map((before?.flows || []).map(flow => [flow.id, flow]));
    const baselineFlows = new Map((baseline?.flows || []).map(flow => [flow.id, flow]));
    const capturedIds = new Set();
    browser = externalBrowser || await launchBrowser();
    for (const flow of activeFlows.filter(item => targetIds.includes(item.id))) {
      capturedIds.add(flow.id);
      const definitions = await resolveScenarios(browser, url, flow, progress, projectTarget);
      if (projectTarget === target) definitions.push(...await recordedScenarios(flow.id, definitions[0].steps[0].id));
      const source = await inspectSources(flow, projectTarget.sourceRoot);
      const scenarios = [];
      for (const def of definitions) {
        progress(flow.title + ' · ' + def.title);
        scenarios.push(await captureScenario(browser, url, flow, def, imageDir, projectTarget));
      }
      const entry = { id: flow.id, title: flow.title, product: flow.product, icon: flow.icon, path: flow.path,
        surface: { root: flow.root, ready: flow.ready, observe: flow.observe }, captured: new Date().toISOString(), source, scenarios };
      const previous = collected.get(flow.id);
      const baselineEntry = baselineFlows.get(flow.id);
      const compareTarget = baseline ? baselineEntry : previous;
      entry.baseline = baselineEntry?.captured || null;
      entry.previous = baseline ? (baselineEntry?.captured || null) : (previous?.captured || null);
      entry.changes = compareTarget ? compareCaptures({ flows: [compareTarget] }, { flows: [entry] }, {
        includeVisual: Boolean(flow.observe && Object.keys(flow.observe).length === 0)
      }) : [];
      collected.set(flow.id, entry);
    }
    const capturedAt = new Date().toISOString();
    let reportFlows = activeFlows.map(f => collected.get(f.id)).filter(Boolean);
    let baselineToSave = null;
    if (pin) {
      const nextBaselineFlows = new Map(baselineFlows);
      reportFlows = reportFlows.map(flow => {
        if (capturedIds.has(flow.id)) {
          const pinnedFlow = {
            ...flow,
            baseline: flow.captured || capturedAt,
            previous: flow.captured || capturedAt,
            changes: []
          };
          nextBaselineFlows.set(flow.id, pinnedFlow);
          return pinnedFlow;
        }
        const existingBaseline = nextBaselineFlows.get(flow.id);
        return (flow.baseline || null) === (existingBaseline?.captured || null) && Boolean(existingBaseline)
          ? flow
          : compareFlowAgainstBaseline(flow, existingBaseline);
      });
      const baselineFlowList = activeFlows.map(f => nextBaselineFlows.get(f.id)).filter(Boolean);
      baselineToSave = {
        version: 1,
        id: randomUUID(),
        captured: capturedAt,
        previous: capturedAt,
        baseline: capturedAt,
        browser: 'Chromium ' + browser.version(),
        flows: baselineFlowList,
        changes: []
      };
    } else {
      reportFlows = reportFlows.map(flow => {
        if (capturedIds.has(flow.id)) return flow;
        if (baseline) {
          const baselineEntry = baselineFlows.get(flow.id);
          return (flow.baseline || null) === (baselineEntry?.captured || null)
            ? flow
            : compareFlowAgainstBaseline(flow, baselineEntry);
        }
        return flow.baseline ? { ...flow, baseline: null, previous: null, changes: [] } : flow;
      });
    }
    const report = {
      version: 1,
      id: randomUUID(),
      captured: capturedAt,
      previous: pin ? capturedAt : (baseline ? (baseline.captured || null) : (before?.captured || null)),
      baseline: pin ? capturedAt : (baseline?.captured || null),
      browser: 'Chromium ' + browser.version(),
      flows: reportFlows,
      changes: reportFlows.flatMap(flow => flow.changes || [])
    };
    if (baselineToSave && baselineToSave.flows.length === report.flows.length &&
        baselineToSave.flows.every((flow, index) => flow === report.flows[index])) {
      baselineToSave = report;
    }
    await atomicWriteJson(join(evidenceDir, 'report.json'), report);
    if (baselineToSave) await saveBaseline(baselineToSave, evidenceDir);
    return report;
  } finally {
    try { if (!externalBrowser) await browser?.close(); } finally {
      lock.close();
    }
  }
}
