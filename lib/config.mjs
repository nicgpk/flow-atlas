import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { flows as sampleFlows } from '../flows/portfolio.mjs';

export function parseCliArgs(argv = process.argv.slice(2), stripCommand = true) {
  const parsed = parseArgs({
    args: argv,
    options: {
      config: { type: 'string' },
      portfolio: { type: 'boolean' },
      out: { type: 'string' },
      flow: { type: 'string' },
      case: { type: 'string' },
      title: { type: 'string' },
      path: { type: 'string' },
      mobile: { type: 'boolean' },
      viewport: { type: 'string' },
      capture: { type: 'boolean' },
      'save-baseline': { type: 'boolean' },
      clear: { type: 'boolean' },
      json: { type: 'boolean' },
      all: { type: 'boolean' },
      resolve: { type: 'string' },
      resolution: { type: 'string' },
      import: { type: 'string' },
      'print-config': { type: 'boolean' },
      'max-pages': { type: 'string' },
      'max-depth': { type: 'string' },
      'routes-dir': { type: 'string' },
      'no-interactions': { type: 'boolean' },
      force: { type: 'boolean' },
      name: { type: 'string' },
      agent: { type: 'string' },
      help: { type: 'boolean', short: 'h' }
    },
    allowPositionals: true,
    strict: false
  });
  const [first, ...rest] = parsed.positionals;
  const command = stripCommand && ['init', 'capture', 'export', 'record', 'discover', 'baseline', 'feedback', 'mcp'].includes(first) ? first : null;
  return { command, positionals: command ? rest : parsed.positionals, values: { ...parsed.values } };
}

export const project = fileURLToPath(new URL('../', import.meta.url));
const cliEntry = Boolean(process.argv[1] && /(?:^|[\\/])flow-atlas(?:\.mjs)?$/i.test(process.argv[1]));
const options = parseCliArgs(process.argv.slice(2), cliEntry);
export const requestedFlows = options.positionals;
const automatic = resolve('flow-atlas.config.json');
const file = options.values.config ?? process.env.FLOW_ATLAS_CONFIG ?? (existsSync(automatic) ? automatic : null);

