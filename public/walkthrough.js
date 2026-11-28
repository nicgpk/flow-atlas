export const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);
export const safeImage = value => /^\/(?:evidence\/images|examples)\/[a-f0-9]{24}\.jpg$/.test(value || '') ? value : '';

export function primaryPath(flow) {
  return flow.scenarios.find(item => item.id === 'main') || flow.scenarios[0];
}
export function focusFrame(path) {
  return path.frames.find(frame => frame.id === path.focus) || path.frames[0];
}
export function questionFor(flow, path) {
  if (flow.id === 'activation' && path.id === 'edit-review') return 'What if the audience changes after review?';
  return path.question || path.title;
}
export function sharedPrefix(main, path) {
  let length = 0;
  while (length < path.frames.length && path.frames[length].id === main.frames[length]?.id) length++;
  return length;
}
export function branchLabel(main, path) {
  const start = sharedPrefix(main, path);
  const first = path.frames[start];
  if (first?.id === path.focus && path.kind !== 'Recorded') return first.trigger || path.title;
  return path.title;
}
export function mainOrigin(main, path) {
  return main.frames.find(frame => frame.id === path.origin);
}
export function checkLabel(frame) {
  if (frame.status === 'unverified') return 'Unverified state';
  if (frame.checks?.length) return `Matched ${frame.checks.filter(check => check.passed).length} of ${frame.checks.length} checks`;
  return frame.status === 'mismatch' ? 'Needs review' : 'Observed in browser';
}
export function keyChange(previous, current) {
  if (!previous || !current || current.status === 'unverified' || previous.status === 'unverified') return null;
  const facts = current.facts || {}, prior = previous.facts || {};
  const keys = ['Action', 'Stage', 'Invalid rate', 'Invalid fields', 'Total', 'Audience', 'Environment', 'Strategy', ...Object.keys(facts)];
  const key = keys.find(name => name !== 'Feedback' && Object.hasOwn(facts, name) && Object.hasOwn(prior, name) && facts[name] !== prior[name]);
  return key ? { name: key === 'Action' ? 'Available action' : key, from: prior[key], to: facts[key] } : null;
}
export function changeStrip(change) {
  if (!change) return '';
  return `<div class="change-strip"><span>${escape(change.name)}</span><div><s aria-label="Before">${escape(change.from || 'Empty')}</s><span aria-hidden="true">→</span><strong aria-label="After">${escape(change.to || 'Empty')}</strong></div></div>`;
}

export function mapView(flow, path, frame) {
  const main = primaryPath(flow), alternate = path !== main;
  const overlap = alternate ? sharedPrefix(main, path) : 0;
  const frameIndex = path.frames.indexOf(frame);
  const selectedOnMain = !alternate || frameIndex < overlap;
  const alternatives = flow.scenarios.filter(item => item !== main);
  const node = (state, track, index, on) => `<li class="vertex"><button type="button" class="node" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" aria-pressed="${on}" aria-label="Inspect state ${index + 1}, ${escape(state.title)}">
    <span class="node-index">[${String(index + 1).padStart(2,'0')}]</span>${escape(state.title)}</button>
    <span class="transition">${escape(state.trigger)}</span></li>`;
  const forkGroup = (origin, items) => {
    if (!items.length) return '';
    const column = origin ? main.frames.indexOf(origin) + 1 : 1;
    return `<div class="fork-group" style="grid-column:${column}/-1"><span class="fork-origin">${origin ? 'From ' + escape(origin.title) : 'Other paths'}</span><div class="fork-options">${items.map(item =>
      `<button class="fork-choice" data-case="${escape(item.id)}" aria-pressed="${item === path}"><span aria-hidden="true">↳</span> ${escape(branchLabel(main, item))}</button>`).join('')}</div></div>`;
  };
  const forks = main.frames.map(origin => forkGroup(origin, alternatives.filter(item => item.origin === origin.id))).join('') +
    forkGroup(null, alternatives.filter(item => !mainOrigin(main, item)));
  const last = path.frames.at(-1), rejoin = main.frames.find(item => item.id === last?.id);
  const returnLabel = alternate && rejoin && frameIndex >= 0 && last.status === 'verified' ? `Rejoins at ${escape(rejoin.title)}` : '';
  return `<section class="map" id="journey-map" tabindex="-1" aria-label="Journey map"><div class="path-head"><h3 class="map-title">Main path</h3>
    <span class="minor">${main.frames.length} states</span></div>
    <div class="plot"><div class="main-lane" style="--state-count:${main.frames.length}"><ol class="nodes" aria-label="Main path states">${main.frames.map((item, index) =>
      node(item, alternate && index < overlap ? path : main, index, selectedOnMain && item.id === frame.id)).join('')}</ol>
    ${forks ? `<div class="forks" aria-label="Alternate paths">${forks}</div>` : ''}</div></div>
    ${alternate ? `<div class="branch-track"><div class="path-head"><h3 class="branch-title">${escape(path.title)}</h3>
      <button class="text-button" data-case="${escape(main.id)}">Back to main path</button></div>
      <div class="plot"><ol class="nodes" aria-label="${escape(path.title)} states">${path.frames.slice(overlap).map((item, i) =>
        node(item, path, i + overlap, !selectedOnMain && item.id === frame.id)).join('')}</ol></div>
      ${returnLabel ? `<p class="return-path"><span aria-hidden="true">↰</span> ${returnLabel}</p>` : ''}</div>` : ''}
    </section>`;
}
