import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { canonicalPageUrl } from '../public/flow-graph.js';
import { capture, launchBrowser } from './capture.mjs';
import { loadConfig } from './config.mjs';
import { parseViewport, slugify, validateRecordUrl } from './record.mjs';

const SKIP_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', '.svelte-kit', 'dist', 'build', 'coverage', '.flow-atlas'
]);

const SKIP_EXTENSIONS = /\.(?:png|jpe?g|gif|webp|svg|ico|pdf|zip|gz|tar|css|mjs?|cjs|json|xml|txt|woff2?|ttf|eot|mp4|webm|mp3|wav)$/i;

const humanize = id => {
  const words = String(id || 'Flow').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Flow';
};

const isValidLocalSource = value =>
  typeof value === 'string' && value.trim().length > 0 &&
  !/^[a-z][a-z\d+.-]*:|^\/|\\/i.test(value) &&
  !value.split(/[/?#]/).includes('..');

function validateIntOption(value, fallback, min, max, name) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw Error(`${name} must be an integer between ${min} and ${max}.`);
  }
  return num;
}

async function walkFiles(dir, rootDir, maxDepth = 8, depth = 0, out = []) {
  if (depth > maxDepth || !existsSync(dir)) return out;
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.')) continue;
      await walkFiles(join(dir, entry.name), rootDir, maxDepth, depth + 1, out);
    } else if (entry.isFile()) {
      const abs = join(dir, entry.name);
      const rel = relative(rootDir, abs).replace(/\\/g, '/');
      out.push(rel);
    }
  }
  return out;
}

function normalizeStaticSegments(segments) {
  const cleaned = [];
  for (const seg of segments) {
    if (!seg) continue;
    if (seg.includes('[') || seg.includes(']')) return null;
    if (seg.startsWith('(') && seg.endsWith(')')) continue;
    if (seg.startsWith('@')) return null;
    cleaned.push(seg);
  }
  return '/' + cleaned.join('/');
}

