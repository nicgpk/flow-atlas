import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { flows as sampleFlows } from '../flows/portfolio.mjs';

export const project = fileURLToPath(new URL('../', import.meta.url));
const options = parseArgs({ options: { config: { type: 'string' }, portfolio: { type: 'boolean' } }, allowPositionals: true });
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

function actionRunner(action) {
  const verbs = ['click', 'fill', 'select', 'check', 'press'];
  const parts = record(action) ? verbs.filter(verb => Object.hasOwn(action, verb)) : [];
  requireValue(parts.length === 1 && named(action[parts[0]]), 'Each action needs one control selector.');
  const verb = parts[0];
  if (verb !== 'click') requireValue(typeof action.value === (verb === 'check' ? 'boolean' : 'string'), 'Invalid value for ' + verb);
  return async root => {
    const control = root.locator(action[verb]);
    if (verb === 'click') return control.click();
    if (verb === 'select') return control.selectOption(action.value);
    if (verb === 'check') return control.setChecked(action.value);
    return control[verb](action.value);
  };
}

function configuredFlow(def, directory) {
  requireValue(record(def) && identifier(def.id) && named(def.title), 'Each flow needs an id and title.');
  let path = def.path ?? '/';
  requireValue(named(path) && path.trim() === path && !/^(?:[a-z][a-z\d+.-]*:|\/\/)|\\/i.test(path) && !path.split(/[/?#]/).includes('..'),
    'Use a page path on the configured target for ' + def.id);
  if (directory) {
    const page = new URL(path, 'http://localhost/');
    path = page.pathname.slice(1) + (page.pathname.endsWith('/') ? 'index.html' : '') + page.search + page.hash;
  }
  const fields = def.observe;
  requireValue(record(fields) && Object.keys(fields).length > 0 && Object.entries(fields).every(([name, spec]) =>
    named(name) && (named(spec) || (record(spec) && named(spec.selector) && ['value', 'checked', 'textContent'].includes(spec.property)))),
  'Define the observe selectors for ' + def.id);
  const steps = new Map(Object.entries(def.steps || {}).map(([id, step]) => {
    requireValue(identifier(id) && record(step) && named(step.title) && record(step.expect) && Object.keys(step.expect).length > 0 &&
      Object.entries(step.expect).every(([name,value]) => Object.hasOwn(fields, name) && typeof value === 'string'),
    'Each step needs a title and expected values from observe (' + id + ').');
    requireValue(step.actions === undefined || Array.isArray(step.actions), 'Expected an actions array for ' + id);
    const actions = (step.actions || []).map(actionRunner);
    return [id, { id, title: step.title, trigger: step.trigger || step.title, check: step.expect,
      run: async root => { for (const act of actions) await act(root); } }];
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
  return { id: def.id, title: def.title, path, root: def.root || 'body', ready: def.ready || first.selector || first,
    observe: fields, source, rules: [], fingerprintSeed: JSON.stringify(def), scenarios: () => [...scenarios] };
}

function loadConfig(filename) {
  const configRoot = dirname(resolve(filename));
  const config = JSON.parse(readFileSync(resolve(filename), 'utf8').replace(/^\uFEFF/, ''));
  requireValue(named(config.publicDir) !== named(config.baseURL), 'Set either publicDir or baseURL in the project configuration.');
  const directory = config.publicDir ? resolve(configRoot, config.publicDir) : null;
  let baseURL;
  if (config.baseURL) {
    const url = new URL(config.baseURL);
    requireValue(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash, 'Use an HTTP(S) app base URL.');
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    baseURL = url.href;
  }
  requireValue(Array.isArray(config.flows) && config.flows.length, 'Define at least one flow.');
  const flows = config.flows.map(def => configuredFlow(def, directory));
  requireValue(new Set(flows.map(f => f.id)).size === flows.length, 'Flow IDs must be unique.');
  return { name: config.name || 'Project flows', flows, directory, baseURL, sourceRoot: directory || configRoot,
    dataDir: join(configRoot, '.flow-atlas'), demo: false };
}

const sampleDir = resolve(process.env.PORTFOLIO_DIR || join(project, '../Portfolio'));
const starter = join(project, 'examples/review/flow-atlas.config.json');
const legacy = !file && (options.values.portfolio || process.env.PORTFOLIO_DIR ||
  requestedFlows.some(id => sampleFlows.some(flow => flow.id === id)));
export const target = legacy ? {
  name: 'Portfolio examples', flows: sampleFlows, directory: sampleDir, sourceRoot: sampleDir, dataDir: project, demo: true,
  featured: { flow: 'activation', path: 'edit-review' }
} : loadConfig(file || starter);
if (!legacy && resolve(file || starter) === starter) {
  target.featured = { flow: 'review', path: 'revisions' };
  target.seed = join(dirname(starter), 'saved');
  if (!file && resolve(process.cwd()) !== resolve(project)) target.dataDir = resolve('.flow-atlas', 'example');
}
export const evidence = resolve(process.env.FLOW_EVIDENCE_DIR || join(target.dataDir, 'evidence'));
export const recordings = resolve(process.env.FLOW_RECORDINGS_DIR || join(target.dataDir, 'recordings'));
