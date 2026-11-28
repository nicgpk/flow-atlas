import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { project } from './local.mjs';

const directory = process.env.FLOW_RECORDINGS_DIR || join(project, 'recordings');
const selector = /^[a-z][\w-]*:nth-of-type\([1-9]\d*\)(?: > [a-z][\w-]*:nth-of-type\([1-9]\d*\))*$/;
const short = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
export function validRecording(body) {
  return body && typeof body === 'object' && typeof body.title === 'string' && short(body.title.trim(), 90) &&
    Array.isArray(body.steps) && body.steps.length >= 2 && body.steps.length <= 25 &&
    body.steps.every((step, i) => step && short(step.title, 90) && short(step.trigger, 240) &&
      step.expected && typeof step.expected === 'object' && !Array.isArray(step.expected) &&
      Object.keys(step.expected).length > 0 && Object.keys(step.expected).length <= 32 &&
      Object.entries(step.expected).every(([k,v]) => short(k,80) && typeof v === 'string' && v.length <= 3000) &&
      Array.isArray(step.actions) && step.actions.length <= 60 && (i === 0 ? !step.actions.length : step.actions.length > 0) &&
      step.actions.every(a => a && ['fill','select','range','check','click','enter','blur'].includes(a.kind) &&
        short(a.selector,1500) && selector.test(a.selector) &&
        (a.kind === 'check' ? typeof a.value === 'boolean' :
          ['fill','select','range'].includes(a.kind) ? typeof a.value === 'string' && a.value.length <= 1000 : true)));
}
export async function saveRecording(flow, body) {
  if (!validRecording(body)) throw Error('Each recording needs a name, a starting state, and at least one action.');
  await mkdir(directory, { recursive: true });
  const id = 'recorded-' + randomUUID();
  const file = join(directory, id);
  const steps = body.steps.map(({ title, trigger, actions, expected }) => ({ title, trigger, actions, expected }));
  await writeFile(file + '.tmp', JSON.stringify({ id, flow, title: body.title.trim(), steps }, null, 2) + '\n');
  await rename(file + '.tmp', file + '.json');
  return id;
}
async function perform(root, action) {
  const control = root.locator(action.selector);
  switch (action.kind) {
    case 'click': return control.click();
    case 'fill': return control.fill(action.value);
    case 'select': return control.selectOption(action.value);
    case 'check': return control.setChecked(action.value);
    case 'enter': return control.press('Enter');
    case 'blur': return control.blur();
    case 'range': return control.evaluate((el, value) => {
      el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }, action.value);
  }
}
export async function recordedScenarios(flow, origin) {
  let files;
  try { files = await readdir(directory); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const output = [];
  for (const file of files.filter(f => /^recorded-[\da-f-]+\.json$/.test(f)).sort()) {
    const spec = JSON.parse(await readFile(join(directory, file), 'utf8'));
    if (spec.flow !== flow) continue;
    if (!validRecording(spec)) throw Error('Invalid recorded scenario in ' + file);
    const steps = spec.steps.map((s, index) => ({
      id: 'state-' + index, title: s.title, trigger: s.trigger, check: s.expected,
      run: async root => { for (const action of s.actions) await perform(root, action); }
    }));
    output.push({ id: spec.id, title: spec.title, kind: 'Recorded', question: spec.title, origin, focus: steps.at(-1).id, steps });
  }
  return output;
}