function requireValue(condition, message) {
  if (!condition) throw Error(message);
}
const named = value => typeof value === 'string' && value.trim().length > 0;
const identifier = value => named(value) && /^[a-z0-9][a-z0-9_-]*$/i.test(value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const localPath = value => named(value) && !/^[a-z][a-z\d+.-]*:|^\/|\\/i.test(value) && !value.split(/[/?#]/).includes('..');
const safeAppPath = value => named(value) && value.trim() === value && !/^(?:[a-z][a-z\d+.-]*:|\/\/)|\\/i.test(value) && !value.split(/[/?#]/).includes('..');
const validTimeout = (value, label) =>
  requireValue(Number.isInteger(value) && value >= 100 && value <= 300000, label + ' must be an integer between 100 and 300000.');
const validViewport = value =>
  requireValue(record(value) && Object.keys(value).every(k => k === 'width' || k === 'height') &&
    Number.isInteger(value.width) && value.width >= 240 && value.width <= 4096 &&
    Number.isInteger(value.height) && value.height >= 240 && value.height <= 4096,
  'Viewport width and height must be integers between 240 and 4096.');
const validObserve = spec => named(spec) || (record(spec) && named(spec.selector) &&
  (spec.property === undefined || ['value', 'checked', 'textContent', 'visible'].includes(spec.property)) &&
  (spec.required === undefined || typeof spec.required === 'boolean'));
function validExpect(value) {
  if (typeof value === 'string') return true;
  if (!record(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 1) return false;
  if (keys[0] === 'contains') return typeof value.contains === 'string' && value.contains.length > 0;
  if (keys[0] === 'match') {
    if (!named(value.match)) return false;
    try { new RegExp(value.match); return true; } catch { return false; }
  }
  return false;
}

function actionRunner(action) {
  const verbs = ['click', 'fill', 'select', 'check', 'press', 'goto'];
  const parts = record(action) ? verbs.filter(verb => Object.hasOwn(action, verb)) : [];
  requireValue(parts.length === 1 && named(action[parts[0]]), 'Each action needs one control selector.');
  const verb = parts[0];
  if (verb === 'goto') {
    requireValue(safeAppPath(action.goto), 'Use a relative path on the configured target for goto.');
    return async (root, page) => {
      if (!page) throw Error('goto action requires a browser page.');
      const destination = new URL(action.goto, page.url());
      if (destination.origin !== new URL(page.url()).origin) throw Error('goto action must stay on the same origin.');
      const response = await page.goto(destination.href, { waitUntil: 'domcontentloaded' });
      if (response && !response.ok()) throw Error('Target page returned HTTP ' + response.status());
      await root.waitFor({ state: 'visible' });
      await page.evaluate(() => document.fonts.ready);
    };
  }
  if (verb !== 'click') requireValue(typeof action.value === (verb === 'check' ? 'boolean' : 'string'), 'Invalid value for ' + verb);
  return async root => {
    const control = root.locator(action[verb]);
    if (verb === 'click') return control.click();
    if (verb === 'select') return control.selectOption(action.value);
    if (verb === 'check') return control.setChecked(action.value);
    return control[verb](action.value);
  };
}

function configuredFlow(def, directory, defaults = {}) {
  requireValue(record(def) && identifier(def.id) && named(def.title), 'Each flow needs an id and title.');
  if (def.timeout !== undefined) validTimeout(def.timeout, 'Flow timeout for ' + def.id);
  if (def.checkpointTimeout !== undefined) validTimeout(def.checkpointTimeout, 'Flow checkpointTimeout for ' + def.id);
  if (def.viewport !== undefined) validViewport(def.viewport);
  let path = def.path ?? '/';
  requireValue(safeAppPath(path), 'Use a page path on the configured target for ' + def.id);
  if (directory) {
    const page = new URL(path, 'http://localhost/');
    path = page.pathname.slice(1) + (page.pathname.endsWith('/') ? 'index.html' : '') + page.search + page.hash;
  }
  const fields = def.observe === undefined ? {} : def.observe;
  requireValue(record(fields) && Object.entries(fields).every(([name, spec]) => named(name) && validObserve(spec)),
  'Define valid observe selectors for ' + def.id);
  const steps = new Map(Object.entries(def.steps || {}).map(([id, step]) => {
    const expect = step?.expect === undefined ? {} : step.expect;
    requireValue(identifier(id) && record(step) && named(step.title) && record(expect) &&
      Object.entries(expect).every(([name, value]) => Object.hasOwn(fields, name) && validExpect(value)),
    'Each step needs a title and valid expected values from observe (' + id + ').');
    requireValue(step.actions === undefined || Array.isArray(step.actions), 'Expected an actions array for ' + id);
    const actions = (step.actions || []).map(actionRunner);
    return [id, { id, title: step.title, trigger: step.trigger || step.title, check: expect,
      run: async (root, page) => { for (const act of actions) await act(root, page); } }];
  }));
  const paths = def.paths === undefined ? [{ id: 'main', title: def.title, steps: [...steps.keys()] }] : def.paths;
  requireValue(Array.isArray(paths) && paths.length && paths[0]?.id === 'main', 'Start ' + def.id + ' with a main path.');
  requireValue(new Set(paths.map(p => p.id)).size === paths.length, 'Path IDs must be unique in ' + def.id);
  const scenarios = paths.map((path, index) => {
    requireValue(identifier(path.id) && named(path.title) && Array.isArray(path.steps) && path.steps.length > 0 &&
      path.steps.every(id => steps.has(id)) && new Set(path.steps).size === path.steps.length, 'Invalid step list for path ' + path.id);
    let shared = 0;
    while (shared < path.steps.length && path.steps[shared] === paths[0].steps[shared]) shared++;
    return { id: path.id, title: path.title, question: path.title, kind: index ? 'Alternate path' : 'Main path',
      origin: index && shared ? path.steps[shared - 1] : undefined,
      focus: index ? (path.steps[shared] || path.steps[0]) : path.steps[0],
      steps: path.steps.map(id => steps.get(id)) };
  });
  const source = def.source ?? (directory ? [decodeURIComponent(path.split(/[?#]/)[0])] : []);
  requireValue(Array.isArray(source) && source.every(localPath), 'Source files must use relative paths.');
  const first = Object.values(fields)[0];
  const timeout = def.timeout ?? defaults.timeout ?? 6500;
  const checkpointTimeout = def.checkpointTimeout ?? defaults.checkpointTimeout;
  const rawViewport = def.viewport ?? defaults.viewport ?? { width: 1280, height: 900 };
  const viewport = { width: rawViewport.width, height: rawViewport.height };
  const extraSeed = (def.timeout === undefined && defaults.timeout !== undefined ? '|t=' + defaults.timeout : '') +
    (def.checkpointTimeout === undefined && defaults.checkpointTimeout !== undefined ? '|ct=' + defaults.checkpointTimeout : '') +
    (def.viewport === undefined && defaults.viewport !== undefined ? '|v=' + JSON.stringify(viewport) : '');
  const links = def.links === undefined ? [] : def.links;
  requireValue(Array.isArray(links), 'Links must be an array for ' + def.id);
  const normalizedLinks = links.map(link => {
    requireValue(record(link) && identifier(link.to), 'Each link in ' + def.id + ' needs a target flow ID (to).');
    if (link.fromStep !== undefined) requireValue(identifier(link.fromStep) && steps.has(link.fromStep), 'Unknown fromStep "' + link.fromStep + '" in link for ' + def.id);
    if (link.toStep !== undefined) requireValue(identifier(link.toStep), 'Invalid toStep "' + link.toStep + '" in link for ' + def.id);
    if (link.label !== undefined) requireValue(named(link.label), 'Invalid link label in ' + def.id);
    return {
      to: link.to,
      ...(link.fromStep !== undefined ? { fromStep: link.fromStep } : {}),
      ...(link.toStep !== undefined ? { toStep: link.toStep } : {}),
      ...(link.label !== undefined ? { label: link.label.trim() } : {})
    };
  });
  return { id: def.id, title: def.title, path, root: def.root || 'body', ready: def.ready || (first ? first.selector || first : null),
    observe: fields, source, rules: [], links: normalizedLinks, stepIds: new Set(steps.keys()),
    timeout, ...(checkpointTimeout !== undefined ? { checkpointTimeout } : {}), viewport,
    dynamicScenarios: false, fingerprintSeed: JSON.stringify(def) + extraSeed, scenarios: () => [...scenarios] };
}

export function loadConfig(filename) {
  const configRoot = dirname(resolve(filename));
  const config = JSON.parse(readFileSync(resolve(filename), 'utf8').replace(/^\uFEFF/, ''));
  requireValue(named(config.publicDir) !== named(config.baseURL), 'Set either publicDir or baseURL in the project configuration.');
  if (config.timeout !== undefined) validTimeout(config.timeout, 'Config timeout');
  if (config.checkpointTimeout !== undefined) validTimeout(config.checkpointTimeout, 'Config checkpointTimeout');
  if (config.viewport !== undefined) validViewport(config.viewport);
  const defaults = { timeout: config.timeout, checkpointTimeout: config.checkpointTimeout, viewport: config.viewport };
  const directory = config.publicDir ? resolve(configRoot, config.publicDir) : null;
  let baseURL;
  if (config.baseURL) {
    const url = new URL(config.baseURL);
    requireValue(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash, 'Use an HTTP(S) app base URL.');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    baseURL = url.href;
  }
  requireValue(Array.isArray(config.flows) && config.flows.length, 'Define at least one flow.');
  const flows = config.flows.map(def => configuredFlow(def, directory, defaults));
  requireValue(new Set(flows.map(f => f.id)).size === flows.length, 'Flow IDs must be unique.');
  const flowMap = new Map(flows.map(f => [f.id, f]));
  for (const flow of flows) {
    for (const link of flow.links) {
      const targetFlow = flowMap.get(link.to);
      requireValue(Boolean(targetFlow), 'Unknown link target flow "' + link.to + '" in ' + flow.id + '.');
      if (link.toStep !== undefined) {
        requireValue(targetFlow.stepIds.has(link.toStep), 'Unknown toStep "' + link.toStep + '" in target flow "' + link.to + '".');
      }
    }
  }
  const viewport = config.viewport ? { width: config.viewport.width, height: config.viewport.height } : { width: 1280, height: 900 };
  const agent = named(config.agent) ? config.agent.trim().slice(0, 320) : '';
  return { name: config.name || 'Project flows', flows, directory, baseURL, sourceRoot: directory || configRoot,
    dataDir: join(configRoot, '.flow-atlas'), demo: false, timeout: config.timeout ?? 6500,
    ...(config.checkpointTimeout !== undefined ? { checkpointTimeout: config.checkpointTimeout } : {}),
    ...(agent ? { agent } : {}), viewport };
}

const sampleDir = resolve(process.env.PORTFOLIO_DIR || join(project, '../Portfolio'));
const starter = join(project, 'examples/review/flow-atlas.config.json');
const isConfigWriter = options.command === 'record' || options.command === 'discover';
const legacy = !file && !isConfigWriter && (options.values.portfolio || process.env.PORTFOLIO_DIR ||
  requestedFlows.some(id => sampleFlows.some(flow => flow.id === id)));
export const target = legacy ? {
  name: 'Portfolio examples', flows: sampleFlows, directory: sampleDir, sourceRoot: sampleDir, dataDir: project, demo: true,
  featured: { flow: 'activation', path: 'edit-review' }
} : loadConfig(isConfigWriter ? starter : (file || starter));
if (!legacy && (isConfigWriter || resolve(file || starter) === starter)) {
  target.featured = { flow: 'review', path: 'revisions' };
  target.seed = join(dirname(starter), 'saved');
  if (!file && resolve(process.cwd()) !== resolve(project)) target.dataDir = resolve('.flow-atlas', 'example');
}
export const evidence = resolve(process.env.FLOW_EVIDENCE_DIR || join(target.dataDir, 'evidence'));
export const recordings = resolve(process.env.FLOW_RECORDINGS_DIR || join(target.dataDir, 'recordings'));
export const feedback = resolve(process.env.FLOW_FEEDBACK_FILE || join(target.dataDir, 'feedback.json'));
export const agentCommand = (options.values.agent ?? process.env.FLOW_ATLAS_AGENT ?? target.agent ?? '').trim();
