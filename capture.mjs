import { capture } from './lib/capture.mjs';
import { openTarget } from './lib/local.mjs';
import { target as project, requestedFlows as ids } from './lib/config.mjs';
if (ids.some(id => !project.flows.some(flow => flow.id === id))) throw Error('Available flow IDs: ' + project.flows.map(flow => flow.id).join(', '));
const target = await openTarget();
try {
  const report = await capture({ url: target.url, ids: ids.length ? ids : undefined, progress: console.log });
  const scenarios = report.flows.flatMap(flow => flow.scenarios);
  console.log(scenarios.filter(s => s.status === 'verified').length + '/' + scenarios.length + ' scenarios verified.');
  if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
} finally { target.close(); }
