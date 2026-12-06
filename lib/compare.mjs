const list = (values, key = 'id') => new Map((values || []).map(value => [value[key], value]));
const unique = (a, b) => new Set([...a, ...b]);

export function compareCaptures(before, after, options = {}) {
  if (!before) return [];
  const includeVisual = Boolean(options?.includeVisual);
  const changes = [];
  for (const flow of after.flows) {
    const previous = (before.flows || []).find(item => item.id === flow.id);
    const oldCases = list(previous?.scenarios);
    const newCases = list(flow.scenarios);
    for (const id of unique(oldCases.keys(), newCases.keys())) {
      const a = oldCases.get(id), b = newCases.get(id);
      const base = { flow: flow.id, scenario: id, title: (b || a).title };
      if (!a || !b) {
        changes.push({ ...base, label: b ? 'Scenario added' : 'Scenario removed', fields: [] });
        continue;
      }
      const oldFrames = list(a.frames), newFrames = list(b.frames);
      for (const key of unique(oldFrames.keys(), newFrames.keys())) {
        const left = oldFrames.get(key), right = newFrames.get(key);
        const current = right || left;
        const item = { ...base, frame: key, state: current.title, beforeImage: left?.image, afterImage: right?.image };
        if (!left || !right) {
          changes.push({ ...item, label: right ? 'Step added' : 'Step removed', fields: [] });
          continue;
        }
        const observation = (frame, frames) => ({ ...frame.facts, 'Check result': frame.status, Trigger: frame.trigger,
          'Previous state': frames[frames.indexOf(frame) - 1]?.id || 'Start' });
        const from = observation(left, a.frames), to = observation(right, b.frames);
        const fields = [...unique(Object.keys(from), Object.keys(to))].filter(k => (from[k] ?? '') !== (to[k] ?? ''))
          .map(k => ({ name: k, from: from[k] ?? '', to: to[k] ?? '' }));
        const visualChanged = Boolean(left.image && right.image && left.image !== right.image);
        if (fields.length) {
          changes.push(visualChanged ? { ...item, label: 'Behavior changed', fields, visualChanged: true }
            : { ...item, label: 'Behavior changed', fields });
        } else if (includeVisual && visualChanged) {
          changes.push({ ...item, label: 'Visual change', fields: [], visualChanged: true });
        }
      }
    }
  }
  return changes;
}
