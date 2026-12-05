import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { capture, launchBrowser } from './capture.mjs';
import { loadConfig } from './config.mjs';

export function validateRecordUrl(rawUrl) {
  let url;
  try { url = new URL(rawUrl); } catch {
    throw Error('Provide an HTTP(S) URL, e.g. flow-atlas record http://localhost:3000/checkout');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw Error('Use an HTTP(S) URL without embedded credentials.');
  }
  return url;
}

export function parseViewport(spec, mobile = false) {
  if (spec === undefined || spec === null || spec === '') {
    return mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 };
  }
  let width, height;
  if (typeof spec === 'object') {
    ({ width, height } = spec);
  } else {
    const match = /^\s*(\d+)\s*[x×]\s*(\d+)\s*$/i.exec(String(spec));
    if (!match) throw Error('Viewport must use WxH format (for example 1440x900).');
    width = Number(match[1]);
    height = Number(match[2]);
  }
  if (!Number.isInteger(width) || width < 240 || width > 4096 || !Number.isInteger(height) || height < 240 || height > 4096) {
    throw Error('Viewport width and height must be integers between 240 and 4096.');
  }
  return { width, height };
}

export function slugify(text, fallback = 'step') {
  const clean = String(text ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48)
    .replace(/[-_]+$/g, '');
  if (clean && /^[a-z0-9]/.test(clean)) return clean;
  const fb = String(fallback ?? 'step').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '');
  return fb && /^[a-z0-9]/.test(fb) ? fb : 'step';
}

