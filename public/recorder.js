import * as observers from './observations.js';

function selectorFor(control, root) {
  const parts = [];
  for (let el = control; el && el !== root; el = el.parentElement) {
    const tag = el.localName;
    const siblings = [...el.parentElement.children].filter(node => node.localName === tag);
    parts.unshift(tag + ':nth-of-type(' + (siblings.indexOf(el) + 1) + ')');
  }
  return parts.join(' > ');
}
function isolate(root) {
  // Keep the original ancestor chain for styles and delegated event handlers.
  for (let el = root; el.parentElement && el !== root.ownerDocument.body; el = el.parentElement) {
    for (const sibling of el.parentElement.children) {
      if (sibling !== el) sibling.style.setProperty('display', 'none', 'important');
    }
    const parent = el.parentElement;
    for (const [k,v] of Object.entries({ padding:'4px', margin:'0', maxWidth:'none', minHeight:'0', width:'100%', display:'block', opacity:'1', transform:'none' })) {
      parent.style[k] = v;
    }
  }
  root.ownerDocument.defaultView.scrollTo(0,0);
}
function suggestion(before, after, label) {
  if ((after['Invalid rate'] === 'true' && before['Invalid rate'] !== 'true') ||
      (after['Invalid fields'] && after['Invalid fields'] !== 'None' && after['Invalid fields'] !== before['Invalid fields'])) return 'Validation message appears';
  if (before.Action !== after.Action && after.Action) return after.Action + ' becomes available';
  if (before.Audience !== after.Audience && after.Audience) return 'Audience changed to ' + after.Audience;
  if (before.Total !== after.Total && after.Total) return 'Total changes to ' + after.Total;
  if (before.Stage !== after.Stage && after.Stage) return after.Stage;
  return label;
}
export function openRecorder(flow, saved) {
  const dialog = document.createElement('dialog');
  dialog.className = 'recorder'; dialog.setAttribute('aria-labelledby', 'record-heading');
  dialog.innerHTML = `<div class="dialog-head"><strong id="record-heading">Record a walkthrough</strong><button type="button" data-close aria-label="Close recorder">×</button></div>
    <div class="record-layout"><iframe title="Interactive portfolio demo"></iframe><form class="record-controls">
    <p>Use the demo as you normally would. A change to the screen suggests a checkpoint.</p>
    <strong>Walkthrough states</strong><small>Keep and rename the moments someone should see.</small>
    <ol class="record-steps" aria-label="Recorded states"></ol>
    <button class="text-button" type="button" data-mark disabled>Add checkpoint now</button>
    <p class="record-status" role="status">Opening the portfolio demo…</p>
    <label>Walkthrough name <small>(optional)</small><input name="scenario" maxlength="90"></label>
    <button class="button primary" type="submit" disabled>Save &amp; verify</button></form></div>`;
  document.body.append(dialog); dialog.showModal();
  const iframe = dialog.querySelector('iframe'), form = dialog.querySelector('form');
  iframe.style.visibility = 'hidden';
  const mark = dialog.querySelector('[data-mark]'), submit = form.querySelector('[type=submit]');
  const info = dialog.querySelector('.record-status'), list = dialog.querySelector('ol');
  const steps = [], pending = [];
  let surface, busy = false, timer;
  const read = observers[flow.id];
  const defaultName = flow.title + ' walkthrough';
  form.elements.scenario.placeholder = defaultName;
  function update() {
    const count = steps.filter(step => step.keep).length;
    mark.disabled = !pending.length || busy;
    submit.disabled = busy || !surface || (!pending.length && count < 2);
    info.textContent = pending.length ? 'Recording your actions…' : count > 1 ? `${count} states selected for this walkthrough.` : 'Ready. Try an action in the demo.';
  }
  function addStep(state) {
    state.keep = true; steps.push(state);
    const row = document.createElement('li');
    if (steps.length === 1) { row.textContent = state.title; row.className = 'starting'; }
    else {
      const number = steps.length;
      const keep = document.createElement('input');
      keep.type = 'checkbox'; keep.checked = true; keep.setAttribute('aria-label', 'Include checkpoint ' + number);
      const name = document.createElement('input');
      name.type = 'text'; name.maxLength = 90; name.value = state.title; name.placeholder = state.title;
      name.setAttribute('aria-label', 'Name for checkpoint ' + number);
      keep.onchange = () => { state.keep = keep.checked; name.disabled = !keep.checked; update(); };
      name.oninput = () => { state.title = name.value.trim() || name.placeholder; };
      row.append(keep, name);
    }
    list.append(row); update();
  }
  function captureStep(force = false) {
    clearTimeout(timer);
    if (!surface || !pending.length) return;
    const expected = read(surface), previous = steps.at(-1).expected;
    const changed = Object.keys(expected).some(key => expected[key] !== previous[key]);
    if (!changed && !force) { update(); return; }
    const last = pending.findLast(action => action.kind !== 'blur') || pending.at(-1);
    const trigger = pending.map(a => a.label).join(' → ').slice(0,240);
    const actions = pending.splice(0).map(({label, ...action}) => action);
    addStep({ title:suggestion(previous, expected, last.label).slice(0,90), trigger, actions, expected });
  }
  mark.onclick = () => captureStep(true);
  function record(event) {
    const control = event.target.closest('button,input,select,textarea,summary,[role=button]');
    if (!event.isTrusted || busy || !control || !surface.contains(control)) return;
    const selector = selectorFor(control,surface);
    const label = (control.getAttribute('aria-label') || control.name || control.textContent.trim() || control.id || 'control').slice(0,75);
    let action;
    if (event.type === 'click' && !control.matches('input,select,textarea')) action = { kind:'click', label };
    else if (event.type === 'focusout' && control.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]),textarea')) action = { kind:'blur', label:'Leave ' + label };
    else if (event.type === 'keydown' && event.key === 'Enter' && control.matches('input:not([type=checkbox]):not([type=range])')) action = { kind:'enter', label:'Press Enter' };
    else if (event.type === 'change' && control.matches('[type=checkbox],[type=radio]')) action = { kind:'check', value:control.checked, label:'Toggle ' + label };
    else if (event.type === 'change' && control.matches('select')) action = { kind:'select', value:control.value, label:'Select ' + control.value };
    else if (event.type === 'input' && control.matches('textarea,input:not([type=checkbox]):not([type=radio])')) {
      action = { kind:control.type === 'range' ? 'range' : 'fill', value:control.value, label:'Edit ' + label };
    }
    if (!action) return;
    if (pending.at(-1)?.selector === selector && pending.at(-1)?.kind === action.kind && ['fill','range'].includes(action.kind)) pending.pop();
    pending.push({selector,...action}); update();
    clearTimeout(timer);
    timer = setTimeout(captureStep, ['range','fill'].includes(action.kind) ? 430 : 0);
  }
  iframe.addEventListener('load', async () => {
    try {
      const doc = iframe.contentDocument;
      const deadline = Date.now() + 8000;
      while (dialog.open && !doc.querySelector(flow.surface.root)?.querySelector(flow.surface.ready) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve,70));
      }
      if (!dialog.open) return;
      surface = doc.querySelector(flow.surface.root);
      if (!surface?.querySelector(flow.surface.ready)) throw Error('The portfolio demo could not be opened.');
      isolate(surface);
      addStep({ title:'Starting state', trigger:'Open demo', actions:[], expected:read(surface) });
      for (const event of ['click','change','input','keydown','focusout']) surface.addEventListener(event, record, true);
      iframe.style.visibility = 'visible'; update();
    } catch (e) { surface = null; info.textContent = e.message; }
  }, { once:true });
  iframe.src = '/portfolio/' + flow.path;
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !surface) return;
    captureStep();
    if (pending.length && steps.length === 1) captureStep(true);
    const kept = [], actions = [];
    for (const { keep, title, trigger, actions:recorded, expected } of steps) {
      actions.push(...recorded);
      if (keep) kept.push({title, trigger, actions:actions.splice(0), expected});
    }
    if (kept.length < 2) { info.textContent = 'Select at least one checkpoint after the starting state.'; return; }
    if (kept.length > 25 || kept.some(step => step.actions.length > 60)) {
      info.textContent = 'Choose up to 25 states, with up to 60 actions between selected states.'; return;
    }
    busy = true; update(); info.textContent = 'Saving the walkthrough…';
    try {
      const response = await fetch('/api/recordings?flow=' + encodeURIComponent(flow.id), { method:'POST',
        headers:{ 'content-type':'application/json','x-flow-atlas':'capture' },
        body: JSON.stringify({ title:form.elements.scenario.value.trim() || defaultName, steps:kept }) });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Could not save the walkthrough.');
      dialog.close(); saved(result.scenario, 'state-' + (kept.length-1));
    } catch (e) { busy = false; update(); info.textContent = e.message; }
  };
  dialog.querySelector('[data-close]').onclick = () => dialog.close();
  dialog.addEventListener('close', () => { clearTimeout(timer); dialog.remove(); }, { once:true });
}
