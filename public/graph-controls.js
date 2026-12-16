// The offline reader embeds this function alongside the precomputed graph.
export function mountFlowMap(map) {
  const plot = map.querySelector('.plot'), stage = map.querySelector('.graph-stage');
  const zoomOut = map.querySelector('[data-map-zoom="out"]');
  const zoomIn = map.querySelector('[data-map-zoom="in"]');
  const zoomPct = map.querySelector('[data-zoom-pct]');
  const resetBtn = map.querySelector('[data-map-reset]');
  const helpBtn = map.querySelector('[data-zoom-help]');
  const helpPop = map.querySelector('[data-zoom-help-pop]');
  const pathMenuBtn = map.querySelector('[data-path-menu-toggle]');
  const pathMenuPop = map.querySelector('[data-path-menu-pop]');
  const pathSearch = map.querySelector('[data-path-search]');
  const pathMatchCount = map.querySelector('[data-path-match-count]');
  const pathEmpty = map.querySelector('[data-path-empty]');
  let factor = 1, fitted = false, fitFactor = 1, minimum = .45, maximum = 2.6, currentScale = 1, initialScale = 1;
  let panX = 0, panY = 0, spaceDown = false, pan = null, drag = null;
  const maxScale = 3.0;

  // Store original node positions & edge geometry across all layout modes so "Reset" restores exact Dagre layout
  const vertices = [...map.querySelectorAll('.vertex[data-node-idx]')];
  const originals = new Map();
  for (const el of vertices) {
    originals.set(el.dataset.nodeIdx, {
      x: parseFloat(el.style.getPropertyValue('--x')),
      y: parseFloat(el.style.getPropertyValue('--y')),
      nx: parseFloat(el.style.getPropertyValue('--n-x')),
      ny: parseFloat(el.style.getPropertyValue('--n-y')),
      cx: parseFloat(el.style.getPropertyValue('--c-x')),
      cy: parseFloat(el.style.getPropertyValue('--c-y'))
    });
  }
  const originalPaths = [...map.querySelectorAll('.route-edge')].map(el => [el, el.getAttribute('d')]);
  const originalPorts = [...map.querySelectorAll('.port')].map(el => [el, el.getAttribute('cx'), el.getAttribute('cy')]);
  const originalPills = [...map.querySelectorAll('.edge-pill')].map(el => [el, el.style.left, el.style.top]);

  map.classList.add('is-pannable');

  function activeLayoutMode() {
    const w = plot.clientWidth;
    if (w <= 310) return { prefix: 'c-', vertical: true, wiresSel: '.wires-compact' };
    if (w <= 760) return { prefix: 'n-', vertical: true, wiresSel: '.wires-narrow' };
    return { prefix: '', vertical: false, wiresSel: '.wires-wide' };
  }

  function readBox(el, prefix) {
    return {
      x: parseFloat(el.style.getPropertyValue('--' + prefix + 'x')),
      y: parseFloat(el.style.getPropertyValue('--' + prefix + 'y')),
      width: parseFloat(el.style.getPropertyValue('--' + prefix + 'width')),
      height: parseFloat(el.style.getPropertyValue('--' + prefix + 'height'))
    };
  }

  function computeEdge(from, to, vertical) {
    const r = n => Math.round(n * 10) / 10;
    const cubic = (p0, p1, p2, p3) => ({
      d: `M${r(p0.x)},${r(p0.y)} C${r(p1.x)},${r(p1.y)} ${r(p2.x)},${r(p2.y)} ${r(p3.x)},${r(p3.y)}`,
      mid: {
        x: r(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
        y: r(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y)
      },
      start: p0
    });
    if (vertical) {
      const p0 = { x: from.x, y: from.y + from.height / 2 };
      const p3 = { x: to.x, y: to.y - to.height / 2 };
      const midY = (p0.y + p3.y) / 2;
      return cubic(p0, { x: p0.x, y: midY }, { x: p3.x, y: midY }, p3);
    }
    const dy = to.y - from.y, dx = to.x - from.x;
    if (Math.abs(dy) < 24 && dx > 0) {
      const p0 = { x: from.x + from.width / 2, y: from.y };
      const p3 = { x: to.x - to.width / 2, y: to.y };
      return {
        d: `M${r(p0.x)},${r(p0.y)} L${r(p3.x)},${r(p3.y)}`,
        mid: { x: r((p0.x + p3.x) / 2), y: r((p0.y + p3.y) / 2) - 14 },
        start: p0
      };
    }
    // Deep downward branch elbow (when target center is clearly below source bottom)
    if (to.y > from.y + from.height / 2 + 16) {
      const x1 = from.x, y1 = from.y + from.height / 2;
      const x2 = to.x - to.width / 2, y2 = to.y;
      if (x2 > x1 + 14) {
        const res = cubic({ x: x1, y: y1 }, { x: x1, y: y2 }, { x: x1 + (x2 - x1) * 0.18, y: y2 }, { x: x2, y: y2 });
        res.mid = { x: r(x1), y: r(y1 + (y2 - y1) * 0.56) };
        return res;
      }
      const topEnd = { x: to.x, y: to.y - to.height / 2 };
      const midY = (y1 + topEnd.y) / 2;
      return cubic({ x: x1, y: y1 }, { x: x1, y: midY }, { x: topEnd.x, y: midY }, topEnd);
    }
    // Deep upward rejoin elbow (when source center is clearly below target bottom)
    if (from.y > to.y + to.height / 2 + 16) {
      const x1 = from.x + from.width / 2, y1 = from.y;
      const x2 = to.x, y2 = to.y + to.height / 2;
      if (x2 > x1 + 14) {
        const res = cubic({ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y1 - (y1 - y2) * 0.18 }, { x: x2, y: y2 });
        res.mid = { x: r(x2), y: r(y2 + (y1 - y2) * 0.56) };
        return res;
      }
      const botStart = { x: from.x, y: from.y - from.height / 2 };
      const midY = (botStart.y + y2) / 2;
      return cubic(botStart, { x: botStart.x, y: midY }, { x: x2, y: midY }, { x: x2, y: y2 });
    }
    // Target dragged left of source: route from left edge to right edge
    if (dx < -(from.width / 2 + to.width / 2)) {
      const p0 = { x: from.x - from.width / 2, y: from.y };
      const p3 = { x: to.x + to.width / 2, y: to.y };
      const midX = (p0.x + p3.x) / 2;
      return cubic(p0, { x: midX, y: p0.y }, { x: midX, y: p3.y }, p3);
    }
    const p0 = { x: from.x + from.width / 2, y: from.y };
    const p3 = { x: to.x - to.width / 2, y: to.y };
    const midX = (p0.x + p3.x) / 2;
    return cubic(p0, { x: midX, y: p0.y }, { x: midX, y: p3.y }, p3);
  }

  function updateConnectedEdges(idx) {
    const mode = activeLayoutMode();
    const wires = map.querySelector(mode.wiresSel);
    if (!wires) return;
    const paths = idx === null
      ? wires.querySelectorAll('.route-edge')
      : wires.querySelectorAll(`.route-edge[data-from="${idx}"], .route-edge[data-to="${idx}"]`);
    for (const path of paths) {
      const fromIdx = path.dataset.from, toIdx = path.dataset.to;
      const fromEl = map.querySelector(`.vertex[data-node-idx="${fromIdx}"]`);
      const toEl = map.querySelector(`.vertex[data-node-idx="${toIdx}"]`);
      if (!fromEl || !toEl) continue;
      const geom = computeEdge(readBox(fromEl, mode.prefix), readBox(toEl, mode.prefix), mode.vertical);
      path.setAttribute('d', geom.d);
      const port = wires.querySelector(`.port[data-from="${fromIdx}"][data-to="${toIdx}"]`);
      if (port && geom.start) {
        port.setAttribute('cx', geom.start.x);
        port.setAttribute('cy', geom.start.y);
      }
      if (!mode.vertical) {
        const pill = map.querySelector(`.edge-pill[data-from="${fromIdx}"][data-to="${toIdx}"]`);
        if (pill) {
          pill.style.left = geom.mid.x + 'px';
          pill.style.top = geom.mid.y + 'px';
        }
      }
    }
  }

  function resetNodes() {
    for (const el of vertices) {
      const orig = originals.get(el.dataset.nodeIdx);
      if (!orig) continue;
      el.style.setProperty('--x', orig.x + 'px');
      el.style.setProperty('--y', orig.y + 'px');
      el.style.setProperty('--n-x', orig.nx + 'px');
      el.style.setProperty('--n-y', orig.ny + 'px');
      el.style.setProperty('--c-x', orig.cx + 'px');
      el.style.setProperty('--c-y', orig.cy + 'px');
    }
    for (const [el, d] of originalPaths) if (d !== null) el.setAttribute('d', d);
    for (const [el, cx, cy] of originalPorts) {
      if (cx !== null) el.setAttribute('cx', cx);
      if (cy !== null) el.setAttribute('cy', cy);
    }
    for (const [el, left, top] of originalPills) {
      el.style.left = left;
      el.style.top = top;
    }
    if (resetBtn) resetBtn.hidden = true;
  }

  function applyPan() {
    stage.style.setProperty('--pan-x', Math.round(panX) + 'px');
    stage.style.setProperty('--pan-y', Math.round(panY) + 'px');
    plot.style.backgroundPosition = `${Math.round(panX)}px ${Math.round(panY)}px`;
  }

  function size(anchor) {
    if (!plot.clientWidth) return;
    const prevScale = currentScale;
    let u = 0, v = 0;
    if (anchor && prevScale > 0) {
      const sRect = stage.getBoundingClientRect();
      u = (anchor.clientX - sRect.left) / prevScale;
      v = (anchor.clientY - sRect.top) / prevScale;
    }
    const style = getComputedStyle(stage);
    const width = parseFloat(style.getPropertyValue('--graph-width'));
    const height = parseFloat(style.getPropertyValue('--graph-height'));
    const plotStyle = getComputedStyle(plot);
    const padX = (parseFloat(plotStyle.paddingLeft) || 0) + (parseFloat(plotStyle.paddingRight) || 0);
    const padY = (parseFloat(plotStyle.paddingTop) || 0) + (parseFloat(plotStyle.paddingBottom) || 0);
    const maxH = parseFloat(plotStyle.maxHeight);
    const boxHeight = plot.clientHeight > 40 ? plot.clientHeight - padY : (Number.isFinite(maxH) ? maxH - padY : 480);
    const availableWidth = Math.max(120, plot.clientWidth - padX - 8) / width;
    const availableHeight = Math.max(120, boxHeight - 8) / height;
    const mode = activeLayoutMode();
    const isAtlas = map.classList.contains('map-atlas');
    if (isAtlas) {
      initialScale = Math.min(1, Math.max(.08, Math.min(availableWidth, availableHeight)));
    } else if (mode.vertical) {
      initialScale = Math.min(1, Math.max(.74, availableWidth * .94));
    } else {
      initialScale = Math.min(1.08, Math.max(.38, Math.min(availableWidth, availableHeight * 1.12)));
    }
    const fitScale = Math.min(initialScale, availableWidth, availableHeight);
    fitFactor = fitScale / initialScale;
    const minScale = Math.min(fitScale, isAtlas ? .06 : .35);
    minimum = Math.min(fitFactor, minScale / (initialScale || 1));
    maximum = Math.max(2.6, maxScale / (initialScale || 1));
    if (fitted) {
      factor = fitFactor;
      panX = 0;
      panY = 0;
    }
    factor = Math.max(minimum, Math.min(maximum, factor));
    currentScale = initialScale * factor;
    stage.style.setProperty('--map-scale', currentScale);
    applyPan();
    if (zoomPct) zoomPct.textContent = Math.round(currentScale * 100) + '%';
    if (zoomOut) zoomOut.disabled = factor <= minimum + 0.001;
    if (zoomIn) zoomIn.disabled = factor >= maximum - 0.001;

    if (anchor && prevScale > 0) {
      const afterRect = stage.getBoundingClientRect();
      panX += anchor.clientX - (afterRect.left + u * currentScale);
      panY += anchor.clientY - (afterRect.top + v * currentScale);
      applyPan();
    }
  }

  function reveal() {
    const selected = map.querySelector('.node[aria-pressed=true], .node[aria-current=step]');
    if (!selected || !plot.clientWidth) return;
    const node = selected.getBoundingClientRect(), area = plot.getBoundingClientRect();
    const topBar = map.querySelector('.fork-options');
    const marginX = 24, marginTop = Math.max(58, (topBar ? topBar.offsetHeight + 24 : 58)), marginBottom = 76;
    let dx = 0, dy = 0;
    if (node.left < area.left + marginX) dx = (area.left + marginX) - node.left;
    else if (node.right > area.right - marginX) dx = (area.right - marginX) - node.right;
    if (node.top < area.top + marginTop) dy = (area.top + marginTop) - node.top;
    else if (node.bottom > area.bottom - marginBottom) dy = (area.bottom - marginBottom) - node.bottom;
    if (dx || dy) {
      panX += dx;
      panY += dy;
      applyPan();
    }
  }

  function zoomBy(delta, anchor) {
    fitted = false;
    const ratio = delta >= 0 ? (1 + delta) : 1 / (1 - delta);
    factor = Math.max(minimum, Math.min(maximum, factor * ratio));
    let zoomAnchor = anchor;
    if (!zoomAnchor && plot.clientWidth) {
      const rect = plot.getBoundingClientRect();
      zoomAnchor = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    }
    size(zoomAnchor);
    if (!anchor) reveal();
  }

  function fitView() {
    fitted = true;
    panX = 0;
    panY = 0;
    size();
  }

  function actualSize() {
    fitted = false;
    factor = Math.max(minimum, Math.min(maximum, 1 / (initialScale || 1)));
    panX = 0;
    panY = 0;
    size();
    reveal();
  }

  function filterPathMenu(query = '') {
    if (!pathMenuPop) return;
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const items = [...pathMenuPop.querySelectorAll('[data-path-item]')];
    let shown = 0;
    for (const item of items) {
      const hay = item.dataset.searchText || item.textContent.toLowerCase();
      const match = !terms.length || terms.every(t => hay.includes(t));
      item.hidden = !match;
      if (match) shown++;
    }
    for (const group of pathMenuPop.querySelectorAll('[data-path-group]')) {
      group.hidden = !group.querySelector('[data-path-item]:not([hidden])');
    }
    if (pathMatchCount) pathMatchCount.textContent = `${shown}/${items.length}`;
    if (pathEmpty) pathEmpty.hidden = shown > 0;
  }

  function setPathMenuOpen(open, restoreFocus = false) {
    if (!pathMenuPop || !pathMenuBtn) return;
    pathMenuPop.hidden = !open;
    pathMenuBtn.setAttribute('aria-expanded', String(open));
    if (open) {
      if (pathSearch) {
        pathSearch.value = '';
        filterPathMenu('');
        pathSearch.focus({ preventScroll: true });
      }
      const activeItem = pathMenuPop.querySelector('[aria-pressed="true"], [aria-current="true"]');
      activeItem?.scrollIntoView?.({ block: 'nearest' });
    } else if (restoreFocus) {
      pathMenuBtn.focus({ preventScroll: true });
    }
  }

  function onMapClick(event) {
    if (event.target.closest('[data-path-menu-toggle]')) {
      setPathMenuOpen(Boolean(pathMenuPop?.hidden));
      return;
    }
    if (event.target.closest('[data-path-item]')) {
      setPathMenuOpen(false);
    } else if (pathMenuPop && !pathMenuPop.hidden && !event.target.closest('[data-path-menu-pop]')) {
      setPathMenuOpen(false);
    }
    if (event.target.closest('[data-map-reset]')) {
      resetNodes();
      fitView();
      return;
    }
    if (event.target.closest('[data-zoom-help]')) {
      if (helpPop && helpBtn) {
        helpPop.hidden = !helpPop.hidden;
        helpBtn.setAttribute('aria-expanded', String(!helpPop.hidden));
      }
      return;
    }
    if (helpPop && !helpPop.hidden && !event.target.closest('[data-zoom-help-pop]')) {
      helpPop.hidden = true;
      helpBtn?.setAttribute('aria-expanded', 'false');
    }
    const action = event.target.closest('[data-map-zoom]')?.dataset.mapZoom;
    if (!action) return;
    if (action === 'fit') fitView();
    else if (action === 'actual') actualSize();
    else zoomBy(action === 'in' ? .25 : -.25);
  }

  // Drag individual node cards (with live connector re-routing) OR pan canvas
  function onDown(event) {
    const isMiddle = event.button === 1;
    const isPrimary = event.button === 0;
    if (!isMiddle && !isPrimary) return;

    // Primary drag on a node card (when not holding Space) moves the card
    const nodeBtn = isPrimary && !spaceDown && !map.classList.contains('map-atlas') ? event.target.closest('.node') : null;
    if (nodeBtn) {
      const vertex = nodeBtn.closest('.vertex[data-node-idx]');
      if (vertex) {
        const mode = activeLayoutMode();
        const box = readBox(vertex, mode.prefix);
        drag = {
          id: event.pointerId,
          vertex,
          idx: vertex.dataset.nodeIdx,
          prefix: mode.prefix,
          startClientX: event.clientX,
          startClientY: event.clientY,
          startX: box.x,
          startY: box.y,
          moved: false
        };
        return;
      }
    }

    if (!isMiddle && !spaceDown && event.target.closest('button, a, input, select, .fork-options, .path-menu-pop, .canvas-float-tr, .canvas-float-bl')) return;
    if (isMiddle || spaceDown) event.preventDefault();
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: panX, startY: panY, moved: false };
    plot.classList.add('is-panning');
    plot.setPointerCapture?.(event.pointerId);
  }
  function onMove(event) {
    if (drag && event.pointerId === drag.id) {
      const dx = event.clientX - drag.startClientX;
      const dy = event.clientY - drag.startClientY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        drag.moved = true;
        clearTrace();
        drag.vertex.classList.add('is-dragging');
        plot.classList.add('is-dragging-node');
        plot.setPointerCapture?.(event.pointerId);
      }
      let nextX = drag.startX + dx / (currentScale || 1);
      let nextY = drag.startY + dy / (currentScale || 1);
      if (event.shiftKey) {
        nextX = Math.round(nextX / 20) * 20;
        nextY = Math.round(nextY / 20) * 20;
      }
      drag.vertex.style.setProperty('--' + drag.prefix + 'x', Math.round(nextX) + 'px');
      drag.vertex.style.setProperty('--' + drag.prefix + 'y', Math.round(nextY) + 'px');
      updateConnectedEdges(drag.idx);
      if (resetBtn) resetBtn.hidden = false;
      return;
    }
    if (!pan || event.pointerId !== pan.id) return;
    const dx = event.clientX - pan.x, dy = event.clientY - pan.y;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) pan.moved = true;
    panX = pan.startX + dx;
    panY = pan.startY + dy;
    applyPan();
  }
  function onUp(event) {
    if (drag && event.pointerId === drag.id) {
      const wasMoved = drag.moved;
      drag.vertex.classList.remove('is-dragging');
      plot.classList.remove('is-dragging-node');
      drag = null;
      if (wasMoved) {
        const swallow = e => { e.preventDefault(); e.stopPropagation(); };
        plot.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => plot.removeEventListener('click', swallow, { capture: true }), 80);
      }
      return;
    }
    if (!pan || event.pointerId !== pan.id) return;
    const wasMoved = pan.moved;
    pan = null;
    plot.classList.remove('is-panning');
    if (wasMoved && spaceDown) {
      const swallow = e => { e.preventDefault(); e.stopPropagation(); };
      plot.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => plot.removeEventListener('click', swallow, { capture: true }), 80);
    }
  }

  // Trackpad pinch / Ctrl+wheel zooms to cursor; regular wheel pans smoothly
  function onWheel(event) {
    if (event.target.closest('.path-menu-pop, .zoom-help-pop')) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      zoomBy(event.deltaY < 0 ? .18 : -.18, { clientX: event.clientX, clientY: event.clientY });
      return;
    }
    if (event.shiftKey || Math.abs(event.deltaX) > 0 || plot.clientWidth > 760) {
      event.preventDefault();
      panX -= event.deltaX;
      panY -= event.deltaY;
      applyPan();
    }
  }
  function onDblClick(event) {
    if (event.target.closest('button, a, input, select')) return;
    fitView();
  }
  function onDragStart(event) {
    if (event.target.closest('.node')) event.preventDefault();
  }

  // Keyboard shortcuts for zoom & pan (ignored while typing in form controls or open dialogs)
  function isEditable(el) {
    if (!el) return false;
    if (el.closest('dialog[open]')) return true;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }
  function onKeyDown(event) {
    if (map.closest('[hidden]') || !map.isConnected) return;
    if (event.key === 'Escape' && pathMenuPop && !pathMenuPop.hidden) {
      event.preventDefault();
      setPathMenuOpen(false, true);
      return;
    }
    if (pathMenuPop && !pathMenuPop.hidden && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      const visible = [...pathMenuPop.querySelectorAll('[data-path-item]:not([hidden])')];
      if (visible.length) {
        event.preventDefault();
        const currentIdx = visible.indexOf(document.activeElement);
        const nextIdx = currentIdx < 0
          ? (event.key === 'ArrowDown' ? 0 : visible.length - 1)
          : (currentIdx + (event.key === 'ArrowDown' ? 1 : -1) + visible.length) % visible.length;
        visible[nextIdx].focus();
      }
      return;
    }
    if (isEditable(event.target)) return;
    if (event.code === 'Space' && !event.repeat && !event.target.closest('button, a')) {
      event.preventDefault();
      spaceDown = true;
      plot.classList.add('space-pan');
      return;
    }
    const mod = event.ctrlKey || event.metaKey;
    if ((event.key === '+' || event.key === '=') && !event.altKey) {
      event.preventDefault();
      zoomBy(.25);
      return;
    }
    if ((event.key === '-' || event.key === '_') && !event.altKey) {
      event.preventDefault();
      zoomBy(-.25);
      return;
    }
    if (event.key === '0' && !event.altKey) {
      event.preventDefault();
      fitView();
      return;
    }
    if ((event.key === '1' || event.key === '!' || event.code === 'Digit1') && !mod && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey) fitView();
      else actualSize();
      return;
    }
    if (event.shiftKey && !mod && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const step = 72;
      if (event.key === 'ArrowLeft') panX += step;
      if (event.key === 'ArrowRight') panX -= step;
      if (event.key === 'ArrowUp') panY += step;
      if (event.key === 'ArrowDown') panY -= step;
      applyPan();
    }
  }
  function onKeyUp(event) {
    if (event.code === 'Space' && spaceDown) {
      spaceDown = false;
      plot.classList.remove('space-pan');
    }
  }
  function onBlur() {
    spaceDown = false;
    plot.classList.remove('space-pan', 'is-panning', 'is-dragging-node');
    if (drag) drag.vertex.classList.remove('is-dragging');
    pan = null;
    drag = null;
  }

  // Hover path-tracing across nodes, connectors, ports, and edge pills
  let tracedTrack = null;
  function clearTrace() {
    if (!tracedTrack) return;
    tracedTrack = null;
    map.classList.remove('has-trace');
    for (const el of map.querySelectorAll('.is-traced')) el.classList.remove('is-traced');
  }
  function setTrace(trackId) {
    if (!trackId || trackId === tracedTrack) return;
    clearTrace();
    tracedTrack = trackId;
    const encoded = encodeURIComponent(trackId);
    map.classList.add('has-trace');
    for (const el of map.querySelectorAll('[data-tracks]')) {
      const list = (el.dataset.tracks || '').split(' ');
      if (list.includes(encoded) || list.includes(trackId)) el.classList.add('is-traced');
    }
  }
  function onPointerOver(event) {
    if (pan || drag?.moved) return;
    const target = event.target.closest('.node, .edge-pill');
    if (!target) return;
    const firstEncoded = (target.dataset.tracks || '').split(' ')[0];
    const encodedTrack = firstEncoded ? decodeURIComponent(firstEncoded) : '';
    const trackId = map.classList.contains('map-atlas')
      ? (encodedTrack || target.dataset.track || '')
      : (target.dataset.track || encodedTrack);
    if (trackId) setTrace(trackId);
  }
  function onPointerOut(event) {
    const from = event.target.closest('.node, .edge-pill');
    if (!from) return;
    if (event.relatedTarget && from.contains(event.relatedTarget)) return;
    clearTrace();
  }

  function onDocClick(event) {
    if (pathMenuPop && !pathMenuPop.hidden && !map.contains(event.target)) setPathMenuOpen(false);
    if (helpPop && !helpPop.hidden && !map.contains(event.target)) {
      helpPop.hidden = true;
      helpBtn?.setAttribute('aria-expanded', 'false');
    }
  }
  function onSearchInput() {
    filterPathMenu(pathSearch?.value || '');
  }

  map.addEventListener('click', onMapClick);
  pathSearch?.addEventListener('input', onSearchInput);
  document.addEventListener('click', onDocClick);
  plot.addEventListener('pointerdown', onDown);
  plot.addEventListener('pointermove', onMove);
  plot.addEventListener('pointerup', onUp);
  plot.addEventListener('pointercancel', onUp);
  plot.addEventListener('wheel', onWheel, { passive: false });
  plot.addEventListener('dblclick', onDblClick);
  plot.addEventListener('dragstart', onDragStart);
  plot.addEventListener('pointerover', onPointerOver);
  plot.addEventListener('pointerout', onPointerOut);
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  const observer = new ResizeObserver(() => { size(); reveal(); });
  observer.observe(plot);
  size();
  return {
    reveal,
    dispose() {
      observer.disconnect();
      clearTrace();
      map.removeEventListener('click', onMapClick);
      pathSearch?.removeEventListener('input', onSearchInput);
      document.removeEventListener('click', onDocClick);
      plot.removeEventListener('pointerdown', onDown);
      plot.removeEventListener('pointermove', onMove);
      plot.removeEventListener('pointerup', onUp);
      plot.removeEventListener('pointercancel', onUp);
      plot.removeEventListener('wheel', onWheel);
      plot.removeEventListener('dblclick', onDblClick);
      plot.removeEventListener('dragstart', onDragStart);
      plot.removeEventListener('pointerover', onPointerOver);
      plot.removeEventListener('pointerout', onPointerOut);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    }
  };
}
