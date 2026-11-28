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
export function sharedPrefix(main, path) {
  let length = 0;
  while (length < path.frames.length && path.frames[length].id === main.frames[length]?.id) length++;
  return length;
}
export function mainOrigin(main, path) {
  return main.frames[sharedPrefix(main, path) - 1] || main.frames.find(frame => frame.id === path.origin);
}
export function checkLabel(frame) {
  if (frame.status === 'unverified') return 'Unverified state';
  if (frame.checks?.length) return `Matched ${frame.checks.filter(check => check.passed).length} of ${frame.checks.length} checks`;
  return frame.status === 'mismatch' ? 'Needs review' : 'Observed in browser';
}
export function keyChange(previous, current) {
  if (!previous || !current || current.status === 'unverified' || previous.status === 'unverified') return null;
  const facts = current.facts || {}, prior = previous.facts || {};
  const keys = ['Action', ...(current.checks || []).map(check => check.label), ...Object.keys(facts)];
  const key = keys.find(name => name !== 'Feedback' && Object.hasOwn(facts, name) && Object.hasOwn(prior, name) && facts[name] !== prior[name]);
  return key ? { name: key === 'Action' ? 'Available action' : key, from: prior[key], to: facts[key] } : null;
}
export function changeStrip(change) {
  if (!change) return '';
  return `<div class="change-strip"><span>${escape(change.name)}</span><div><s aria-label="Before">${escape(change.from || 'Empty')}</s><span aria-hidden="true">→</span><strong aria-label="After">${escape(change.to || 'Empty')}</strong></div></div>`;
}

const cueLabels = {
  start: 'Starting step', progress: 'Intermediate step', alternate: 'Alternate path entry',
  finish: 'Verified finish', mismatch: 'Needs review', unverified: 'Unverified'
};

function stateCue(status, index, length, entersBranch) {
  if (status === 'mismatch') return 'mismatch';
  if (status !== 'verified') return 'unverified';
  if (index === length - 1) return 'finish';
  if (entersBranch) return 'alternate';
  return index === 0 ? 'start' : 'progress';
}

export function mapView(flow, path, frame) {
  const main = primaryPath(flow);
  const alternatives = flow.scenarios.filter(item => item !== main);
  const branch = path === main ? alternatives[0] : path;
  const prefix = branch ? sharedPrefix(main, branch) : 0;
  const origin = branch && mainOrigin(main, branch);
  const start = origin ? main.frames.indexOf(origin) + 1 : 0;
  let suffix = 0;
  while (branch && suffix < Math.min(main.frames.length, branch.frames.length) - prefix &&
    main.frames.at(-1 - suffix).id === branch.frames.at(-1 - suffix).id &&
    main.frames.at(-1 - suffix).status === 'verified' && branch.frames.at(-1 - suffix).status === 'verified') suffix++;

  const divergence = branch ? branch.frames.slice(prefix, branch.frames.length - suffix) : [];
  const join = Math.max(main.frames.length - suffix, start + divergence.length);
  const hasBranchRail = divergence.length > 0 || Boolean(origin && suffix && join > start);
  const column = i => suffix && i >= main.frames.length - suffix ? join + i - (main.frames.length - suffix) : i;
  const mainWidth = column(main.frames.length - 1) + 1;
  const count = Math.max(mainWidth, start + divergence.length);
  const node = (state, track, index, col, lane) => {
    const selected = track === path && state.id === frame.id;
    const title = escape(state.title);
    const cue = stateCue(track.frames[index].status, index, track.frames.length, lane === 2 && index === prefix);
    const label = cueLabels[cue];
    const note = cue === 'mismatch' || cue === 'unverified' ? label : '';
    return `<li class="vertex" style="--col:${col + 1};--lane:${lane}"${index > 0 ? ' data-incoming' : ''}>
      <button class="node" type="button" data-frame="${escape(state.id)}" data-track="${escape(track.id)}" aria-pressed="${selected}" title="${label}" aria-label="Inspect step ${index + 1}, ${title}, ${label}">
        <span class="state-mark" data-cue="${cue}" aria-hidden="true"></span><span>${title}${note ? `<small>${note}</small>` : ''}</span></button></li>`;
  };
  const mainNodes = main.frames.map((state, i) => {
    const inBranch = path !== main && (i < prefix || i >= main.frames.length - suffix);
    const track = inBranch ? path : main;
    return node(state, track, inBranch ? track.frames.findIndex(item => item.id === state.id) : i, column(i), 1);
  }).join('');
  const branchNodes = divergence.map((state, i) => node(state, branch, prefix + i, start + i, 2)).join('');
  const edge = (kind, col) => `<span aria-hidden="true" class="bend ${kind}" style="--col:${col + 1}"></span>`;
  const branchEnd = start + divergence.length;
  return `<section class="map" id="journey-map" aria-label="Flow map">
    <div class="path-head"><h2>Flow map</h2><span class="minor">Main path · ${main.frames.length} steps</span></div>
    <div class="plot"><div class="diagram" style="--columns:${count};--lanes:${hasBranchRail ? 2 : 1}">
      <span aria-hidden="true" class="rail main-rail" style="--start:1;--end:${mainWidth + 1}"></span>
      <ol class="lane" role="list" aria-label="Main path steps">${mainNodes}</ol>
      ${hasBranchRail ? `${origin ? edge('fork-bend', start - 1) : ''}
        <span aria-hidden="true" class="rail branch-rail" style="--start:${start + 1};--end:${(suffix ? join : branchEnd) + 1}"></span>
        ${suffix ? edge('join-bend', join) : ''}
        <ol class="lane branch-lane" role="list" aria-label="${escape(branch.title)} steps">${branchNodes}</ol>` : ''}
    </div></div>
    ${alternatives.length ? `<div class="fork-options"><span class="minor">${alternatives.length === 1 ? 'Alternate path' : 'Alternate paths'}</span>${alternatives.map(item =>
      `<button class="fork-choice" type="button" data-case="${escape(item.id)}" aria-pressed="${item === path}"><span aria-hidden="true">↳</span> ${escape(item.title)}</button>`).join('')}
      ${path !== main ? `<button type="button" class="text-button" data-case="${escape(main.id)}">Back to main path</button>` : ''}</div>` : ''}
    ${branch && (origin || suffix) ? `<p class="route-note">${origin ? 'Branches at ' + escape(origin.title) : ''}${origin && suffix ? ' · ' : ''}${suffix ? 'Rejoins at ' + escape(main.frames[main.frames.length - suffix].title) : ''}</p>` : ''}
  </section>`;
}