export async function scanStaticRoutes(rootDir) {
  const root = resolve(rootDir);
  if (!existsSync(root)) return [];
  const files = await walkFiles(root, root, 8);
  const routes = new Map();
  const addRoute = (rawPath, relFile) => {
    const canon = canonicalPageUrl(rawPath);
    if (!canon) return;
    if (!routes.has(canon)) routes.set(canon, { path: canon, source: [] });
    const entry = routes.get(canon);
    if (!entry.source.includes(relFile)) entry.source.push(relFile);
  };

  let matchedFramework = false;

  // 1. Next.js App Router: app/**/page.{js,jsx,ts,tsx} or src/app/**/page.{js,jsx,ts,tsx}
  for (const rel of files) {
    const appMatch = /^(?:src\/)?app\/(?:(.+)\/)?page\.(?:js|jsx|ts|tsx)$/i.exec(rel);
    if (!appMatch) continue;
    matchedFramework = true;
    const rawSegs = appMatch[1] ? appMatch[1].split('/') : [];
    const route = normalizeStaticSegments(rawSegs);
    if (route) addRoute(route, rel);
  }

  // 2. Pages Router / Astro: pages/**/*.{js,jsx,ts,tsx,astro} or src/pages/**
  if (!matchedFramework) {
    for (const rel of files) {
      const pageMatch = /^(?:src\/)?pages\/(.+)\.(?:js|jsx|ts|tsx|astro)$/i.exec(rel);
      if (!pageMatch) continue;
      matchedFramework = true;
      const inner = pageMatch[1];
      if (/^api\//i.test(inner)) continue;
      const segs = inner.split('/');
      const fileStem = segs[segs.length - 1];
      if (fileStem.startsWith('_') || ['404', '500'].includes(fileStem)) continue;
      if (segs.some(s => s.includes('[') || s.includes(']'))) continue;
      if (fileStem.toLowerCase() === 'index') segs.pop();
      addRoute('/' + segs.join('/'), rel);
    }
  }

  // 3. SvelteKit: src/routes/**/+page.svelte
  if (!matchedFramework) {
    for (const rel of files) {
      const skMatch = /^src\/routes\/(?:(.+)\/)?\+page\.svelte$/i.exec(rel);
      if (!skMatch) continue;
      matchedFramework = true;
      const rawSegs = skMatch[1] ? skMatch[1].split('/') : [];
      const route = normalizeStaticSegments(rawSegs);
      if (route) addRoute(route, rel);
    }
  }

  // 4. Static HTML fallback (depth <= 3)
  if (!matchedFramework) {
    for (const rel of files) {
      if (!/\.html?$/i.test(rel)) continue;
      const segs = rel.split('/');
      if (segs.length > 4) continue;
      const last = segs[segs.length - 1].toLowerCase();
      if (last === 'index.html' || last === 'index.htm') {
        segs.pop();
        addRoute('/' + segs.join('/'), rel);
      } else {
        addRoute('/' + rel, rel);
      }
    }
  }

  return [...routes.values()].sort((a, b) => {
    const depthA = a.path === '/' ? 0 : a.path.split('/').filter(Boolean).length;
    const depthB = b.path === '/' ? 0 : b.path.split('/').filter(Boolean).length;
    return depthA - depthB || a.path.localeCompare(b.path);
  });
}

function collectPageSnapshotInBrowser() {
  const destructiveRe = /\b(delete|remove|destroy|drop|purge|wipe|revoke|logout|log\s*out|sign\s*out|unsubscribe|deactivate|cancel\s+(?:account|plan|subscription)|reset\s+(?:all|data|database))\b/i;
  const compactText = el => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const isVisible = el => {
    if (!el || el.nodeType !== 1) return false;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < 4 || rect.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.02;
  };
  const escapeAttr = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const isUniqueCss = selector => {
    try { return document.querySelectorAll(selector).length === 1; } catch { return false; }
  };
  const buildSelector = el => {
    for (const attr of ['data-testid', 'data-test', 'data-cy']) {
      const value = el.getAttribute(attr);
      if (value && value.length <= 64) {
        const sel = `[${attr}="${escapeAttr(value)}"]`;
        if (isUniqueCss(sel)) return sel;
      }
    }
    if (el.id && el.id.length <= 64 && !/^\d/.test(el.id)) {
      const sel = '#' + CSS.escape(el.id);
      if (isUniqueCss(sel)) return sel;
    }
    const name = el.getAttribute('name');
    if (name && name.length <= 64) {
      const sel = `${el.localName}[name="${escapeAttr(name)}"]`;
      if (isUniqueCss(sel)) return sel;
    }
    const aria = el.getAttribute('aria-label');
    if (aria && aria.length <= 64) {
      const sel = `${el.localName}[aria-label="${escapeAttr(aria)}"]`;
      if (isUniqueCss(sel)) return sel;
    }
    if (el.localName === 'a' && el.hasAttribute('href')) {
      const href = el.getAttribute('href');
      if (href && !/^\s*javascript:/i.test(href) && href.length <= 120) {
        const sel = `a[href="${escapeAttr(href)}"]`;
        if (isUniqueCss(sel)) return sel;
      }
    }
    if (el.localName === 'button') {
      const text = compactText(el);
      if (text && text.length <= 40) {
        const lower = text.toLowerCase();
        const matches = [...document.querySelectorAll('button')].filter(b => compactText(b).toLowerCase() === lower);
        if (matches.length === 1 && matches[0] === el) {
          return `button:has-text("${escapeAttr(text)}")`;
        }
      }
    }
    const parts = [];
    for (let node = el; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const tag = node.localName;
      const siblings = node.parentElement ? [...node.parentElement.children].filter(child => child.localName === tag) : [node];
      parts.unshift(`${tag}:nth-of-type(${siblings.indexOf(node) + 1})`);
    }
    return parts.join(' > ') || el.localName;
  };

  const getSignature = () => {
    const headings = [...document.querySelectorAll('h1, h2')].filter(isVisible).map(compactText).filter(Boolean).slice(0, 6);
    const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].filter(isVisible).map(d => {
      const h = d.querySelector('h1, h2, h3, [role="heading"]');
      return compactText(h || d).slice(0, 80);
    }).filter(Boolean);
    const activeTabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].filter(isVisible).map(compactText).filter(Boolean);
    const statuses = [...document.querySelectorAll('output, [role="status"], [role="alert"], [data-status]')].filter(isVisible).map(compactText).filter(Boolean).slice(0, 6);
    const expanded = [...document.querySelectorAll('[aria-expanded="true"]')].filter(isVisible).map(el => (el.getAttribute('aria-label') || compactText(el)).slice(0, 48)).filter(Boolean);
    const key = JSON.stringify({ headings, dialogs, activeTabs, statuses, expanded });
    return { key, headings, dialogs, activeTabs, statuses, expanded };
  };

  const h1 = [...document.querySelectorAll('h1')].find(isVisible);
  const h1Text = compactText(h1);
  let docTitle = String(document.title || '').trim();
  if (docTitle.length > 28) docTitle = docTitle.split(/\s+[|·—–-]\s+/)[0].trim();
  const title = (h1Text && h1Text.length <= 64) ? h1Text : (docTitle || '');

  const navLinks = [];
  const seenHref = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    if (!isVisible(a)) continue;
    const rawHref = (a.getAttribute('href') || '').trim();
    if (!rawHref || rawHref.startsWith('#') || /^(?:mailto|tel|javascript|data|blob):/i.test(rawHref)) continue;
    let parsed;
    try { parsed = new URL(rawHref, location.href); } catch { continue; }
    if (parsed.origin !== location.origin) continue;
    const label = (a.getAttribute('aria-label') || compactText(a) || rawHref).slice(0, 60);
    if (destructiveRe.test(`${label} ${a.id || ''} ${a.getAttribute('data-testid') || ''}`)) continue;
    const isNav = Boolean(a.closest('header, nav, [role="navigation"], aside, footer'));
    const dedupeKey = `${parsed.pathname}${parsed.search}::${isNav ? 'nav' : 'body'}`;
    if (seenHref.has(dedupeKey)) continue;
    seenHref.add(dedupeKey);
    navLinks.push({
      href: parsed.pathname + parsed.search,
      selector: buildSelector(a),
      label,
      isNav
    });
  }

  const controls = [];
  const seenSel = new Set();
  const scopeRoot = document.querySelector('main') || document.body;
  if (scopeRoot) {
    const candidates = scopeRoot.querySelectorAll('[role="tab"]:not([aria-selected="true"]), summary, button:not([disabled]), [role="button"]');
    for (const el of candidates) {
      if (!isVisible(el)) continue;
      if (el.closest('header, nav, [role="navigation"], footer')) continue;
      if (el.getAttribute('aria-disabled') === 'true') continue;
      const label = (el.getAttribute('aria-label') || compactText(el) || el.getAttribute('title') || '').slice(0, 60);
      const inspectText = `${label} ${el.id || ''} ${el.getAttribute('name') || ''} ${el.getAttribute('data-testid') || ''}`;
      if (destructiveRe.test(inspectText)) continue;
      if (el.localName === 'button' && (el.getAttribute('type') || '').toLowerCase() === 'submit') {
        const form = el.closest('form');
        if (form) {
          const hasEmptyReq = [...form.querySelectorAll('[required]')].some(req => {
            if (req.type === 'checkbox' || req.type === 'radio') return !req.checked;
            return !String(req.value || '').trim();
          });
          if (hasEmptyReq) continue;
        }
      }
      const selector = buildSelector(el);
      if (!selector || seenSel.has(selector)) continue;
      seenSel.add(selector);
      controls.push({ selector, label: label || 'Action' });
    }
  }

  return { title, navLinks, controls, signature: getSignature() };
}

