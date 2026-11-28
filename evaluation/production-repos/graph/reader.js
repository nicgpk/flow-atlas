(() => {
  const { captures, images } = JSON.parse(document.querySelector('#report').textContent);
  const byId = id => document.getElementById(id);
  const viewport = byId('viewport'), scene = byId('scene'), wires = byId('wires');
  const make = (tag, text) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const svg = (tag, attrs) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [name, val] of Object.entries(attrs)) el.setAttribute(name, val);
    return el;
  };
  let flow, path, index, direction, factor = 1, minimum = .75, fitFactor = 1;
  const buttons = new Map(), routes = new Map();
  const localIndex = p => Math.max(0, p.frames.findIndex(f => f.id === p.focus));

  function renderEvidence() {
    const frame = path.frames[index], checks = frame.checks || [];
    byId('position').textContent = path.title + ' / State ' + (index + 1) + ' of ' + path.frames.length;
    byId('state-title').textContent = frame.title;
    const count = checks.filter(c => c.passed).length;
    byId('verdict').dataset.state = frame.status;
    byId('verdict').textContent = frame.status === 'unverified' ? 'Unverified' : frame.status === 'mismatch' ? 'Needs review' :
      checks.length ? 'Verified · ' + count + ' of ' + checks.length + (checks.length === 1 ? ' check' : ' checks') : 'Observed in browser';
    const evidence = byId('checks');
    evidence.replaceChildren();
    for (const [name, value] of Object.entries(frame.facts || {})) {
      const row = make('div'), result = make('dd', value || 'Empty');
      const failed = checks.find(c => c.label === name && !c.passed);
      if (failed) result.append(make('span', 'Expected ' + failed.expected));
      row.append(make('dt', name), result);
      evidence.append(row);
    }
    byId('reason').hidden = !frame.reason;
    byId('reason').textContent = frame.reason || '';
    const image = images[frame.image];
    byId('screen').hidden = !image;
    if (image) {
      byId('thumb').src = image;
      byId('thumb').alt = 'Captured screen for ' + frame.title;
    } else byId('thumb').removeAttribute('src');
    byId('previous').disabled = index === 0;
    byId('next').disabled = index + 1 === path.frames.length;
  }

  function highlight() {
    for (const [id, el] of routes) el.setAttribute('aria-pressed', String(id === path.id));
    for (const [key, el] of buttons) el.setAttribute('aria-pressed', String(key === path.nodes[index]));
    for (const el of wires.querySelectorAll('.edge')) {
      const on = flow.edges[Number(el.dataset.edge)].paths.includes(path.id);
      el.classList.toggle('on', on);
      el.setAttribute('marker-end', on ? 'url(#arrow-on)' : 'url(#arrow-off)');
    }
    renderEvidence();
  }

  function select(nextPath, nextIndex, reveal = false) {
    path = nextPath;
    index = nextIndex;
    highlight();
    if (reveal) {
      const node = buttons.get(path.nodes[index]);
      const box = node.getBoundingClientRect(), area = viewport.getBoundingClientRect();
      if (box.left < area.left || box.right > area.right) viewport.scrollLeft += box.left + box.width / 2 - area.left - area.width / 2;
      if (box.top < area.top || box.bottom > area.bottom) viewport.scrollTop += box.top + box.height / 2 - area.top - area.height / 2;
    }
  }

  function routeLine(points) {
    const point = p => p.x + ',' + p.y;
    if (points.length < 3) return 'M' + points.map(point).join(' L');
    let d = 'M' + point(points[0]);
    for (let i = 1; i < points.length - 1; i++) {
      const p = points[i], next = points[i + 1];
      d += ' Q' + point(p) + ' ' + point({x: (p.x + next.x) / 2, y: (p.y + next.y) / 2});
    }
    return d + ' L' + point(points.at(-1));
  }

  function paint() {
    const box = flow[direction];
    const defs = svg('defs', {});
    for (const [id, fill] of [['on', '#8de0dc'], ['off', '#84919a']]) {
      const m = svg('marker', {id: 'arrow-' + id, markerWidth: 8, markerHeight: 8, refX: 7, refY: 4,
        markerUnits: 'userSpaceOnUse', orient: 'auto'});
      m.append(svg('path', {d: 'M0,0 L7,4 L0,8 L2,4 Z', fill, class: 'edge-arrow'}));
      defs.append(m);
    }
    wires.replaceChildren(defs);
    wires.setAttribute('viewBox', '0 0 ' + box.width + ' ' + box.height);
    box.edges.forEach((points, i) => wires.append(svg('path', {d: routeLine(points), class: 'edge', 'data-edge': i})));
    byId('nodes').replaceChildren();
    buttons.clear();
    flow.nodes.forEach((state, i) => {
      const node = make('button'), role = make('small'), cue = make('i'), g = box.nodes[i];
      cue.className = 'cue ' + state.role.toLowerCase();
      cue.setAttribute('aria-hidden', 'true');
      role.append(cue, document.createTextNode(state.role));
      node.append(role, make('strong', state.title));
      node.className = 'node';
      node.setAttribute('aria-label', state.title + ', ' + state.role);
      Object.assign(node.style, {left: g.x + 'px', top: g.y + 'px', width: g.width + 'px', height: g.height + 'px'});
      node.onclick = () => {
        const track = path.nodes.includes(state.key) ? path : flow.paths.find(p => p.nodes.includes(state.key));
        select(track, track.nodes.indexOf(state.key));
      };
      node.onkeydown = event => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
        event.preventDefault();
        const track = path.nodes.includes(state.key) ? path : flow.paths.find(p => p.nodes.includes(state.key));
        const delta = ['ArrowLeft', 'ArrowUp'].includes(event.key) ? -1 : 1;
        const dest = Math.max(0, Math.min(track.frames.length - 1, track.nodes.indexOf(state.key) + delta));
        select(track, dest, true);
        buttons.get(track.nodes[dest]).focus({preventScroll: true});
      };
      byId('nodes').append(node);
      buttons.set(state.key, node);
    });
    highlight();
  }

  function size() {
    const width = viewport.clientWidth;
    const nextDirection = width < 610 ? 'narrow' : 'wide';
    if (direction !== nextDirection) { direction = nextDirection; paint(); }
    const box = flow[direction];
    const byWidth = (width - 28) / box.width;
    const padding = direction === 'wide' ? 64 : 20;
    const byHeight = (parseFloat(getComputedStyle(viewport).maxHeight) - padding - 4) / box.height;
    const initial = Math.min(1.15, Math.max(.83, byWidth));
    fitFactor = Math.min(initial, byWidth, byHeight) / initial;
    minimum = Math.min(.75, fitFactor);
    const scale = initial * factor;
    byId('sheet').style.width = Math.max(width, Math.ceil(box.width * scale + 22)) + 'px';
    byId('sheet').style.height = Math.ceil(box.height * scale + padding) + 'px';
    Object.assign(scene.style, {width: box.width + 'px', height: box.height + 'px', transform: 'translate(-50%, -50%) scale(' + scale + ')'});
    byId('out').disabled = factor <= minimum;
    byId('in').disabled = factor >= 1.75;
  }

  function openCapture(i) {
    flow = captures[i];
    path = flow.paths.find(p => p.id !== flow.main) || flow.paths[0];
    index = localIndex(path);
    byId('title').textContent = flow.title;
    byId('count').textContent = flow.paths.length + (flow.paths.length === 1 ? ' path' : ' paths') + ' / ' + flow.nodes.length + (flow.nodes.length === 1 ? ' state' : ' states');
    byId('routes').replaceChildren();
    routes.clear();
    for (const p of flow.paths) {
      const el = make('button', p.title);
      el.onclick = () => select(p, localIndex(p), true);
      routes.set(p.id, el);
      byId('routes').append(el);
    }
    factor = 1; direction = null;
    size();
    viewport.scrollTo(0, 0);
  }
  const selectBox = byId('capture');
  captures.forEach((item, i) => {
    const option = make('option', captures.filter(c => c.project === item.project).length > 1 ? item.project + ' · ' + item.title : item.project);
    option.value = i; selectBox.append(option);
  });
  selectBox.onchange = () => openCapture(Number(selectBox.value));
  byId('in').onclick = () => { factor = Math.min(1.75, factor + .25); size(); select(path, index, true); };
  byId('out').onclick = () => { factor = Math.max(minimum, factor - .25); size(); select(path, index, true); };
  byId('fit').onclick = () => { factor = fitFactor; size(); viewport.scrollTo(0, 0); };
  byId('previous').onclick = () => select(path, index - 1, true);
  byId('next').onclick = () => select(path, index + 1, true);
  byId('screen').onclick = () => {
    byId('caption').textContent = path.frames[index].title;
    byId('full').src = byId('thumb').src; byId('full').alt = byId('thumb').alt;
    byId('lightbox').showModal(); byId('close').focus();
  };
  byId('close').onclick = () => byId('lightbox').close();
  openCapture(0);
  new ResizeObserver(size).observe(viewport);
})();
