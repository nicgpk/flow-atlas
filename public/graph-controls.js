// The offline reader embeds this function alongside the precomputed graph.
export function mountFlowMap(map) {
  const plot = map.querySelector('.plot'), stage = map.querySelector('.graph-stage');
  const zoomOut = map.querySelector('[data-map-zoom="out"]');
  const zoomIn = map.querySelector('[data-map-zoom="in"]');
  let factor = 1, fitted = false, fitFactor = 1, minimum = .75;
  function size() {
    if (!plot.clientWidth) return;
    const style = getComputedStyle(stage);
    const width = parseFloat(style.getPropertyValue('--graph-width'));
    const height = parseFloat(style.getPropertyValue('--graph-height'));
    const availableWidth = (plot.clientWidth - 2) / width;
    const availableHeight = (parseFloat(getComputedStyle(plot).maxHeight) - 12) / height;
    const initial = Math.min(1.15, Math.max(.85, availableWidth));
    fitFactor = Math.min(initial, availableWidth, availableHeight) / initial;
    minimum = Math.min(.75, fitFactor);
    if (fitted) factor = fitFactor;
    stage.style.setProperty('--map-scale', initial * factor);
    zoomOut.disabled = factor <= minimum;
    zoomIn.disabled = factor >= 2;
  }
  function reveal() {
    const selected = map.querySelector('.node[aria-pressed=true], .node[aria-current=step]');
    if (!selected || !plot.clientWidth) return;
    const node = selected.getBoundingClientRect(), area = plot.getBoundingClientRect();
    if (node.left < area.left || node.right > area.right) plot.scrollLeft += (node.left + node.right - area.left - area.right) / 2;
    if (node.top < area.top || node.bottom > area.bottom) plot.scrollTop += (node.top + node.bottom - area.top - area.bottom) / 2;
  }
  function zoom(event) {
    const action = event.target.closest('[data-map-zoom]')?.dataset.mapZoom;
    if (!action) return;
    fitted = action === 'fit';
    if (!fitted) factor = Math.max(minimum, Math.min(2, factor + (action === 'in' ? .25 : -.25)));
    size();
    if (fitted) plot.scrollTo(0, 0);
    else reveal();
  }
  map.addEventListener('click', zoom);
  const observer = new ResizeObserver(() => { size(); reveal(); });
  observer.observe(plot);
  size();
  return {reveal, dispose() { observer.disconnect(); map.removeEventListener('click', zoom); }};
}