function readSignatureInBrowser() {
  const compactText = el => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const isVisible = el => {
    if (!el || el.nodeType !== 1) return false;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < 4 || rect.height < 4) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity || '1') > 0.02;
  };
  const headings = [...document.querySelectorAll('h1, h2')].filter(isVisible).map(compactText).filter(Boolean).slice(0, 6);
  const dialogs = [...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].filter(isVisible).map(d => {
    const h = d.querySelector('h1, h2, h3, [role="heading"]');
    return compactText(h || d).slice(0, 80);
  }).filter(Boolean);
  const activeTabs = [...document.querySelectorAll('[role="tab"][aria-selected="true"]')].filter(isVisible).map(compactText).filter(Boolean);
  const statuses = [...document.querySelectorAll('output, [role="status"], [role="alert"], [data-status]')].filter(isVisible).map(compactText).filter(Boolean).slice(0, 6);
  const expanded = [...document.querySelectorAll('[aria-expanded="true"]')].filter(isVisible).map(el => (el.getAttribute('aria-label') || compactText(el)).slice(0, 48)).filter(Boolean);
  const key = JSON.stringify({ headings, dialogs, activeTabs, statuses, expanded });
  return { key, headings, dialogs, activeTabs, statuses, expanded };
}

function deriveStateTitle(before, after, controlLabel) {
  const newDialog = after.dialogs.find(d => !before.dialogs.includes(d));
  if (newDialog) return newDialog.slice(0, 60);
  const newTab = after.activeTabs.find(t => !before.activeTabs.includes(t));
  if (newTab) return newTab.slice(0, 60);
  const newStatus = after.statuses.find(s => !before.statuses.includes(s));
  if (newStatus && newStatus.length <= 56) return newStatus;
  const newHeading = after.headings.find(h => !before.headings.includes(h));
  if (newHeading) return newHeading.slice(0, 60);
  const newExpanded = after.expanded.find(e => !before.expanded.includes(e));
  if (newExpanded) return newExpanded.slice(0, 60);
  return String(controlLabel || 'Updated view').slice(0, 60);
}

