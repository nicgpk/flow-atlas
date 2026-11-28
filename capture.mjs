import { capture } from './lib/capture.mjs';
import { openTarget } from './lib/local.mjs';
import { flows } from './flows/portfolio.mjs';
const ids = process.argv.slice(2);
if (ids.some(id => !flows.some(flow => flow.id === id))) throw Error('Use deployment, discounts, or activation as flow IDs.');
const target = await openTarget();
try {
  const report = await capture({ url: target.url, ids: ids.length ? ids : undefined, progress: console.log });
  const scenarios = report.flows.flatMap(flow => flow.scenarios);
  console.log(scenarios.filter(s => s.status === 'verified').length + '/' + scenarios.length + ' scenarios verified.');
  if (scenarios.some(s => s.status !== 'verified')) process.exitCode = 1;
} finally { target.close(); }
