import { inputBoundaries } from '../lib/boundaries.mjs';
import * as observations from '../public/observations.js';

const click = selector => root => root.locator(selector).click();
const fill = (selector, value) => root => root.locator(selector).fill(value);
const button = name => root => root.getByRole('button', { name, exact: true }).click();
const then = (...actions) => async (root, page) => {
  for (const action of actions) await action(root, page);
};
const step = (id, title, trigger, run, check) => ({ id, title, trigger, run, check });
const scenario = (id, title, kind, question, steps, origin, focus) => ({ id, title, kind, question, steps, origin, focus });

const next = click('[data-deploy-next]');
const back = click('[data-deploy-back]');
const environment = '[name="environment"]';
const envName = 'staging-mesh';
const configure = step('setup', 'Environment', 'Open walkthrough', null, { Stage: 'Step 1 of 3', Environment: envName });
const rollout = step('rollout', 'Rollout strategy', 'Continue to rollout', next, { Stage: 'Step 2 of 3', Strategy: 'Canary' });
const review = step('review', 'Configuration review', 'Continue to review', next, { Stage: 'Step 3 of 3', Review: /staging-mesh.*Canary/ });
const complete = step('complete', 'Preview complete', 'Preview deployment', next, { Feedback: /Preview complete/ });
const deployment = {
  id: 'deployment', title: 'Deployment preview', product: 'Developer Portal', icon: 'deploy',
  path: 'dev-portal.html#concept', root: '[data-developer]', ready: '[name="environment"][id]',
  source: ['dev-portal.html', 'js/folio.mjs', 'js/form-validation.mjs'],
  rules: [
    { file: 'js/folio.mjs', find: 'form.addEventListener("submit", (event)', label: 'Submitting the form also advances the wizard', covers: [] },
    { file: 'js/folio.mjs', find: 'if (invalid) {', label: 'An invalid field keeps the current stage open', covers: ['field-empty', 'field-spaces'] },
    { file: 'js/folio.mjs', find: 'back.addEventListener("click"', label: 'Back returns to the preceding stage', covers: ['go-back'] }
  ],
  read: observations.deployment,
  async scenarios(root) {
    const { cases } = await inputBoundaries(root.locator(environment));
    const boundaries = cases.map(probe => scenario('field-' + probe.id,
      probe.id === 'empty' ? 'Missing environment name' : 'Whitespace-only name', 'Validation',
      probe.id === 'empty' ? 'What if the environment name is empty?' : 'What if the name contains only spaces?',
      [configure,
        step('blocked', 'Validation message', 'Submit ' + (probe.id === 'empty' ? 'an empty name' : 'only spaces'), then(fill(environment, probe.value), next),
          { Stage: 'Step 1 of 3', 'Invalid fields': 'environment', Feedback: /highlighted field/ }),
        step('recovered', 'Rollout unlocked', 'Enter a name and continue', then(fill(environment, 'atlas-demo'), next),
          { Stage: 'Step 2 of 3', Environment: 'atlas-demo', 'Invalid fields': 'None' })
      ], 'setup', 'blocked'));
    return [
      scenario('main', 'Preview a deployment', 'Main path', 'How does an engineer preview a deployment?', [configure, rollout, review, complete]),
      ...boundaries,
      scenario('go-back', 'Go back after review', 'Recovery', 'Does going back preserve the selected strategy?', [
        configure, rollout,
        step('rolling-review', 'Review rolling update', 'Choose rolling update and continue', then(root => root.locator('[name=strategy]').selectOption('Rolling update'), next), { Stage: 'Step 3 of 3', Review: /Rolling update/ }),
        step('back', 'Previous settings restored', 'Go back', back, { Stage: 'Step 2 of 3', Strategy: 'Rolling update' })
      ], 'review', 'back'),
      scenario('refresh', 'Refresh mid-setup', 'Interruption', 'Does a partially configured deployment survive a refresh?', [
        configure,
        step('edited', 'Custom environment', 'Enter a new environment', fill(environment, 'atlas-demo'), { Environment: 'atlas-demo' }),
        step('refreshed', 'After page refresh', 'Refresh the page', async (root, page) => {
          await page.reload({ waitUntil: 'domcontentloaded' });
          await root.locator('[name="environment"][id]').waitFor();
        }, { Stage: 'Step 1 of 3', Environment: envName })
      ], 'setup', 'refreshed')
    ];
  }
};

