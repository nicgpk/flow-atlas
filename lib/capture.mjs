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
async function collectHitMap(page, rootSelector = 'body') {
  try {
    if (!page || typeof page.evaluate !== 'function') return null;
    return await page.evaluate(selector => {
      const rootEl = document.querySelector(selector || 'body') || document.body;
      if (!rootEl) return null;
      const rootRect = rootEl.getBoundingClientRect();
      if (!rootRect || rootRect.width < 1 || rootRect.height < 1) return null;
      const round4 = n => Math.round(n * 10000) / 10000;
      const clamp01 = n => Math.max(0, Math.min(1, n));
      const cssEscape = value => (typeof CSS !== 'undefined' && CSS.escape)
        ? CSS.escape(value)
        : String(value).replace(/([^\w-])/g, '\\$1');
      const attrEscape = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const compactColor = value => {
        const match = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(String(value || ''));
        if (!match) return '';
        const alpha = match[4] === undefined ? 1 : Number(match[4]);
        if (alpha === 0) return '';
        if (alpha < 1) return `rgba(${match[1]},${match[2]},${match[3]},${Math.round(alpha * 100) / 100})`;
        return '#' + [match[1], match[2], match[3]].map(v => Number(v).toString(16).padStart(2, '0')).join('');
      };
      const isUnique = selector => {
        try { return rootEl.querySelectorAll(selector).length === 1; } catch { return false; }
      };
      const buildSelector = node => {
        const tag = node.tagName.toLowerCase();
        for (const attr of ['data-testid', 'data-test', 'data-cy']) {
          const val = node.getAttribute(attr);
          if (val && val.length <= 64) {
            const sel = `[${attr}="${attrEscape(val)}"]`;
            if (isUnique(sel)) return sel;
          }
        }
        if (node.id && node.id.length <= 64 && !/^\d/.test(node.id)) {
          const sel = '#' + cssEscape(node.id);
          if (isUnique(sel)) return sel;
        }
        const nameAttr = node.getAttribute('name');
        if (nameAttr && nameAttr.length <= 64) {
          const sel = `${tag}[name="${attrEscape(nameAttr)}"]`;
          if (isUnique(sel)) return sel;
        }
        for (const attr of node.attributes || []) {
          if (attr.name.startsWith('data-') && attr.name !== 'data-reactid' && attr.value.length <= 48) {
            const sel = attr.value ? `[${attr.name}="${attrEscape(attr.value)}"]` : `[${attr.name}]`;
            if (isUnique(sel)) return sel;
          }
        }
        const ariaLabel = node.getAttribute('aria-label');
        if (ariaLabel && ariaLabel.length <= 64) {
          const sel = `${tag}[aria-label="${attrEscape(ariaLabel)}"]`;
          if (isUnique(sel)) return sel;
        }
        const parts = [];
        let cur = node;
        while (cur && cur !== rootEl && cur.nodeType === 1 && parts.length < 4) {
          const t = cur.tagName.toLowerCase();
          if (cur.id && cur.id.length <= 48 && !/^\d/.test(cur.id)) {
            parts.unshift('#' + cssEscape(cur.id));
            break;
          }
          const parent = cur.parentElement;
          let segment = t;
          if (parent) {
            const siblings = [...parent.children].filter(child => child.tagName === cur.tagName);
            if (siblings.length > 1) segment += `:nth-of-type(${siblings.indexOf(cur) + 1})`;
          }
          parts.unshift(segment);
          cur = parent;
        }
        return parts.join(' > ') || tag;
      };
      const implicitRole = node => {
        const explicit = node.getAttribute('role');
        if (explicit) return explicit;
        const tag = node.tagName.toLowerCase();
        if (tag === 'button') return 'button';
        if (tag === 'a' && node.hasAttribute('href')) return 'link';
        if (tag === 'select') return 'combobox';
        if (tag === 'textarea') return 'textbox';
        if (tag === 'input') {
          const type = (node.getAttribute('type') || 'text').toLowerCase();
          if (['button', 'submit', 'reset'].includes(type)) return 'button';
          if (type === 'checkbox') return 'checkbox';
          if (type === 'radio') return 'radio';
          return 'textbox';
        }
        if (/^h[1-6]$/.test(tag)) return 'heading';
        if (tag === 'img') return 'img';
        if (tag === 'nav') return 'navigation';
        if (tag === 'dialog') return 'dialog';
        return '';
      };
      const sourceHint = node => {
        try {
          const direct = node.getAttribute('data-source') || node.getAttribute('data-component');
          if (direct) return direct.slice(0, 120);
          const fiberKey = Object.keys(node).find(k => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
          if (!fiberKey) return '';
          let fiber = node[fiberKey];
          for (let depth = 0; fiber && depth < 6; depth++, fiber = fiber.return) {
            const src = fiber._debugSource;
            if (src?.fileName) {
              const file = String(src.fileName).replace(/^.*[/\\](src|app|components|pages|public)[/\\]/i, '$1/');
              return src.lineNumber ? `${file}:${src.lineNumber}` : file;
            }
          }
        } catch {}
        return '';
      };
      const interactiveTags = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary', 'label', 'option']);
      const semanticTags = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'li', 'dt', 'dd', 'th', 'td', 'blockquote', 'code', 'pre', 'img', 'svg', 'figure', 'nav', 'header', 'footer', 'aside', 'section', 'article', 'form', 'dialog']);
      const candidates = [];
      const seenBoxes = new Set();
      for (const node of rootEl.querySelectorAll('*')) {
        const tag = node.tagName.toLowerCase();
        if (['script', 'style', 'noscript', 'meta', 'link', 'br', 'hr', 'path', 'g', 'circle', 'rect', 'line', 'polygon', 'defs', 'marker'].includes(tag)) continue;
        const rect = node.getBoundingClientRect();
        if (!rect || rect.width < 6 || rect.height < 6) continue;
        const left = Math.max(rect.left, rootRect.left);
        const top = Math.max(rect.top, rootRect.top);
        const right = Math.min(rect.right, rootRect.right);
        const bottom = Math.min(rect.bottom, rootRect.bottom);
        if (right - left < 6 || bottom - top < 6) continue;
        const cs = getComputedStyle(node);
        if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity || '1') <= 0.02) continue;
        const isInteractive = interactiveTags.has(tag) || node.hasAttribute('role') || node.hasAttribute('tabindex');
        const hasDirectText = [...node.childNodes].some(c => c.nodeType === 3 && c.textContent.trim().length > 0);
        const isSemantic = semanticTags.has(tag) || Boolean(node.id) || node.hasAttribute('data-testid') || node.hasAttribute('data-status');
        const bg = compactColor(cs.backgroundColor);
        const hasFrame = Boolean(bg) || parseFloat(cs.borderTopWidth || '0') > 0;
        if (!isInteractive && !hasDirectText && !isSemantic && !hasFrame) continue;
        const r = [
          round4(clamp01((left - rootRect.left) / rootRect.width)),
          round4(clamp01((top - rootRect.top) / rootRect.height)),
          round4(clamp01((right - left) / rootRect.width)),
          round4(clamp01((bottom - top) / rootRect.height))
        ];
        if (r[2] < 0.004 || r[3] < 0.004) continue;
        const boxKey = r.map(v => Math.round(v * 200)).join(',');
        const priority = isInteractive ? 3 : hasDirectText ? 2 : isSemantic ? 1 : 0;
        if (seenBoxes.has(boxKey) && priority < 3) continue;
        seenBoxes.add(boxKey);
        const text = (node.getAttribute('aria-label') || node.getAttribute('alt') || node.getAttribute('placeholder') ||
          ('value' in node && tag === 'input' && node.type !== 'password' ? String(node.value || '') : '') ||
          node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
        const fontFamily = String(cs.fontFamily || '').split(',')[0].replace(/^["']|["']$/g, '').trim();
        const fontSize = cs.fontSize ? Math.round(parseFloat(cs.fontSize)) + 'px' : '';
        const styles = {};
        if (fontSize || fontFamily) styles.font = [fontSize, fontFamily].filter(Boolean).join(' ');
        const color = compactColor(cs.color);
        if (color) styles.color = color;
        if (bg) styles.bg = bg;
        if (cs.padding && cs.padding !== '0px') styles.padding = cs.padding;
        if (cs.borderRadius && cs.borderRadius !== '0px') styles.radius = cs.borderRadius;
        const role = implicitRole(node);
        const source = sourceHint(node);
        const entry = { r, tag, selector: buildSelector(node) };
        if (role) entry.role = role;
        if (text) entry.text = text;
        if (Object.keys(styles).length) entry.styles = styles;
        if (source) entry.source = source;
        candidates.push({ priority, area: r[2] * r[3], entry });
      }
      candidates.sort((a, b) => (b.priority - a.priority) || (a.area - b.area));
      return {
        captureBox: { width: Math.round(rootRect.width), height: Math.round(rootRect.height) },
        elements: candidates.slice(0, 120).map(item => item.entry)
      };
    }, rootSelector);
  } catch {
    return null;
  }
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
  const viewport = flowViewport(flow, projectTarget);
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'en-US' });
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
        const hitMap = await collectHitMap(page, flow.root);
        frame.image = await screenshot(root, {}, imageDir);
        frame.viewport = { width: viewport.width, height: viewport.height };
        try {
          const parsedUrl = new URL(page.url());
          frame.pageUrl = parsedUrl.pathname + parsedUrl.search + parsedUrl.hash;
        } catch {}
        if (hitMap) {
          frame.captureBox = hitMap.captureBox;
          frame.elements = hitMap.elements;
        }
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
          try {
            const hitMap = await collectHitMap(handles.page, flow.root);
            frame.image = await screenshot(handles.root, { timeout: 1500 }, imageDir);
            if (hitMap) {
              frame.captureBox = hitMap.captureBox;
              frame.elements = hitMap.elements;
            }
          } catch {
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
  return { fingerprint: hash(signature).slice(0, 12), files: [...flow.source], rules };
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
        ...(Array.isArray(flow.links) && flow.links.length ? { links: flow.links } : {}),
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
