export function deployment(el) {
  const value = name => el.querySelector('[name="' + name + '"]').value;
  return {
    Stage: el.querySelector('[data-step-count]').textContent.trim(), Environment: value('environment'),
    Strategy: value('strategy'), 'Image tag': value('image'),
    'Invalid fields': [...el.querySelectorAll('[data-step]:not([hidden]) [aria-invalid=true]')].map(f => f.name).join(', ') || 'None',
    Review: el.querySelector('[data-step="2"]').hidden ? '' : [...el.querySelectorAll('[data-deploy-review] dd')].map(node => node.textContent.trim()).join(' / '),
    Feedback: el.querySelector('[data-deploy-status]').textContent.trim()
  };
}
export function discounts(el) {
  return {
    Rate: el.querySelector('[data-receipt-rate]').value, Total: el.querySelector('[data-receipt-net]').textContent.trim(),
    Promotions: String(el.querySelectorAll('[data-receipt-promo]:checked').length),
    'Invalid rate': el.querySelector('[data-receipt-rate]').getAttribute('aria-invalid'),
    Breakdown: el.querySelector('[data-receipt-visual]').hidden ? 'Hidden' : 'Visible',
    Feedback: el.querySelector('.receipt-error').textContent.trim() || el.querySelector('[data-receipt-savings]').textContent.trim()
  };
}
export function activation(el) {
  return {
    Audience: el.querySelector('.pb-ex-seg [aria-pressed=true]').textContent.trim(),
    Discount: el.querySelector('output').textContent.trim(),
    Action: el.querySelector('.pb-ex-actions .is-primary').textContent.trim(),
    Feedback: el.querySelector('.demo-result')?.textContent.trim() || ''
  };
}
export function describe(id, frame, previous) {
  const facts = frame.facts, prior = previous?.facts || {};
  if (!Object.keys(facts).length) return '';
  if (id === 'activation' && previous && prior.Audience && facts.Audience !== prior.Audience && facts.Action) {
    if (prior.Action === 'Confirm activation' && facts.Action === 'Review & go live') {
      return 'Review the new audience before activating the promotion.';
    }
    return facts.Action === prior.Action
      ? `The audience changed to ${facts.Audience}. “${facts.Action}” is still available.`
      : `Changing the audience to ${facts.Audience} switched the button from “${prior.Action}” to “${facts.Action}”.`;
  }
  if (id === 'deployment') {
    if (frame.id === 'refreshed') return prior.Environment === facts.Environment
      ? 'The environment name survived the refresh.'
      : 'Refreshing replaced “' + prior.Environment + '” with “' + facts.Environment + '”.';
    if (facts.Feedback) return facts.Feedback;
    if (frame.id === 'back' && facts.Strategy === prior.Strategy) return 'Going back kept the ' + facts.Strategy.toLowerCase() + ' strategy selected.';
    if (facts.Stage === 'Step 2 of 3') return 'The rollout settings are open for “' + facts.Environment + '”.';
    if (facts.Stage === 'Step 3 of 3') return 'The review shows the ' + facts.Strategy.toLowerCase() + ' strategy for “' + facts.Environment + '”.';
    return 'The environment field contains “' + facts.Environment + '”.';
  }
  if (id === 'discounts' && facts['Invalid rate'] === 'false') return facts.Promotions + ' selected offers bring the room rate to ' + facts.Total + '.';
  return facts.Feedback || (id === 'activation' ? facts.Discount + ' is configured for ' + facts.Audience.toLowerCase() + '.' : '');
}