const rate = '[data-receipt-rate]';
const originalRate = step('receipt', 'Starting receipt', 'Open calculator', null, { Rate: '150', Total: '$109.01' });
const discounts = {
  id: 'discounts', title: 'Discount stacking', product: 'Partner Discounting', icon: 'receipt',
  path: 'discounting.html#concept', root: '[data-receipt]', ready: '[data-receipt-rate]:enabled',
  source: ['discounting.html', 'js/glass-demos.mjs', 'js/calculations.mjs'],
  rules: [
    { file: 'js/glass-demos.mjs', find: "if(visual) visual.hidden=!valid||start===0", label: 'Zero or invalid rates hide the balance breakdown', covers: ['rate-at-min', 'rate-empty'] },
    { file: 'js/calculations.mjs', find: 'throw new RangeError(', label: 'The calculation rejects discount percentages outside 0–100', covers: [] }
  ],
  read: observations.discounts,
  async scenarios(root) {
    const { cases, field } = await inputBoundaries(root.locator(rate));
    return [
      scenario('main', 'Adjust a room rate', 'Main path', 'How do promotions affect the final room rate?', [
        originalRate,
        step('reprice', 'Recalculated total', 'Set the room rate to $200', fill(rate, '200'), { Rate: '200', Total: '$145.35' }),
        step('toggle', 'Two offers applied', 'Remove the 5% member offer', click('[data-receipt-promo="5"]'), { Promotions: '2', Total: '$153.00' })
      ]),
      ...cases.map(probe => scenario('rate-' + probe.id, probe.title, probe.valid ? 'Boundary' : 'Validation',
        probe.value === '' ? 'What if the room rate is empty?' : 'What if the room rate is $' + probe.value + '?', [
          originalRate,
          step('boundary', probe.valid ? 'Boundary rate applied' : 'Rate needs attention', probe.title, fill(rate, probe.value),
            probe.valid ? { 'Invalid rate': 'false', Rate: probe.value, ...(probe.value === '0' ? { Total: '$0.00', Breakdown: 'Hidden' } : {}) }
                        : { 'Invalid rate': 'true', Total: '—', Breakdown: 'Hidden' }),
          step('restored', 'Receipt restored', 'Restore the starting rate', fill(rate, field.value), { 'Invalid rate': 'false', Total: '$109.01' })
        ], 'receipt', 'boundary'))
    ];
  }
};

const openSettings = step('settings', 'Promotion settings', 'Open activation', null, { Audience: 'App users', Action: 'Review & go live' });
const reviewPromotion = step('review', 'Review terms', 'Review & go live', button('Review & go live'), { Action: 'Confirm activation', Feedback: /Review:/ });
const confirmPromotion = step('activated', 'Activation preview', 'Confirm activation', button('Confirm activation'), { Action: 'Review & go live', Feedback: /Activation preview complete/ });
const promotion = {
  id: 'activation', title: 'Promotion activation', product: 'Partner Growth Programs', icon: 'growth',
  path: 'partner-growth-programs.html#pattern-activate', root: '#pattern-activate .pb-ex-shell', ready: '.pb-ex-actions button.is-primary',
  source: ['partner-growth-programs.html', 'js/demo-controls.mjs'],
  rules: [{ file: 'js/demo-controls.mjs', find: "if (label === 'Review & go live') root.addEventListener", label: 'Editing settings invalidates the previous review', covers: ['edit-review'] }],
  read: observations.activation,
  async scenarios() {
    return [
      scenario('main', 'Activate a promotion', 'Main path', 'How does a partner review and activate a promotion?', [openSettings, reviewPromotion, confirmPromotion]),
      scenario('edit-review', 'Edit after review', 'Review reset', 'What if the audience changes just before confirmation?', [
        openSettings, reviewPromotion,
        step('edited', 'Review required again', 'Switch audience to members', button('Members'), { Audience: 'Members', Action: 'Review & go live', Feedback: /Review the updated configuration/ }),
        step('rechecked', 'Updated terms', 'Review the new audience', button('Review & go live'), { Action: 'Confirm activation', Feedback: /for members/ }),
        confirmPromotion
      ], 'review', 'edited')
    ];
  }
};
export const flows = [deployment, discounts, promotion];