function fallbackTitleForPath(path) {
  if (!path || path === '/' || path === '/index.html') return 'Home';
  const seg = path.split('?')[0].split('/').filter(Boolean).pop() || 'Page';
  return humanize(seg.replace(/\.html?$/i, ''));
}

export async function exploreApp(options = {}) {
  const startUrl = validateRecordUrl(options.url);
  const maxPages = validateIntOption(options.maxPages, 16, 1, 100, 'maxPages');
  const maxDepth = validateIntOption(options.maxDepth, 3, 0, 8, 'maxDepth');
  const maxInteractionsPerPage = validateIntOption(options.maxInteractionsPerPage, 4, 0, 12, 'maxInteractionsPerPage');
  const timeout = validateIntOption(options.timeout, 6500, 500, 60000, 'timeout');
  const includeInteractions = options.includeInteractions !== false;
  const viewport = parseViewport(options.viewport, Boolean(options.mobile));
  const progress = typeof options.progress === 'function' ? options.progress : () => {};

  const startOrigin = startUrl.origin;
  const startPath = canonicalPageUrl(startUrl.pathname + startUrl.search) || '/';
  const queue = [];
  const queued = new Set();
  const visited = new Map();
  const edges = [];

  const enqueue = (rawPath, depth, discoveredFrom = null, viaLabel = '', isNav = false) => {
    const canon = canonicalPageUrl(rawPath);
    if (!canon || SKIP_EXTENSIONS.test(canon.split('?')[0])) return;
    if (visited.has(canon) || queued.has(canon)) return;
    queued.add(canon);
    queue.push({ path: canon, depth, discoveredFrom, viaLabel, isNav });
  };

  enqueue(startPath, 0, null, '', false);
  for (const seed of options.seedPaths || []) enqueue(seed, 0, null, '', false);

  const ownBrowser = !options.browser;
  const browser = options.browser || await launchBrowser({ headless: true });

  try {
    while (queue.length && visited.size < maxPages) {
      const item = queue.shift();
      if (visited.has(item.path)) continue;

      progress(`Exploring ${item.path} (${visited.size + 1}/${maxPages})`);
      const context = await browser.newContext({
        viewport,
        deviceScaleFactor: 1,
        reducedMotion: 'reduce',
        locale: 'en-US'
      });

      try {
        const page = await context.newPage();
        page.setDefaultTimeout(timeout);
        const targetHref = new URL(item.path, startOrigin + '/').href;
        const response = await page.goto(targetHref, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(12000, timeout * 2)
        });
        if (!response || !response.ok()) continue;
        const ctype = response.headers()['content-type'] || '';
        if (ctype && !/text\/html|application\/xhtml\+xml/i.test(ctype)) continue;
        await page.evaluate(() => document.fonts?.ready).catch(() => {});
        await delay(100);

        const landedUrl = new URL(page.url());
        if (landedUrl.origin !== startOrigin) continue;
        const finalPath = canonicalPageUrl(landedUrl.pathname + landedUrl.search) || '/';
        if (visited.has(finalPath)) {
          if (item.discoveredFrom && item.discoveredFrom !== finalPath) {
            edges.push({
              from: item.discoveredFrom,
              to: finalPath,
              selector: '',
              label: item.viaLabel,
              isNav: item.isNav,
              kind: 'redirect'
            });
          }
          continue;
        }

        const snap = await page.evaluate(collectPageSnapshotInBrowser);
        const pageTitle = snap.title || fallbackTitleForPath(finalPath);
        const pageNode = {
          path: finalPath,
          title: pageTitle,
          depth: item.depth,
          discoveredFrom: item.discoveredFrom,
          states: []
        };
        visited.set(finalPath, pageNode);

        // Prioritize body links ahead of nav chrome links when queueing
        const bodyLinks = [];
        const navLinks = [];
        for (const link of snap.navLinks) {
          const toPath = canonicalPageUrl(link.href);
          if (!toPath || SKIP_EXTENSIONS.test(toPath.split('?')[0])) continue;
          edges.push({
            from: finalPath,
            to: toPath,
            selector: link.selector,
            label: link.label,
            isNav: link.isNav,
            kind: 'link'
          });
          if (item.depth < maxDepth) {
            if (link.isNav) navLinks.push({ toPath, label: link.label, isNav: true });
            else bodyLinks.push({ toPath, label: link.label, isNav: false });
          }
        }
        for (const l of [...bodyLinks, ...navLinks]) {
          enqueue(l.toPath, item.depth + 1, finalPath, l.label, l.isNav);
        }

        if (includeInteractions && maxInteractionsPerPage > 0 && snap.controls.length) {
          const seenStates = new Set([snap.signature.key]);
          const limit = Math.min(maxInteractionsPerPage, snap.controls.length);
          for (let i = 0; i < limit; i++) {
            const control = snap.controls[i];
            try {
              if (i > 0) {
                await page.goto(new URL(finalPath, startOrigin + '/').href, {
                  waitUntil: 'domcontentloaded',
                  timeout: Math.max(10000, timeout * 2)
                });
                await page.evaluate(() => document.fonts?.ready).catch(() => {});
                await delay(60);
              }
              await page.locator(control.selector).first().click({ timeout: Math.min(timeout, 2000) });
              await delay(120);
              const afterUrl = new URL(page.url());
              if (afterUrl.origin !== startOrigin) continue;
              const afterPath = canonicalPageUrl(afterUrl.pathname + afterUrl.search) || '/';
              if (afterPath !== finalPath) {
                edges.push({
                  from: finalPath,
                  to: afterPath,
                  selector: control.selector,
                  label: control.label,
                  isNav: false,
                  kind: 'click-nav'
                });
                if (item.depth < maxDepth) enqueue(afterPath, item.depth + 1, finalPath, control.label, false);
              } else {
                const afterSig = await page.evaluate(readSignatureInBrowser);
                if (afterSig.key && !seenStates.has(afterSig.key)) {
                  seenStates.add(afterSig.key);
                  const stateTitle = deriveStateTitle(snap.signature, afterSig, control.label);
                  pageNode.states.push({
                    title: stateTitle,
                    trigger: control.label,
                    actions: [{ click: control.selector }]
                  });
                }
              }
            } catch {
              // Individual probe failures should not stop discovery of remaining controls or pages
            }
          }
        }
      } catch {
        // Ignore single-page load errors so discovery continues across remaining routes
      } finally {
        await context.close();
      }
    }
  } finally {
    if (ownBrowser) await browser.close();
  }

  return {
    baseURL: startOrigin + '/',
    startPath,
    viewport,
    pages: [...visited.values()],
    edges
  };
}

