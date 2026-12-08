// Playwright evaluates this function in the page. The recorder uses it in the iframe too.
export function readFields(root, fields) {
  return Object.fromEntries(Object.entries(fields).map(([name, field]) => {
    const spec = field && typeof field === 'object' ? field : { selector: field };
    const node = root.querySelector(spec.selector);
    if (!node) {
      if (spec.required) throw Error('Missing observed control for ' + name);
      return [name, spec.property === 'visible' ? 'false' : ''];
    }
    if (spec.property === 'visible') {
      let visible;
      if (typeof node.checkVisibility === 'function') {
        visible = node.checkVisibility({ checkVisibilityCSS: true });
      } else {
        const style = node.ownerDocument?.defaultView?.getComputedStyle?.(node) ?? node.style;
        visible = !node.hidden && !node.closest?.('[hidden]') &&
          style?.display !== 'none' && style?.visibility !== 'hidden' && style?.visibility !== 'collapse';
      }
      return [name, String(Boolean(visible))];
    }
    const readsText = !spec.property || spec.property === 'textContent';
    const value = readsText
      ? (typeof node.innerText === 'string' && node.innerText.trim() ? node.innerText : node.textContent)
      : node[spec.property];
    const text = String(value ?? '');
    return [name, (readsText ? text.replace(/\s+/g, ' ') : text).trim()];
  }));
}
