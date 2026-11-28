// Playwright evaluates this function in the page. The recorder uses it in the iframe too.
export function readFields(root, fields) {
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => {
    const node = root.querySelector(typeof field === 'string' ? field : field.selector);
    if (!node) throw Error('Missing observed control for ' + name);
    const value = field.property ? node[field.property] : node.textContent;
    return [name, String(value ?? '').trim()];
  }));
}