const humanize = id => {
  const words = String(id || 'Journey').replace(/[-_]+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Journey';
};

const normalizePath = value => String(value || '/').replace(/^\/+/, '');

function cleanStep(step) {
  const title = String(step.title || 'Step').trim() || 'Step';
  const out = { title };
  if (step.trigger && String(step.trigger).trim() && String(step.trigger).trim() !== title) {
    out.trigger = String(step.trigger).trim();
  }
  if (Array.isArray(step.actions) && step.actions.length) {
    out.actions = step.actions.map(action => ({ ...action }));
  }
  if (step.expect && Object.keys(step.expect).length) {
    out.expect = { ...step.expect };
  }
  return out;
}

function uniqueStepId(preferred, used) {
  const base = slugify(preferred, 'step');
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let index = 2;
  while (used.has(`${base}-${index}`)) index++;
  const candidate = `${base}-${index}`;
  used.add(candidate);
  return candidate;
}

export function mergeRecordedFlow(existingConfig, recording) {
  if (!recording || !Array.isArray(recording.steps) || !recording.steps.length) {
    throw Error('A recording needs at least one step.');
  }
  const parsedUrl = recording.url ? validateRecordUrl(recording.url) : null;
  const flowPath = parsedUrl ? (parsedUrl.pathname + parsedUrl.search + parsedUrl.hash) || '/' : (recording.path || '/');
  const viewport = recording.viewport ? parseViewport(recording.viewport) : null;
  const nonDefaultViewport = viewport && (viewport.width !== 1280 || viewport.height !== 900);

  const nextConfig = existingConfig && typeof existingConfig === 'object'
    ? {
        ...existingConfig,
        flows: (existingConfig.flows || []).map(flow => ({
          ...flow,
          steps: { ...(flow.steps || {}) },
          ...(flow.paths ? { paths: flow.paths.map(p => ({ ...p, steps: [...p.steps] })) } : {})
        }))
      }
    : { baseURL: parsedUrl ? parsedUrl.origin + '/' : undefined, flows: [] };

  if (!nextConfig.publicDir && !nextConfig.baseURL) {
    if (!parsedUrl) throw Error('A recording URL is required when creating a new configuration.');
    nextConfig.baseURL = parsedUrl.origin + '/';
  }
  if (!existingConfig && nonDefaultViewport) {
    nextConfig.viewport = { width: viewport.width, height: viewport.height };
  }

  const targetPathId = recording.pathId ? slugify(recording.pathId, 'branch') : 'main';
  const explicitFlowId = recording.flowId ? slugify(recording.flowId, 'journey') : null;
  const derivedFlowId = slugify(
    parsedUrl && parsedUrl.pathname !== '/' ? parsedUrl.pathname : (recording.flowTitle || (targetPathId === 'main' ? recording.title : '') || 'journey'),
    'journey'
  );

  let targetIndex = -1;
  if (explicitFlowId) {
    targetIndex = nextConfig.flows.findIndex(f => f.id === explicitFlowId);
  } else {
    targetIndex = nextConfig.flows.findIndex(f => f.id === derivedFlowId);
    if (targetIndex < 0) {
      const pathMatches = nextConfig.flows.reduce((acc, f, idx) => {
        const samePath = normalizePath(f.path) === normalizePath(flowPath);
        let sameHref = false;
        try { sameHref = Boolean(nextConfig.baseURL && parsedUrl && new URL(f.path || '/', nextConfig.baseURL).href === parsedUrl.href); } catch {}
        return (samePath || sameHref) ? [...acc, idx] : acc;
      }, []);
      if (pathMatches.length === 1) targetIndex = pathMatches[0];
    }
    if (targetIndex < 0 && targetPathId !== 'main' && nextConfig.flows.length === 1) {
      targetIndex = 0;
    }
  }

  if (targetIndex < 0) {
    if (targetPathId !== 'main') {
      throw Error(`Record a main path for "${explicitFlowId || derivedFlowId}" before adding branch "${targetPathId}".`);
    }
    const flowId = explicitFlowId || derivedFlowId;
    const flowTitle = String(recording.flowTitle || recording.title || humanize(flowId)).trim() || humanize(flowId);
    const pathTitle = String(recording.pathTitle || recording.title || flowTitle).trim() || flowTitle;
    const used = new Set();
    const steps = {};
    const stepIds = recording.steps.map((step, index) => {
      const id = uniqueStepId(step.id || step.title || (index === 0 ? 'start' : `step-${index + 1}`), used);
      steps[id] = cleanStep(step);
      return id;
    });
    const baseViewport = nextConfig.viewport || { width: 1280, height: 900 };
    const flowViewport = existingConfig && viewport &&
      (viewport.width !== baseViewport.width || viewport.height !== baseViewport.height)
      ? { width: viewport.width, height: viewport.height }
      : undefined;
    nextConfig.flows.push({
      id: flowId,
      title: flowTitle,
      path: flowPath,
      ...(flowViewport ? { viewport: flowViewport } : {}),
      steps,
      paths: [{ id: 'main', title: pathTitle, steps: stepIds }]
    });
    return nextConfig;
  }

  const flow = nextConfig.flows[targetIndex];
  const existingPaths = flow.paths
    ? flow.paths.map(p => ({ ...p, steps: [...p.steps] }))
    : [{ id: 'main', title: flow.title, steps: Object.keys(flow.steps || {}) }];

  const otherUsed = new Set(existingPaths.filter(p => p.id !== targetPathId).flatMap(p => p.steps));
  const nextSteps = {};
  for (const [id, def] of Object.entries(flow.steps || {})) {
    if (otherUsed.has(id)) nextSteps[id] = def;
  }
  const used = new Set(Object.keys(nextSteps));

  if (targetPathId === 'main') {
    const previousStart = existingPaths[0]?.steps?.[0];
    const stepIds = recording.steps.map((step, index) => {
      if (index === 0 && previousStart && otherUsed.has(previousStart) && !step.actions?.length) {
        return previousStart;
      }
      const id = uniqueStepId(step.id || step.title || (index === 0 ? 'start' : `step-${index + 1}`), used);
      nextSteps[id] = cleanStep(step);
      return id;
    });
    const nextFlowTitle = String(recording.flowTitle || recording.title || flow.title).trim() || flow.title;
    const nextMainTitle = String(recording.pathTitle || recording.title || existingPaths[0]?.title || nextFlowTitle).trim();
    existingPaths[0] = { id: 'main', title: nextMainTitle, steps: stepIds };
    const baseViewport = nextConfig.viewport || { width: 1280, height: 900 };
    const { viewport: _prevViewport, ...flowWithoutViewport } = flow;
    const flowViewport = viewport
      ? (viewport.width !== baseViewport.width || viewport.height !== baseViewport.height
          ? { width: viewport.width, height: viewport.height }
          : undefined)
      : flow.viewport;
    nextConfig.flows[targetIndex] = {
      ...flowWithoutViewport,
      title: nextFlowTitle,
      ...(flowViewport ? { viewport: flowViewport } : {}),
      steps: nextSteps,
      paths: existingPaths
    };
    return nextConfig;
  }

  const mainPath = existingPaths.find(p => p.id === 'main') || existingPaths[0];
  const sharedStartId = mainPath?.steps?.[0];
  if (!sharedStartId) throw Error(`Flow "${flow.id}" has no starting step to branch from.`);

  const branchStepIds = [sharedStartId];
  const startHasActions = Boolean(recording.steps[0]?.actions?.length);
  const branchTail = startHasActions ? recording.steps : recording.steps.slice(1);
  for (let i = 0; i < branchTail.length; i++) {
    const step = branchTail[i];
    const id = uniqueStepId(step.id || step.title || `step-${i + 2}`, used);
    nextSteps[id] = cleanStep(step);
    branchStepIds.push(id);
  }
  const branchTitle = String(recording.pathTitle || recording.title || humanize(targetPathId)).trim() || humanize(targetPathId);
  const branchEntry = { id: targetPathId, title: branchTitle, steps: branchStepIds };
  const existingBranchIdx = existingPaths.findIndex(p => p.id === targetPathId);
  if (existingBranchIdx >= 0) existingPaths[existingBranchIdx] = branchEntry;
  else existingPaths.push(branchEntry);

  nextConfig.flows[targetIndex] = { ...flow, steps: nextSteps, paths: existingPaths };
  return nextConfig;
}

function browserInitScript() {
  if (window !== window.top || !/^https?:$/i.test(location.protocol) || window.__flowAtlasInstalled) return;
  window.__flowAtlasInstalled = true;

  let inflight = null;
  let hudHost = null;
  let shadow = null;
  let statusEl, titleInput, captureBtn, saveBtn, cancelBtn;
  let lastEnterInputAt = 0;

  function send(payload) {
    const run = () => Promise.resolve(window.__flowAtlasEvent?.(payload)).catch(() => null);
    const promise = inflight ? inflight.then(run, run) : run();
    inflight = promise.finally(() => { if (inflight === promise) inflight = null; });
    return promise;
  }

  function applyState(state) {
    if (!state || !statusEl) return;
    const stepsWord = state.stepsCount === 1 ? 'step' : 'steps';
    const pendingWord = state.pendingCount === 1 ? 'pending action' : 'pending actions';
    statusEl.textContent = `● Recording · ${state.stepsCount} ${stepsWord} · ${state.pendingCount} ${pendingWord}`;
    if (titleInput) {
      titleInput.placeholder = state.suggestedTitle || 'Optional step title';
      if (typeof state.draftTitle === 'string' && document.activeElement !== titleInput && shadow?.activeElement !== titleInput) {
        titleInput.value = state.draftTitle;
      }
    }
  }

  const escapeAttr = value => String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const isUniqueCss = selector => {
    try { return document.querySelectorAll(selector).length === 1; } catch { return false; }
  };
  const compactText = el => (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();

  function pickSelector(el) {
    for (const attr of ['data-testid', 'data-test', 'data-cy']) {
      const value = el.getAttribute(attr);
      if (value) {
        const sel = `[${attr}="${escapeAttr(value)}"]`;
        if (isUniqueCss(sel)) return sel;
      }
    }
    if (el.id) {
      const sel = '#' + CSS.escape(el.id);
      if (isUniqueCss(sel)) return sel;
    }
    const name = el.getAttribute('name');
    if (name) {
      const sel = `${el.localName}[name="${escapeAttr(name)}"]`;
      if (isUniqueCss(sel)) return sel;
      if ((el.type === 'radio' || el.type === 'checkbox') && el.hasAttribute('value')) {
        const valueSel = `${el.localName}[name="${escapeAttr(name)}"][value="${escapeAttr(el.getAttribute('value'))}"]`;
        if (isUniqueCss(valueSel)) return valueSel;
      }
    }
    const aria = el.getAttribute('aria-label');
    if (aria) {
      const sel = `[aria-label="${escapeAttr(aria)}"]`;
      if (isUniqueCss(sel)) return sel;
    }
    if (el.localName === 'a' && el.hasAttribute('href')) {
      const href = el.getAttribute('href');
      if (href && !/^\s*javascript:/i.test(href)) {
        let sameOrigin = false;
        try { sameOrigin = new URL(href, location.href).origin === location.origin; } catch {}
        if (sameOrigin) {
          const sel = `a[href="${escapeAttr(href)}"]`;
          if (isUniqueCss(sel)) return sel;
        }
      }
    }
    if (el.localName === 'button') {
      const text = compactText(el);
      if (text && text.length <= 40) {
        const lower = text.toLowerCase();
        const matches = [...document.querySelectorAll('button')].filter(btn => compactText(btn).toLowerCase().includes(lower));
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
    const path = parts.join(' > ');
    if (!path) return 'body';
    return isUniqueCss(path) ? path : ':scope > ' + path;
  }

  function controlLabel(el) {
    return (el.getAttribute('aria-label') || compactText(el) || el.getAttribute('placeholder') || el.getAttribute('name') || el.id || el.localName).slice(0, 60);
  }

  function isHudEvent(event) {
    return Boolean(hudHost && (event.target === hudHost || event.composedPath?.().includes(hudHost) || hudHost.contains(event.target)));
  }

  function mountHud() {
    if (document.querySelector('[data-flow-atlas-hud]')) return;
    hudHost = document.createElement('div');
    hudHost.setAttribute('data-flow-atlas-hud', '');
    shadow = hudHost.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<style>
      :host { all: initial; position: fixed; right: 14px; bottom: 14px; z-index: 2147483647; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color-scheme: dark; }
      .pill { width: min(352px, calc(100vw - 24px)); background: rgba(16, 16, 16, 0.96); color: #f1f1f1; border: 1px solid #484848; border-radius: 10px; padding: 10px 12px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45); display: flex; flex-direction: column; gap: 8px; box-sizing: border-box; }
      .status { font-size: 12px; line-height: 1.35; color: #edce89; letter-spacing: 0.01em; }
      input { width: 100%; box-sizing: border-box; background: #1d1e1e; color: #f1f1f1; border: 1px solid #525252; border-radius: 6px; padding: 6px 8px; font: 12px/1.4 inherit; outline: none; }
      input:focus { border-color: #edce89; }
      input::placeholder { color: #9c9c96; }
      .actions { display: flex; gap: 6px; flex-wrap: wrap; }
      button { font: 12px/1.2 inherit; padding: 6px 9px; border-radius: 6px; border: 1px solid #555; background: #262626; color: #f1f1f1; cursor: pointer; }
      button:hover { background: #323232; }
      button:focus-visible { outline: 2px solid #edce89; outline-offset: 2px; }
      button[data-save] { background: #ededeb; color: #141414; border-color: #ededeb; font-weight: 600; }
      button[data-save]:hover { background: #ffffff; }
      button[data-cancel] { margin-left: auto; color: #c8c8c2; }
    </style>
    <div class="pill" role="region" aria-label="Flow Atlas recorder">
      <div class="status" data-status aria-live="polite">● Recording · 1 step · 0 pending actions</div>
      <input type="text" data-title aria-label="Optional step title" placeholder="Step title">
      <div class="actions">
        <button type="button" data-capture title="Shortcut: Alt+Shift+S">+ Capture step</button>
        <button type="button" data-save>Save &amp; finish</button>
        <button type="button" data-cancel>Cancel</button>
      </div>
    </div>`;
    statusEl = shadow.querySelector('[data-status]');
    titleInput = shadow.querySelector('[data-title]');
    captureBtn = shadow.querySelector('[data-capture]');
    saveBtn = shadow.querySelector('[data-save]');
    cancelBtn = shadow.querySelector('[data-cancel]');

    titleInput.addEventListener('input', () => {
      send({ type: 'draftTitle', title: titleInput.value });
    });
    const captureNow = async () => {
      const state = await send({ type: 'capture', title: titleInput.value });
      if (state) {
        titleInput.value = '';
        applyState(state);
      }
    };
    captureBtn.addEventListener('click', captureNow);
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      captureBtn.disabled = true;
      await send({ type: 'save', title: titleInput.value });
    });
    cancelBtn.addEventListener('click', async () => {
      cancelBtn.disabled = true;
      await send({ type: 'cancel' });
    });

    (document.documentElement || document.body).appendChild(hudHost);
  }

  const isTextInput = el => el.matches('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="image"]):not([type="file"]):not([type="hidden"])');

  document.addEventListener('click', event => {
    if (!event.isTrusted || isHudEvent(event)) return;
    const raw = event.target instanceof Element ? event.target : event.target?.parentElement;
    const clickable = raw?.closest('a, button, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], input[type="submit"], input[type="button"], input[type="reset"]');
    if (!clickable) return;
    if (clickable.matches('button[type="submit"], input[type="submit"]') && event.detail === 0 && Date.now() - lastEnterInputAt < 80) return;
    const selector = pickSelector(clickable);
    const label = controlLabel(clickable);
    send({ type: 'action', action: { click: selector }, label: 'Click ' + label, suggestion: label }).then(applyState);
  }, true);

  document.addEventListener('input', event => {
    if (!event.isTrusted || isHudEvent(event)) return;
    const el = event.target instanceof Element ? event.target : null;
    if (!el || !isTextInput(el)) return;
    const selector = pickSelector(el);
    const label = controlLabel(el);
    send({ type: 'action', action: { fill: selector, value: el.value }, label: 'Fill ' + label, suggestion: label }).then(applyState);
  }, true);

  document.addEventListener('change', event => {
    if (!event.isTrusted || isHudEvent(event)) return;
    const el = event.target instanceof Element ? event.target : null;
    if (!el) return;
    if (el.matches('select')) {
      const selector = pickSelector(el);
      const selected = el.selectedOptions?.[0]?.textContent?.trim() || el.value;
      send({ type: 'action', action: { select: selector, value: el.value }, label: 'Select ' + selected, suggestion: selected }).then(applyState);
    } else if (el.matches('input[type="checkbox"], input[type="radio"]')) {
      const selector = pickSelector(el);
      const label = controlLabel(el);
      send({ type: 'action', action: { check: selector, value: Boolean(el.checked) }, label: (el.checked ? 'Check ' : 'Uncheck ') + label, suggestion: label }).then(applyState);
    }
  }, true);

  document.addEventListener('keydown', event => {
    if (event.altKey && event.shiftKey && event.code === 'KeyS') {
      event.preventDefault();
      if (captureBtn && !captureBtn.disabled) captureBtn.click();
      return;
    }
    if (!event.isTrusted || isHudEvent(event) || event.key !== 'Enter') return;
    const el = event.target instanceof Element ? event.target : null;
    if (!el || el.localName !== 'input' || !isTextInput(el)) return;
    lastEnterInputAt = Date.now();
    const selector = pickSelector(el);
    const label = controlLabel(el);
    send({ type: 'action', action: { press: selector, value: 'Enter' }, label: 'Press Enter on ' + label, suggestion: 'Submit ' + label }).then(applyState);
  }, true);

  const boot = () => {
    mountHud();
    const heading = document.querySelector('h1')?.textContent?.trim() || '';
    send({ type: 'init', url: location.href, heading, title: document.title || '' }).then(applyState).finally(() => {
      window.__flowAtlasReady = true;
    });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
  else boot();
}

export async function recordFlow(options = {}) {
  const startUrl = validateRecordUrl(options.url);
  const viewport = parseViewport(options.viewport, Boolean(options.mobile));
  const configPath = resolve(options.configPath || 'flow-atlas.config.json');
  let existingConfig = null;
  if (existsSync(configPath)) {
    existingConfig = JSON.parse((await readFile(configPath, 'utf8')).replace(/^\uFEFF/, ''));
    if (!existingConfig || typeof existingConfig !== 'object' || Array.isArray(existingConfig)) {
      throw Error('Existing configuration must be a JSON object: ' + configPath);
    }
  }

  const steps = [];
  let pending = [];
  let draftTitle = '';
  let suggestedTitle = '';
  let lastActionAt = 0;
  let lastUrl = startUrl.href;
  let initialized = false;
  let settled = false;

  const shortText = (value, max = 56) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
  const hudState = () => ({
    stepsCount: steps.length,
    pendingCount: pending.length,
    suggestedTitle: suggestedTitle || `Step ${steps.length + 1}`,
    draftTitle
  });
  const commitStep = explicitTitle => {
    const title = shortText(explicitTitle || draftTitle) || shortText(suggestedTitle) || `Step ${steps.length + 1}`;
    const trigger = pending.map(item => item.label).filter(Boolean).join(' → ').slice(0, 180) || title;
    const actions = pending.map(item => item.action);
    steps.push({ title, trigger, actions });
    pending = [];
    draftTitle = '';
    suggestedTitle = '';
  };

  let finishResolve, finishReject;
  const finished = new Promise((resolveFinish, rejectFinish) => {
    finishResolve = resolveFinish;
    finishReject = rejectFinish;
  });

  const browser = await launchBrowser({ headless: options.headless ?? false });
  let result;
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1, locale: 'en-US' });
    await context.exposeBinding('__flowAtlasEvent', async (_source, payload) => {
      if (!payload || typeof payload !== 'object') return hudState();
      if (payload.type === 'init') {
        if (!/^https?:\/\//i.test(payload.url || '')) return hudState();
        if (!initialized) {
          initialized = true;
          steps.push({ title: shortText(payload.heading || payload.title) || 'Start', trigger: 'Open page', actions: [] });
          lastUrl = payload.url;
        } else if (payload.url && payload.url !== lastUrl) {
          try {
            const dest = new URL(payload.url);
            if (dest.origin === startUrl.origin && Date.now() - lastActionAt > 2000) {
              const path = (dest.pathname + dest.search + dest.hash) || '/';
              pending.push({ action: { goto: path }, label: 'Go to ' + path });
              if (!suggestedTitle) suggestedTitle = shortText(payload.heading || payload.title || path);
            }
          } catch {}
          lastUrl = payload.url;
        }
        return hudState();
      }
      if (payload.type === 'action' && payload.action) {
        lastActionAt = Date.now();
        const prev = pending.at(-1);
        if (prev && Object.hasOwn(prev.action, 'fill') && Object.hasOwn(payload.action, 'fill') && prev.action.fill === payload.action.fill) {
          prev.action.value = payload.action.value;
          prev.label = payload.label;
        } else {
          pending.push({ action: payload.action, label: payload.label });
        }
        if (payload.suggestion) suggestedTitle = shortText(payload.suggestion);
        return hudState();
      }
      if (payload.type === 'draftTitle') {
        draftTitle = shortText(payload.title || '');
        return hudState();
      }
      if (payload.type === 'capture') {
        if (!settled && (pending.length > 0 || shortText(payload.title || draftTitle))) {
          commitStep(payload.title);
        }
        return hudState();
      }
      if (payload.type === 'save') {
        if (!settled) {
          settled = true;
          try {
            if (pending.length > 0 || steps.length === 0) commitStep(payload.title);
            const pathId = options.pathId ? slugify(options.pathId, 'branch') : 'main';
            const isAlt = Boolean(existingConfig) && pathId !== 'main';
            const updatedConfig = mergeRecordedFlow(existingConfig, {
              url: startUrl.href,
              flowId: options.flowId,
              flowTitle: isAlt ? undefined : options.title,
              pathId,
              pathTitle: options.title,
              viewport,
              steps
            });
            await mkdir(dirname(configPath), { recursive: true });
            const tmpFile = `${configPath}.${randomUUID()}.tmp`;
            try {
              await writeFile(tmpFile, JSON.stringify(updatedConfig, null, 2) + '\n', 'utf8');
              await rename(tmpFile, configPath);
            } catch (err) {
              await unlink(tmpFile).catch(() => {});
              throw err;
            }
            const explicitId = options.flowId ? slugify(options.flowId, 'journey') : null;
            const derivedId = slugify(startUrl.pathname !== '/' ? startUrl.pathname : ((!isAlt && options.title) || 'journey'), 'journey');
            const targetPath = (startUrl.pathname + startUrl.search + startUrl.hash) || '/';
            const matchesFlowUrl = f => {
              if (normalizePath(f.path) === normalizePath(targetPath)) return true;
              try { return Boolean(updatedConfig.baseURL && new URL(f.path || '/', updatedConfig.baseURL).href === startUrl.href); }
              catch { return false; }
            };
            const savedFlow = (explicitId && updatedConfig.flows.find(f => f.id === explicitId)) ||
              updatedConfig.flows.find(f => f.id === derivedId) ||
              updatedConfig.flows.find(matchesFlowUrl) ||
              updatedConfig.flows.at(-1);
            const savedBranch = savedFlow.paths?.find(p => p.id === pathId) || savedFlow.paths?.[0];
            finishResolve({
              saved: true,
              cancelled: false,
              configPath,
              flowId: savedFlow.id,
              branchId: savedBranch?.id || pathId,
              stepCount: savedBranch?.steps?.length || steps.length,
              config: updatedConfig
            });
          } catch (error) {
            finishReject(error);
          }
        }
        return { ...hudState(), closed: true };
      }
      if (payload.type === 'cancel') {
        if (!settled) {
          settled = true;
          finishResolve({ saved: false, cancelled: true });
        }
        return { ...hudState(), closed: true };
      }
      return hudState();
    });
    await context.addInitScript(browserInitScript);

    const page = await context.newPage();
    const onDisconnect = () => {
      if (!settled) {
        settled = true;
        finishResolve({ saved: false, cancelled: true });
      }
    };
    page.on('close', onDisconnect);
    browser.on('disconnected', onDisconnect);

    const response = await page.goto(startUrl.href, { waitUntil: 'domcontentloaded', timeout: 20000 });
    if (response && !response.ok()) throw Error('Target page returned HTTP ' + response.status());
    await page.waitForFunction(() => Boolean(document.querySelector('[data-flow-atlas-hud]') && window.__flowAtlasReady), { timeout: 10000 });

    let hookError = null;
    const hookPromise = typeof options.onPage === 'function'
      ? Promise.resolve(options.onPage(page, context)).catch(err => {
          hookError = err;
          if (!settled) {
            settled = true;
            finishReject(err);
          }
        })
      : null;

    result = await finished;
    if (hookPromise) {
      await hookPromise;
      if (hookError) throw hookError;
    }
  } finally {
    await browser.close().catch(() => {});
  }

  if (result?.saved && options.capture) {
    const loaded = loadConfig(result.configPath);
    const evidenceDir = resolve(process.env.FLOW_EVIDENCE_DIR || join(loaded.dataDir, 'evidence'));
    const captureUrl = loaded.baseURL || startUrl.origin + '/';
    result.report = await capture({
      url: captureUrl,
      ids: [result.flowId],
      progress: options.progress || console.log,
      projectTarget: loaded,
      evidenceDir
    });
  }
  return result;
}
