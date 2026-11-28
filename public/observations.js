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
