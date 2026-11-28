// Use the constraints exposed by the actual control, including values a browser
// accepts while somebody is typing. The same cases can drive different flows.
export async function inputBoundaries(input) {
  const field = await input.evaluate(el => ({
    type: el.type, required: el.required, min: el.min, max: el.max, step: el.step,
    value: el.value, pattern: el.pattern
  }));
  const cases = [];
  const add = (id, title, value, valid) => cases.push({ id, title, value: String(value), valid });
  if (field.required) add('empty', 'Leave the field empty', '', false);
  if (field.type === 'text' && field.required) add('spaces', 'Enter only spaces', '   ', false);
  if (field.type === 'number') {
    const step = Number(field.step) > 0 ? Number(field.step) : 1;
    // Round the probe to avoid generating floating-point noise at a boundary.
    const shift = (value, delta) => Number((Number(value) + delta).toFixed(10));
    if (field.min !== '') {
      add('below-min', 'Go below the minimum', shift(field.min, -step), false);
      add('at-min', 'Use the minimum value', field.min, true);
    }
    if (field.max !== '') {
      add('above-max', 'Exceed the maximum', shift(field.max, step), false);
      add('at-max', 'Use the maximum value', field.max, true);
    }
    if (field.step !== 'any') add('off-step', 'Use extra decimal places', shift(field.min || 0, step / 2), false);
  }
  return { field, cases };
}
