import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { capture } from './lib/capture.mjs';
import { openTarget } from './lib/local.mjs';
import { target as project, requestedFlows as ids } from './lib/config.mjs';

export async function runCapture(flowIds = ids) {
  if (flowIds.some(id => !project.flows.some(flow => flow.id === id))) {
    throw Error('Available flow IDs: ' + project.flows.map(flow => flow.id).join(', '));
  }
  const target = await openTarget();
  try {
    const report = await capture({ url: target.url, ids: flowIds.length ? flowIds : undefined, progress: console.log });
    const scenarios = report.flows.flatMap(flow => flow.scenarios);
    console.log(scenarios.filter(s => s.status === 'verified').length + '/' + scenarios.length + ' scenarios verified.');
    if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
    return report;
  } finally { target.close(); }
}

const isEntry = (() => {
  try {
    return Boolean(process.argv[1]) &&
      realpathSync(resolve(process.argv[1])).toLowerCase() === realpathSync(fileURLToPath(import.meta.url)).toLowerCase();
  } catch { return false; }
})();
if (isEntry) await runCapture();