function groupKeyForPath(path) {
  if (!path || path === '/' || path === '/index.html' || path === '/index.htm') return 'home';
  const seg = path.split('?')[0].split('/').filter(Boolean)[0] || 'home';
  return slugify(seg.replace(/\.html?$/i, ''), 'page');
}

function uniqueId(preferred, used, fallback = 'item') {
  const base = slugify(preferred, fallback);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  const id = `${base}-${n}`;
  used.add(id);
  return id;
}

function pathSegmentDepth(path) {
  return path === '/' ? 0 : path.split('?')[0].split('/').filter(Boolean).length;
}

export function synthesizeAtlasConfig(exploration, options = {}) {
  const maxFlows = validateIntOption(options.maxFlows, 16, 1, 64, 'maxFlows');
  const sourceMap = options.sourceMap instanceof Map ? options.sourceMap : new Map(Object.entries(options.sourceMap || {}));
  const pages = Array.isArray(exploration?.pages) ? exploration.pages : [];
  if (!pages.length) {
    throw Error('No reachable HTML pages were discovered at ' + (exploration?.baseURL || 'the target URL') + '.');
  }

  const groups = new Map();
  for (const page of pages) {
    const key = groupKeyForPath(page.path);
    if (!groups.has(key)) {
      if (groups.size >= maxFlows) continue;
      groups.set(key, []);
    }
    groups.get(key).push(page);
  }

  const usedFlowIds = new Set();
  const groupInfos = [];
  const stepByPagePath = new Map();

  for (const [key, groupPages] of groups) {
    const flowId = uniqueId(key, usedFlowIds, 'flow');
    const sorted = [...groupPages].sort((a, b) => {
      if (key === 'home') {
        if (a.path === exploration.startPath) return -1;
        if (b.path === exploration.startPath) return 1;
      }
      return pathSegmentDepth(a.path) - pathSegmentDepth(b.path) || a.path.length - b.path.length;
    });
    const entryPage = sorted[0];
    const groupPathSet = new Set(groupPages.map(p => p.path));

    const usedStepIds = new Set();
    const steps = {};
    const stepIdByPath = new Map();

    const entryStepId = uniqueId(entryPage.title || flowId, usedStepIds, 'start');
    steps[entryStepId] = { title: entryPage.title || humanize(flowId) };
    stepIdByPath.set(entryPage.path, entryStepId);
    stepByPagePath.set(entryPage.path, { flowId, stepId: entryStepId });

    // Edge lookup between pages within this group (exclude global navbar chrome to avoid sibling loops)
    const intraEdges = new Map();
    for (const edge of exploration.edges || []) {
      if (edge.isNav) continue;
      if (!groupPathSet.has(edge.from) || !groupPathSet.has(edge.to) || edge.from === edge.to) continue;
      const edgeKey = `${edge.from}::${edge.to}`;
      const existing = intraEdges.get(edgeKey);
      if (!existing || edge.kind === 'click-nav') intraEdges.set(edgeKey, edge);
    }

    const ensureChildStep = (childPage, fromPath) => {
      const transitionKey = `${fromPath}::${childPage.path}`;
      if (stepIdByPath.has(transitionKey)) return stepIdByPath.get(transitionKey);
      const stepId = uniqueId(childPage.title || childPage.path, usedStepIds, 'step');
      const edge = intraEdges.get(transitionKey);
      const action = edge?.selector ? { click: edge.selector } : { goto: childPage.path };
      steps[stepId] = {
        title: childPage.title || fallbackTitleForPath(childPage.path),
        ...(edge?.label && edge.label !== childPage.title ? { trigger: edge.label } : {}),
        actions: [action]
      };
      stepIdByPath.set(transitionKey, stepId);
      if (!stepByPagePath.has(childPage.path)) stepByPagePath.set(childPage.path, { flowId, stepId });
      return stepId;
    };

    // Trace simple paths from entryPage across intra-group edges
    const childPages = sorted.slice(1);
    const outAdj = new Map();
    for (const edge of intraEdges.values()) {
      if (!outAdj.has(edge.from)) outAdj.set(edge.from, []);
      outAdj.get(edge.from).push(edge.to);
    }

    const pageChains = [];
    const dfs = (curPath, chain) => {
      const nexts = (outAdj.get(curPath) || []).filter(p => !chain.includes(p));
      if (!nexts.length) {
        if (chain.length > 1) pageChains.push(chain);
        return;
      }
      for (const nxt of nexts.slice(0, 4)) dfs(nxt, [...chain, nxt]);
    };
    dfs(entryPage.path, [entryPage.path]);

    const rawPaths = [];
    const seenPathStrings = new Set();
    const usedPathIds = new Set(['main']);
    const coveredChildPaths = new Set();

    for (const chain of pageChains) {
      const stepChain = [entryStepId];
      for (let i = 1; i < chain.length; i++) {
        const targetPage = groupPages.find(p => p.path === chain[i]);
        if (!targetPage) continue;
        stepChain.push(ensureChildStep(targetPage, chain[i - 1]));
        coveredChildPaths.add(chain[i]);
      }
      const sig = stepChain.join('>');
      if (!seenPathStrings.has(sig)) {
        seenPathStrings.add(sig);
        const lastPage = groupPages.find(p => p.path === chain[chain.length - 1]);
        rawPaths.push({ title: lastPage?.title || entryPage.title, steps: stepChain });
      }
    }

    for (const child of childPages) {
      if (coveredChildPaths.has(child.path)) continue;
      const stepId = ensureChildStep(child, entryPage.path);
      const stepChain = [entryStepId, stepId];
      const sig = stepChain.join('>');
      if (!seenPathStrings.has(sig)) {
        seenPathStrings.add(sig);
        rawPaths.push({ title: child.title || entryPage.title, steps: stepChain });
      }
    }

    for (const state of entryPage.states || []) {
      const stepId = uniqueId(state.title || state.trigger, usedStepIds, 'state');
      steps[stepId] = {
        title: state.title,
        ...(state.trigger && state.trigger !== state.title ? { trigger: state.trigger } : {}),
        actions: state.actions
      };
      const stepChain = [entryStepId, stepId];
      const sig = stepChain.join('>');
      if (!seenPathStrings.has(sig)) {
        seenPathStrings.add(sig);
        rawPaths.push({ title: state.title, steps: stepChain, isStateBranch: true });
      }
    }

    let paths;
    const hasPageChain = rawPaths.some(p => !p.isStateBranch);
    if (!rawPaths.length) {
      paths = [{ id: 'main', title: entryPage.title, steps: [entryStepId] }];
    } else if (!hasPageChain) {
      paths = [
        { id: 'main', title: entryPage.title, steps: [entryStepId] },
        ...rawPaths.map((p, idx) => ({
          id: uniqueId(p.title, usedPathIds, `branch-${idx + 1}`),
          title: p.title,
          steps: p.steps
        }))
      ];
    } else {
      rawPaths.sort((a, b) => Number(Boolean(a.isStateBranch)) - Number(Boolean(b.isStateBranch)) || b.steps.length - a.steps.length);
      paths = rawPaths.map((p, idx) => ({
        id: idx === 0 ? 'main' : uniqueId(p.title, usedPathIds, `branch-${idx}`),
        title: idx === 0 ? (entryPage.title || p.title) : p.title,
        steps: p.steps
      }));
    }

    const sources = [];
    for (const p of groupPages) {
      for (const file of sourceMap.get(p.path) || []) {
        if (isValidLocalSource(file) && !sources.includes(file)) sources.push(file);
      }
    }

    groupInfos.push({
      flowId,
      entryPage,
      flow: {
        id: flowId,
        title: entryPage.title || humanize(flowId),
        path: entryPage.path,
        ...(sources.length ? { source: sources } : {}),
        steps,
        paths,
        links: []
      }
    });
  }

  // Synthesize cross-flow links (filtering global navbar chrome unless it is the BFS discovery edge)
  const flowById = new Map(groupInfos.map(g => [g.flowId, g]));
  const bestLinkByPair = new Map();

  for (const edge of exploration.edges || []) {
    const fromInfo = stepByPagePath.get(edge.from);
    const toInfo = stepByPagePath.get(edge.to);
    if (!fromInfo || !toInfo || fromInfo.flowId === toInfo.flowId) continue;
    const targetGroup = flowById.get(toInfo.flowId);
    const isBfsParent = targetGroup?.entryPage?.discoveredFrom === edge.from;
    if (edge.isNav && !isBfsParent) continue;

    const pairKey = `${fromInfo.flowId}::${toInfo.flowId}`;
    const existing = bestLinkByPair.get(pairKey);
    const score = edge.kind === 'click-nav' ? 3 : !edge.isNav ? 2 : 1;
    if (!existing || score > existing.score) {
      bestLinkByPair.set(pairKey, {
        score,
        fromFlow: fromInfo.flowId,
        link: {
          to: toInfo.flowId,
          fromStep: fromInfo.stepId,
          toStep: toInfo.stepId,
          ...(edge.label ? { label: edge.label } : {})
        }
      });
    }
  }

  for (const item of bestLinkByPair.values()) {
    flowById.get(item.fromFlow)?.flow.links.push(item.link);
  }

  let flows = groupInfos.map(g => {
    const f = { ...g.flow };
    if (!f.links.length) delete f.links;
    return f;
  });

  const existing = options.existingConfig;
  if (existing && !options.force) {
    const existingFlows = Array.isArray(existing.flows) ? existing.flows.map(f => ({ ...f })) : [];
    const existingIds = new Set(existingFlows.map(f => f.id));
    const added = flows.filter(f => !existingIds.has(f.id));
    const finalIds = new Set([...existingIds, ...added.map(f => f.id)]);
    flows = [...existingFlows, ...added].map(f => {
      if (!Array.isArray(f.links)) return f;
      const kept = f.links.filter(l => finalIds.has(l.to));
      if (!kept.length) {
        const { links: _drop, ...rest } = f;
        return rest;
      }
      return { ...f, links: kept };
    });
  }

  const hostLabel = (() => {
    try { return humanize(new URL(exploration.baseURL).hostname) + ' flows'; } catch { return 'App flows'; }
  })();
  const projectName = options.name || (!options.force && existing?.name) || hostLabel;
  const vp = options.viewport || exploration.viewport || { width: 1280, height: 900 };
  const nonDefaultViewport = vp.width !== 1280 || vp.height !== 900;

  const config = {
    name: projectName,
    ...(existing && !options.force && existing.publicDir ? { publicDir: existing.publicDir } : { baseURL: exploration.baseURL }),
    ...(nonDefaultViewport ? { viewport: { width: vp.width, height: vp.height } } : {}),
    flows
  };

  const interactionsFound = pages.reduce((sum, p) => sum + (p.states?.length || 0), 0);
  const totalPaths = flows.reduce((sum, f) => sum + (f.paths?.length || 1), 0);
  const linksCount = flows.reduce((sum, f) => sum + (f.links?.length || 0), 0);

  return {
    config,
    summary: {
      pagesVisited: pages.length,
      flowsGenerated: flows.length,
      totalPaths,
      linksCount,
      interactionsFound
    }
  };
}

async function atomicWriteJson(file, data) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const temp = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

export async function discoverApp(options = {}) {
  const startUrl = validateRecordUrl(options.url);
  const configPath = resolve(options.configPath || 'flow-atlas.config.json');
  const configDir = dirname(configPath);
  const routesDir = options.routesDir ? resolve(options.routesDir) : null;
  const viewport = parseViewport(options.viewport, Boolean(options.mobile));
  const progress = typeof options.progress === 'function' ? options.progress : () => {};

  const sourceMap = new Map();
  const seedPaths = [];
  if (routesDir) {
    progress('Scanning static routes in ' + routesDir);
    const discoveredRoutes = await scanStaticRoutes(routesDir);
    for (const item of discoveredRoutes) {
      seedPaths.push(item.path);
      const localFiles = item.source
        .map(file => relative(configDir, join(routesDir, file)).replace(/\\/g, '/'))
        .filter(isValidLocalSource);
      if (localFiles.length) sourceMap.set(item.path, localFiles);
    }
  }

  let existingConfig = null;
  if (!options.force && existsSync(configPath)) {
    try {
      existingConfig = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
    } catch {}
  }

  const ownBrowser = !options.browser;
  const browser = options.browser || await launchBrowser({ headless: true });
  let exploration;
  let synthesized;
  let report = null;

  try {
    exploration = await exploreApp({
      url: startUrl.href,
      seedPaths,
      maxPages: options.maxPages,
      maxDepth: options.maxDepth,
      maxInteractionsPerPage: options.maxInteractionsPerPage,
      includeInteractions: options.includeInteractions,
      viewport,
      timeout: options.timeout,
      progress,
      browser
    });

    synthesized = synthesizeAtlasConfig(exploration, {
      name: options.name,
      viewport,
      sourceMap,
      maxFlows: options.maxFlows,
      existingConfig,
      force: Boolean(options.force)
    });

    await atomicWriteJson(configPath, synthesized.config);
    const loaded = loadConfig(configPath);

    if (options.capture) {
      report = await capture({
        url: loaded.baseURL || (startUrl.origin + '/'),
        projectTarget: loaded,
        evidenceDir: join(loaded.dataDir, 'evidence'),
        progress,
        browser
      });
    }
  } finally {
    if (ownBrowser) await browser.close();
  }

  return {
    configPath,
    config: synthesized.config,
    summary: synthesized.summary,
    exploration,
    report
  };
}
