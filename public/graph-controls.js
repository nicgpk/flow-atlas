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
  const diagram = map.querySelector('.diagram');
  const prefersReducedMotion = () => Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  let factor = 1, fitted = true, fitFactor = 1, minimum = .45, maximum = 2.6, currentScale = 1, initialScale = 1;
  let panX = 0, panY = 0, spaceDown = false, pan = null, drag = null, clusterDrag = null;
  let cameraAnim = null, hoverIntentTimer = null, alignGuidesEl = null;
  const maxScale = 3.0;
  const clusterOffsets = new Map();
  const atlasPackedShifts = new Map();
  const hasMovedClusters = () => {
    for (const off of clusterOffsets.values()) {
      if (Math.abs(off.dx) > 0.1 || Math.abs(off.dy) > 0.1) return true;
    }
    return false;
  };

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
  const originalCrossPaths = [...map.querySelectorAll('.edge-cross')].map(el => [el, el.getAttribute('d')]);
  const originalCrossPorts = [...map.querySelectorAll('.port-cross')].map(el => [el, el.getAttribute('cx'), el.getAttribute('cy')]);
  const originalCrossPills = [...map.querySelectorAll('.edge-pill-cross')].map(el => [el, el.style.left, el.style.top]);

  const atlasShiftPathD = (d, dx, dy) => {
    if (!d || (!dx && !dy)) return d;
    return d.replace(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g, (_, x, y) =>
      `${Math.round((Number(x) + dx) * 10) / 10},${Math.round((Number(y) + dy) * 10) / 10}`
    );
  };
  const atlasClusterEls = map.classList.contains('map-atlas')
    ? [...map.querySelectorAll('.atlas-cluster[data-cluster-flow]')]
    : [];
  const atlasOriginals = new Map();
  if (atlasClusterEls.length) {
    const readRawBox = (el, tag) => {
      const x = parseFloat(el.style.getPropertyValue('--' + tag + 'x'));
      const y = parseFloat(el.style.getPropertyValue('--' + tag + 'y'));
      const width = parseFloat(el.style.getPropertyValue('--' + tag + 'width'));
      const height = parseFloat(el.style.getPropertyValue('--' + tag + 'height'));
      return Number.isFinite(x) && Number.isFinite(width) ? { x, y, width, height } : null;
    };
    const readRawPt = (el, tag) => {
      const x = parseFloat(el.style.getPropertyValue('--' + tag + 'x'));
      const y = parseFloat(el.style.getPropertyValue('--' + tag + 'y'));
      return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
    };
    for (const cEl of atlasClusterEls) {
      const flowId = cEl.dataset.clusterFlow;
      const esc = CSS.escape(flowId);
      const modes = {};
      for (const prefix of ['', 'n-', 'c-']) {
        modes[prefix] = { exp: readRawBox(cEl, prefix), col: readRawBox(cEl, prefix + 'col-') };
      }
      const ownedVerts = [...map.querySelectorAll(`.vertex[data-cluster-owner="${esc}"]`)].map(el => ({
        el,
        modes: Object.fromEntries(['', 'n-', 'c-'].map(p => [p, { exp: readRawPt(el, p), col: readRawPt(el, p + 'col-') }]))
      }));
      const ownedEdges = [...map.querySelectorAll(`.route-edge[data-cluster-owner="${esc}"]`)].map(el => ({
        el,
        d: el.getAttribute('d'),
        dExp: el.dataset.dExp || '',
        dCol: el.dataset.dCol || ''
      }));
      const ownedPorts = [...map.querySelectorAll(`.port[data-cluster-owner="${esc}"]`)].map(el => ({
        el,
        cx: el.getAttribute('cx'),
        cy: el.getAttribute('cy'),
        cxExp: el.dataset.cxExp || '',
        cyExp: el.dataset.cyExp || '',
        cxCol: el.dataset.cxCol || '',
        cyCol: el.dataset.cyCol || ''
      }));
      const ownedPills = [...map.querySelectorAll(`.edge-pill[data-cluster-owner="${esc}"]`)].map(el => ({
        el,
        left: parseFloat(el.style.left),
        top: parseFloat(el.style.top),
        lxExp: el.dataset.lxExp ? parseFloat(el.dataset.lxExp) : null,
        lyExp: el.dataset.lyExp ? parseFloat(el.dataset.lyExp) : null,
        lxCol: el.dataset.lxCol ? parseFloat(el.dataset.lxCol) : null,
        lyCol: el.dataset.lyCol ? parseFloat(el.dataset.lyCol) : null
      }));
      atlasOriginals.set(flowId, { el: cEl, modes, ownedVerts, ownedEdges, ownedPorts, ownedPills });
    }
  }

  map.classList.add('is-pannable');

  function activeLayoutMode() {
    const w = plot.clientWidth;
    if (w <= 310) return { prefix: 'c-', vertical: true, wiresSel: '.wires-compact' };
    if (w <= 760) return { prefix: 'n-', vertical: true, wiresSel: '.wires-narrow' };
    return { prefix: '', vertical: false, wiresSel: '.wires-wide' };
  }

  function readBox(el, prefix) {
    const thumbHeight = map.classList.contains('map-screens')
      ? (prefix === '' ? 124 : prefix === 'n-' ? 96 : 0)
      : 0;
    return {
      x: parseFloat(el.style.getPropertyValue('--' + prefix + 'x')),
      y: parseFloat(el.style.getPropertyValue('--' + prefix + 'y')),
      width: parseFloat(el.style.getPropertyValue('--' + prefix + 'width')),
      height: parseFloat(el.style.getPropertyValue('--' + prefix + 'height')),
      thumbHeight
    };
  }

  function portAnchorY(box) {
    if (box && box.thumbHeight > 0 && box.height > box.thumbHeight) {
      return box.y - box.height / 2 + box.thumbHeight / 2;
    }
    return box.y;
  }

  function readClusterBox(el, prefix) {
    const collapsed = el.dataset.branchesCollapsed === 'true' && el.style.getPropertyValue('--' + prefix + 'col-width');
    const tag = collapsed ? prefix + 'col-' : prefix;
    return {
      x: parseFloat(el.style.getPropertyValue('--' + tag + 'x')),
      y: parseFloat(el.style.getPropertyValue('--' + tag + 'y')),
      width: parseFloat(el.style.getPropertyValue('--' + tag + 'width')),
      height: parseFloat(el.style.getPropertyValue('--' + tag + 'height'))
    };
  }

  function rightObstacleWidth() {
    return 0;
  }

  function visibleAtlasBounds(prefix) {
    const clusters = [...map.querySelectorAll('.atlas-cluster[data-cluster-flow]')];
    if (!clusters.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const c of clusters) {
      const box = readClusterBox(c, prefix);
      if (!Number.isFinite(box.x) || !Number.isFinite(box.width)) continue;
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (!Number.isFinite(minX)) return null;
    return { minX: minX - 24, minY: minY - 24, maxX: maxX + 24, maxY: maxY + 24 };
  }

  function reanchorAtlasCrossLinks(onlyMode = null) {
    if (!map.classList.contains('map-atlas')) return;
    const anyCollapsed = Boolean(map.querySelector('.atlas-cluster[data-branches-collapsed="true"]'));
    if (!anyCollapsed && !hasMovedClusters()) {
      for (const [el, d] of originalCrossPaths) if (d !== null) el.setAttribute('d', d);
      for (const [el, cx, cy] of originalCrossPorts) {
        if (cx !== null) el.setAttribute('cx', cx);
        if (cy !== null) el.setAttribute('cy', cy);
      }
      for (const [el, left, top] of originalCrossPills) {
        el.style.left = left;
        el.style.top = top;
      }
      return;
    }

    const r10 = n => Math.round(n * 10) / 10;
    const clampVal = (v, lo, hi) => lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, v));
    const chooseSides = (fromBox, toBox, vertical) => {
      if (!vertical) {
        if (toBox.x >= fromBox.x + fromBox.width - 8) return ['right', 'left'];
        if (fromBox.x >= toBox.x + toBox.width - 8) return ['left', 'right'];
        return (toBox.y + toBox.height / 2) >= (fromBox.y + fromBox.height / 2) ? ['bottom', 'top'] : ['top', 'bottom'];
      }
      if (toBox.y >= fromBox.y + fromBox.height - 8) return ['bottom', 'top'];
      if (fromBox.y >= toBox.y + toBox.height - 8) return ['top', 'bottom'];
      return (toBox.x + toBox.width / 2) >= (fromBox.x + fromBox.width / 2) ? ['right', 'left'] : ['left', 'right'];
    };
    const sideNorm = s => s === 'left' ? { x: -1, y: 0 } : s === 'right' ? { x: 1, y: 0 } : s === 'top' ? { x: 0, y: -1 } : { x: 0, y: 1 };
    const cubicPt = (p0, p1, p2, p3, t) => {
      const u = 1 - t;
      return {
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
      };
    };
    const inBox = (p, box, pad = 6) =>
      p.x > box.x - pad && p.x < box.x + box.width + pad &&
      p.y > box.y - pad && p.y < box.y + box.height + pad;

    const modes = onlyMode ? [onlyMode] : [
      { prefix: '', wiresSel: '.wires-wide', vertical: false },
      { prefix: 'n-', wiresSel: '.wires-narrow', vertical: true },
      { prefix: 'c-', wiresSel: '.wires-compact', vertical: true }
    ];
    for (const mode of modes) {
      const wiresEl = map.querySelector(mode.wiresSel);
      if (!wiresEl) continue;
      const clusterBoxes = new Map();
      for (const cEl of map.querySelectorAll('.atlas-cluster[data-cluster-flow]')) {
        const box = readClusterBox(cEl, mode.prefix);
        if (Number.isFinite(box.x) && Number.isFinite(box.width)) {
          clusterBoxes.set(cEl.dataset.clusterFlow, box);
        }
      }
      const allBoxes = [...clusterBoxes.values()];
      const headerHeight = mode.vertical ? 44 : 50;
      const edges = [...wiresEl.querySelectorAll('.edge-cross[data-cross-from][data-cross-to]')];
      const items = edges.map((el, listIdx) => {
        const fromFlow = el.dataset.crossFrom;
        const toFlow = el.dataset.crossTo;
        const fromBox = clusterBoxes.get(fromFlow);
        const toBox = clusterBoxes.get(toFlow);
        if (!fromBox || !toBox) return null;
        const [fromSide, toSide] = chooseSides(fromBox, toBox, mode.vertical);
        return {
          el,
          idx: el.dataset.crossIdx ?? String(listIdx),
          fromFlow,
          toFlow,
          fromBox,
          toBox,
          fromSide,
          toSide
        };
      }).filter(Boolean);

      for (const isSource of [true, false]) {
        const groups = new Map();
        const placedCrossPills = [];
      for (const item of items) {
          const flowId = isSource ? item.fromFlow : item.toFlow;
          const side = isSource ? item.fromSide : item.toSide;
          const key = `${flowId}::${side}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(item);
        }
        for (const group of groups.values()) {
          const first = group[0];
          const box = isSource ? first.fromBox : first.toBox;
          const side = isSource ? first.fromSide : first.toSide;
          const horiz = side === 'left' || side === 'right';
          const lo = horiz ? box.y + headerHeight + 18 : box.x + 24;
          const hi = horiz ? box.y + box.height - 18 : box.x + box.width - 24;
          group.sort((a, b) => {
            const oppA = isSource ? a.toBox : a.fromBox;
            const oppB = isSource ? b.toBox : b.fromBox;
            const cA = horiz ? oppA.y + oppA.height / 2 : oppA.x + oppA.width / 2;
            const cB = horiz ? oppB.y + oppB.height / 2 : oppB.x + oppB.width / 2;
            return cA - cB;
          });
          const center = (lo + hi) / 2;
          const step = group.length > 1 ? Math.min(44, Math.max(0, hi - lo) / (group.length - 1)) : 0;
          const half = (step * (group.length - 1)) / 2;
          const baseCenter = clampVal(center, lo + half, hi - half);
          group.forEach((item, i) => {
            const coord = r10(group.length === 1 ? center : baseCenter - half + i * step);
            const pt = side === 'left' ? { x: box.x, y: coord }
              : side === 'right' ? { x: box.x + box.width, y: coord }
                : side === 'top' ? { x: coord, y: box.y }
                  : { x: coord, y: box.y + box.height };
            if (isSource) item.p0 = pt;
            else item.p3 = pt;
          });
        }
      }

      const placedCrossPills = [];
      for (const item of items) {
        const { p0, p3, fromBox, toBox, fromSide, toSide } = item;
        if (!p0 || !p3) continue;
        const n0 = sideNorm(fromSide), n3 = sideNorm(toSide);
        const dist = Math.hypot(p3.x - p0.x, p3.y - p0.y);
        const span = Math.max(36, Math.min(dist * 0.48, 150));
        const p1 = { x: r10(p0.x + n0.x * span), y: r10(p0.y + n0.y * span) };
        const p2 = { x: r10(p3.x + n3.x * span), y: r10(p3.y + n3.y * span) };
        let d = `M${r10(p0.x)},${r10(p0.y)} C${p1.x},${p1.y} ${p2.x},${p2.y} ${r10(p3.x)},${r10(p3.y)}`;
        let mid = cubicPt(p0, p1, p2, p3, 0.5);

        const others = allBoxes.filter(b => b !== fromBox && b !== toBox);
        let blocked = false;
        for (let k = 1; k < 16; k++) {
          const pt = cubicPt(p0, p1, p2, p3, k / 16);
          if (others.some(b => inBox(pt, b, 8))) { blocked = true; break; }
        }
        if (blocked && others.length) {
          const horizSide = fromSide === 'left' || fromSide === 'right' || toSide === 'left' || toSide === 'right';
          const bMinY = Math.min(...others.map(b => b.y)), bMaxY = Math.max(...others.map(b => b.y + b.height));
          const bMinX = Math.min(...others.map(b => b.x)), bMaxX = Math.max(...others.map(b => b.x + b.width));
          if (horizSide) {
            const topY = bMinY - 28, botY = bMaxY + 28;
            const clearY = Math.abs(p0.y - topY) <= Math.abs(botY - p0.y) ? topY : botY;
            const out0 = { x: r10(p0.x + n0.x * 28), y: r10(p0.y) };
            const in3 = { x: r10(p3.x + n3.x * 28), y: r10(p3.y) };
            const c1 = { x: out0.x, y: r10(clearY) }, c2 = { x: in3.x, y: r10(clearY) };
            d = `M${r10(p0.x)},${r10(p0.y)} Q${out0.x},${out0.y} ${(out0.x + c1.x) / 2},${(out0.y + c1.y) / 2} Q${c1.x},${c1.y} ${(c1.x + c2.x) / 2},${(c1.y + c2.y) / 2} Q${c2.x},${c2.y} ${(c2.x + in3.x) / 2},${(c2.y + in3.y) / 2} L${r10(p3.x)},${r10(p3.y)}`;
            mid = { x: r10((c1.x + c2.x) / 2), y: r10(clearY) };
          } else {
            const leftX = bMinX - 28, rightX = bMaxX + 28;
            const clearX = Math.abs(p0.x - leftX) <= Math.abs(rightX - p0.x) ? leftX : rightX;
            const out0 = { x: r10(p0.x), y: r10(p0.y + n0.y * 28) };
            const in3 = { x: r10(p3.x), y: r10(p3.y + n3.y * 28) };
            const c1 = { x: r10(clearX), y: out0.y }, c2 = { x: r10(clearX), y: in3.y };
            d = `M${r10(p0.x)},${r10(p0.y)} Q${out0.x},${out0.y} ${(out0.x + c1.x) / 2},${(out0.y + c1.y) / 2} Q${c1.x},${c1.y} ${(c1.x + c2.x) / 2},${(c1.y + c2.y) / 2} Q${c2.x},${c2.y} ${(c2.x + in3.x) / 2},${(c2.y + in3.y) / 2} L${r10(p3.x)},${r10(p3.y)}`;
            mid = { x: r10(clearX), y: r10((c1.y + c2.y) / 2) };
          }
        }
        item.el.setAttribute('d', d);
        const port = wiresEl.querySelector(`.port-cross[data-cross-idx="${CSS.escape(item.idx)}"]`);
        if (port) {
          port.setAttribute('cx', r10(p0.x));
          port.setAttribute('cy', r10(p0.y));
        }
        if (!mode.vertical) {
          const pill = map.querySelector(`.edge-pill-cross[data-cross-idx="${CSS.escape(item.idx)}"]`);
          if (pill) {
            const pw = Math.min(148, Math.max(64, (pill.textContent?.length || 8) * 6.5 + 18));
            const ph = 24;
            const hitsAny = (cx, cy) =>
              allBoxes.some(b => cx + pw / 2 + 4 > b.x && cx - pw / 2 - 4 < b.x + b.width && cy + ph / 2 + 4 > b.y && cy - ph / 2 - 4 < b.y + b.height) ||
              placedCrossPills.some(p => Math.abs(cx - p.x) < (pw + p.w) / 2 + 4 && Math.abs(cy - p.y) < (ph + p.h) / 2 + 4);
            let bestMid = mid;
            if (hitsAny(bestMid.x, bestMid.y)) {
              for (const dy of [-26, 26, -52, 52]) {
                if (!hitsAny(bestMid.x, bestMid.y + dy)) {
                  bestMid = { x: bestMid.x, y: bestMid.y + dy };
                  break;
                }
              }
            }
            placedCrossPills.push({ x: bestMid.x, y: bestMid.y, w: pw, h: ph });
            pill.style.left = r10(bestMid.x) + 'px';
            pill.style.top = r10(bestMid.y) + 'px';
          }
        }
      }
    }
  }

  function applyAtlasClusterShift(rec, mode, dx, dy, collapsed) {
    const r10 = n => Math.round(n * 10) / 10;
    const m = rec.modes[mode.prefix];
    if (m.exp) {
      const ex = !collapsed ? m.exp.x + dx : m.exp.x;
      const ey = !collapsed ? m.exp.y + dy : m.exp.y;
      rec.el.style.setProperty('--' + mode.prefix + 'x', r10(ex) + 'px');
      rec.el.style.setProperty('--' + mode.prefix + 'y', r10(ey) + 'px');
    }
    if (m.col) {
      const cx = collapsed ? m.col.x + dx : m.col.x;
      const cy = collapsed ? m.col.y + dy : m.col.y;
      rec.el.style.setProperty('--' + mode.prefix + 'col-x', r10(cx) + 'px');
      rec.el.style.setProperty('--' + mode.prefix + 'col-y', r10(cy) + 'px');
    }
    for (const v of rec.ownedVerts) {
      const vm = v.modes[mode.prefix];
      if (vm.exp) {
        const vx = !collapsed ? vm.exp.x + dx : vm.exp.x;
        const vy = !collapsed ? vm.exp.y + dy : vm.exp.y;
        v.el.style.setProperty('--' + mode.prefix + 'x', r10(vx) + 'px');
        v.el.style.setProperty('--' + mode.prefix + 'y', r10(vy) + 'px');
      }
      if (vm.col) {
        const vcx = collapsed ? vm.col.x + dx : vm.col.x;
        const vcy = collapsed ? vm.col.y + dy : vm.col.y;
        v.el.style.setProperty('--' + mode.prefix + 'col-x', r10(vcx) + 'px');
        v.el.style.setProperty('--' + mode.prefix + 'col-y', r10(vcy) + 'px');
      }
    }
    const wiresEl = map.querySelector(mode.wiresSel);
    if (wiresEl) {
      for (const e of rec.ownedEdges) {
        if (!wiresEl.contains(e.el)) continue;
        if (e.dExp) e.el.dataset.dExp = atlasShiftPathD(e.dExp, !collapsed ? dx : 0, !collapsed ? dy : 0);
        if (e.dCol) e.el.dataset.dCol = atlasShiftPathD(e.dCol, collapsed ? dx : 0, collapsed ? dy : 0);
        const activeRaw = collapsed && e.dCol ? e.dCol : (e.dExp || e.d);
        if (activeRaw) e.el.setAttribute('d', atlasShiftPathD(activeRaw, dx, dy));
      }
      for (const p of rec.ownedPorts) {
        if (!wiresEl.contains(p.el)) continue;
        if (p.cxExp && p.cyExp) {
          p.el.dataset.cxExp = String(r10(Number(p.cxExp) + (!collapsed ? dx : 0)));
          p.el.dataset.cyExp = String(r10(Number(p.cyExp) + (!collapsed ? dy : 0)));
        }
        if (p.cxCol && p.cyCol) {
          p.el.dataset.cxCol = String(r10(Number(p.cxCol) + (collapsed ? dx : 0)));
          p.el.dataset.cyCol = String(r10(Number(p.cyCol) + (collapsed ? dy : 0)));
        }
        const rawCx = collapsed && p.cxCol ? p.cxCol : (p.cxExp || p.cx);
        const rawCy = collapsed && p.cyCol ? p.cyCol : (p.cyExp || p.cy);
        if (rawCx) p.el.setAttribute('cx', String(r10(Number(rawCx) + dx)));
        if (rawCy) p.el.setAttribute('cy', String(r10(Number(rawCy) + dy)));
      }
    }
    if (!mode.vertical) {
      for (const pl of rec.ownedPills) {
        if (pl.lxExp !== null) pl.el.dataset.lxExp = String(r10(pl.lxExp + (!collapsed ? dx : 0)));
        if (pl.lyExp !== null) pl.el.dataset.lyExp = String(r10(pl.lyExp + (!collapsed ? dy : 0)));
        if (pl.lxCol !== null) pl.el.dataset.lxCol = String(r10(pl.lxCol + (collapsed ? dx : 0)));
        if (pl.lyCol !== null) pl.el.dataset.lyCol = String(r10(pl.lyCol + (collapsed ? dy : 0)));
        const baseLx = collapsed && pl.lxCol !== null ? pl.lxCol : (pl.lxExp !== null ? pl.lxExp : pl.left);
        const baseLy = collapsed && pl.lyCol !== null ? pl.lyCol : (pl.lyExp !== null ? pl.lyExp : pl.top);
        if (Number.isFinite(baseLx)) pl.el.style.left = r10(baseLx + dx) + 'px';
        if (Number.isFinite(baseLy)) pl.el.style.top = r10(baseLy + dy) + 'px';
      }
    }
  }

  function packAtlasClusters() {
    if (!atlasClusterEls.length) return;
    const anyCollapsed = atlasClusterEls.some(c => c.dataset.branchesCollapsed === 'true');
    const moved = hasMovedClusters();
    atlasPackedShifts.clear();
    if (!anyCollapsed && !moved) {
      for (const rec of atlasOriginals.values()) {
        for (const [prefix, m] of Object.entries(rec.modes)) {
          if (m.exp) {
            rec.el.style.setProperty('--' + prefix + 'x', m.exp.x + 'px');
            rec.el.style.setProperty('--' + prefix + 'y', m.exp.y + 'px');
          }
          if (m.col) {
            rec.el.style.setProperty('--' + prefix + 'col-x', m.col.x + 'px');
            rec.el.style.setProperty('--' + prefix + 'col-y', m.col.y + 'px');
          }
        }
        for (const v of rec.ownedVerts) {
          for (const [prefix, m] of Object.entries(v.modes)) {
            if (m.exp) {
              v.el.style.setProperty('--' + prefix + 'x', m.exp.x + 'px');
              v.el.style.setProperty('--' + prefix + 'y', m.exp.y + 'px');
            }
            if (m.col) {
              v.el.style.setProperty('--' + prefix + 'col-x', m.col.x + 'px');
              v.el.style.setProperty('--' + prefix + 'col-y', m.col.y + 'px');
            }
          }
        }
        for (const e of rec.ownedEdges) {
          if (e.dExp) e.el.dataset.dExp = e.dExp;
          if (e.dCol) e.el.dataset.dCol = e.dCol;
          const cur = e.dExp || e.d;
          if (cur) e.el.setAttribute('d', cur);
        }
        for (const p of rec.ownedPorts) {
          if (p.cxExp) p.el.dataset.cxExp = p.cxExp;
          if (p.cyExp) p.el.dataset.cyExp = p.cyExp;
          if (p.cxCol) p.el.dataset.cxCol = p.cxCol;
          if (p.cyCol) p.el.dataset.cyCol = p.cyCol;
          const cx = p.cxExp || p.cx;
          const cy = p.cyExp || p.cy;
          if (cx) p.el.setAttribute('cx', cx);
          if (cy) p.el.setAttribute('cy', cy);
        }
        for (const pl of rec.ownedPills) {
          if (pl.lxExp !== null) pl.el.dataset.lxExp = String(pl.lxExp);
          if (pl.lyExp !== null) pl.el.dataset.lyExp = String(pl.lyExp);
          if (pl.lxCol !== null) pl.el.dataset.lxCol = String(pl.lxCol);
          if (pl.lyCol !== null) pl.el.dataset.lyCol = String(pl.lyCol);
          const lx = pl.lxExp !== null ? pl.lxExp : pl.left;
          const ly = pl.lyExp !== null ? pl.lyExp : pl.top;
          if (Number.isFinite(lx)) pl.el.style.left = lx + 'px';
          if (Number.isFinite(ly)) pl.el.style.top = ly + 'px';
        }
      }
      return;
    }

    const hasCrossPills = Boolean(map.querySelector('.edge-pill-cross'));
    for (const mode of [
      { prefix: '', vertical: false, wiresSel: '.wires-wide' },
      { prefix: 'n-', vertical: true, wiresSel: '.wires-narrow' },
      { prefix: 'c-', vertical: true, wiresSel: '.wires-compact' }
    ]) {
      const items = [];
      for (const rec of atlasOriginals.values()) {
        const m = rec.modes[mode.prefix];
        const collapsed = rec.el.dataset.branchesCollapsed === 'true' && Boolean(m.col);
        const base = collapsed ? m.col : m.exp;
        if (base) items.push({ rec, flowId: rec.el.dataset.clusterFlow, collapsed, base });
      }
      if (!items.length) continue;
      const modeShifts = new Map();
      if (anyCollapsed) {
        if (!mode.vertical) {
          items.sort((a, b) => a.base.x - b.base.x || a.base.y - b.base.y);
          const cols = [];
          for (const item of items) {
            const prevCol = cols.at(-1);
            if (!prevCol || item.base.x >= prevCol.maxX - 16) {
              cols.push({ items: [item], maxX: item.base.x + item.base.width });
            } else {
              prevCol.items.push(item);
              prevCol.maxX = Math.max(prevCol.maxX, item.base.x + item.base.width);
            }
          }
          const colGap = hasCrossPills ? 132 : 108;
          const rowGap = 40;
          const minX = Math.min(...items.map(i => i.base.x));
          const minY = Math.min(...items.map(i => i.base.y));
          const colHeights = cols.map(col =>
            col.items.reduce((s, it) => s + it.base.height, 0) + rowGap * Math.max(0, col.items.length - 1)
          );
          const maxColH = Math.max(...colHeights);
          let cursorX = minX;
          cols.forEach((col, ci) => {
            col.items.sort((a, b) => a.base.y - b.base.y);
            const colW = Math.max(...col.items.map(it => it.base.width));
            let cursorY = minY + Math.round((maxColH - colHeights[ci]) / 2);
            for (const it of col.items) {
              const targetX = cursorX + Math.round((colW - it.base.width) / 2);
              const targetY = cursorY;
              modeShifts.set(it.flowId, { dx: targetX - it.base.x, dy: targetY - it.base.y, collapsed: it.collapsed });
              cursorY += it.base.height + rowGap;
            }
            cursorX += colW + colGap;
          });
        } else {
          items.sort((a, b) => a.base.y - b.base.y || a.base.x - b.base.x);
          const rowGap = 36;
          let cursorY = Math.min(...items.map(i => i.base.y));
          for (const it of items) {
            modeShifts.set(it.flowId, { dx: 0, dy: cursorY - it.base.y, collapsed: it.collapsed });
            cursorY += it.base.height + rowGap;
          }
        }
      }

      for (const rec of atlasOriginals.values()) {
        const flowId = rec.el.dataset.clusterFlow;
        const m = rec.modes[mode.prefix];
        const collapsed = rec.el.dataset.branchesCollapsed === 'true' && Boolean(m.col);
        const packed = modeShifts.get(flowId) || { dx: 0, dy: 0, collapsed };
        atlasPackedShifts.set(`${mode.prefix}::${flowId}`, { dx: packed.dx, dy: packed.dy });
        const manual = clusterOffsets.get(`${mode.prefix}::${flowId}`) || { dx: 0, dy: 0 };
        applyAtlasClusterShift(rec, mode, packed.dx + manual.dx, packed.dy + manual.dy, collapsed);
      }
    }
  }

  function computeEdge(from, to, vertical, portOpts = null) {
    const r = n => Math.round(n * 10) / 10;
    const outOffset = portOpts?.outOffset || 0;
    const inOffset = portOpts?.inOffset || 0;
    const fanOut = portOpts?.fanOut || 1;
    const cubicPt = (p0, p1, p2, p3, t) => {
      const u = 1 - t;
      return {
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
      };
    };
    const cubic = (p0, p1, p2, p3, customMid = null) => ({
      d: `M${r(p0.x)},${r(p0.y)} C${r(p1.x)},${r(p1.y)} ${r(p2.x)},${r(p2.y)} ${r(p3.x)},${r(p3.y)}`,
      mid: customMid || {
        x: r(0.125 * p0.x + 0.375 * p1.x + 0.375 * p2.x + 0.125 * p3.x),
        y: r(0.125 * p0.y + 0.375 * p1.y + 0.375 * p2.y + 0.125 * p3.y)
      },
      start: { x: r(p0.x), y: r(p0.y) }
    });
    if (vertical) {
      const p0 = { x: from.x + outOffset, y: from.y + from.height / 2 };
      const p3 = { x: to.x + inOffset, y: to.y - to.height / 2 };
      const midY = (p0.y + p3.y) / 2;
      return cubic(p0, { x: p0.x, y: midY }, { x: p3.x, y: midY }, p3);
    }
    const p0 = { x: from.x + from.width / 2, y: portAnchorY(from) + outOffset };
    const p3 = { x: to.x - to.width / 2, y: portAnchorY(to) + inOffset };
    const dy = p3.y - p0.y, dx = p3.x - p0.x;
    if (Math.abs(dy) < 10 && dx > 0) {
      return {
        d: `M${r(p0.x)},${r(p0.y)} L${r(p3.x)},${r(p3.y)}`,
        mid: { x: r((p0.x + p3.x) / 2), y: r((p0.y + p3.y) / 2) - 14 },
        start: { x: r(p0.x), y: r(p0.y) }
      };
    }
    if (dx > 8) {
      const cx = Math.max(36, Math.min(dx * 0.48, 148));
      const p1 = { x: p0.x + cx, y: p0.y };
      const p2 = { x: p3.x - cx, y: p3.y };
      const rawMid = cubicPt(p0, p1, p2, p3, fanOut > 2 ? 0.62 : 0.5);
      return cubic(p0, p1, p2, p3, { x: r(rawMid.x), y: r(rawMid.y) });
    }
    if (to.y >= from.y) {
      const s = { x: from.x + outOffset, y: from.y + from.height / 2 };
      const e = { x: to.x + inOffset, y: to.y - to.height / 2 };
      const midY = (s.y + e.y) / 2;
      return cubic(s, { x: s.x, y: midY }, { x: e.x, y: midY }, e);
    }
    const s = { x: from.x + outOffset, y: from.y - from.height / 2 };
    const e = { x: to.x + inOffset, y: to.y + to.height / 2 };
    const midY = (s.y + e.y) / 2;
    return cubic(s, { x: s.x, y: midY }, { x: e.x, y: midY }, e);
  }

  function updateConnectedEdges(idx) {
    const mode = activeLayoutMode();
    const wires = map.querySelector(mode.wiresSel);
    if (!wires) return;
    const allEdges = [...wires.querySelectorAll('.route-edge[data-from][data-to]')].filter(el => !el.hidden);
    const boxByIdx = new Map();
    for (const v of vertices) {
      if (v.hidden) continue;
      boxByIdx.set(v.dataset.nodeIdx, readBox(v, mode.prefix));
    }
    const outGroups = new Map();
    const inGroups = new Map();
    for (const path of allEdges) {
      const f = path.dataset.from, t = path.dataset.to;
      if (!boxByIdx.has(f) || !boxByIdx.has(t)) continue;
      if (!outGroups.has(f)) outGroups.set(f, []);
      outGroups.get(f).push(path);
      if (!inGroups.has(t)) inGroups.set(t, []);
      inGroups.get(t).push(path);
    }
    const portInfo = new Map();
    const assign = (groups, isOut) => {
      for (const [nodeIdx, list] of groups) {
        const box = boxByIdx.get(nodeIdx);
        if (!box) continue;
        list.sort((a, b) => {
          const oppA = boxByIdx.get(isOut ? a.dataset.to : a.dataset.from);
          const oppB = boxByIdx.get(isOut ? b.dataset.to : b.dataset.from);
          const cA = mode.vertical ? oppA.x : portAnchorY(oppA);
          const cB = mode.vertical ? oppB.x : portAnchorY(oppB);
          return cA - cB;
        });
        const count = list.length;
        const maxHalf = mode.vertical
          ? Math.min(44, (box.width * 0.44) / 2)
          : box.thumbHeight > 0
            ? Math.min(36, (box.thumbHeight * 0.62) / 2)
            : Math.min(36, (box.height * 0.42) / 2);
        const totalSpan = count > 1 ? Math.min(maxHalf * 2, (count - 1) * 18) : 0;
        const half = totalSpan / 2;
        list.forEach((path, k) => {
          const offset = count > 1 ? Math.round((-half + (k / (count - 1)) * totalSpan) * 10) / 10 : 0;
          if (!portInfo.has(path)) portInfo.set(path, { outOffset: 0, inOffset: 0, fanOut: 1, fanIn: 1 });
          const info = portInfo.get(path);
          if (isOut) { info.outOffset = offset; info.fanOut = count; }
          else { info.inOffset = offset; info.fanIn = count; }
        });
      }
    };
    assign(outGroups, true);
    assign(inGroups, false);

    const touchedNodes = new Set();
    if (idx !== null) {
      touchedNodes.add(String(idx));
      for (const path of allEdges) {
        if (path.dataset.from === String(idx)) touchedNodes.add(path.dataset.to);
        if (path.dataset.to === String(idx)) touchedNodes.add(path.dataset.from);
      }
    }
    const paths = idx === null
      ? allEdges
      : allEdges.filter(path => touchedNodes.has(path.dataset.from) || touchedNodes.has(path.dataset.to));
    for (const path of paths) {
      const fromIdx = path.dataset.from, toIdx = path.dataset.to;
      const fromBox = boxByIdx.get(fromIdx), toBox = boxByIdx.get(toIdx);
      if (!fromBox || !toBox) continue;
      const geom = computeEdge(fromBox, toBox, mode.vertical, portInfo.get(path));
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
    if (atlasClusterEls.length) {
      clusterOffsets.clear();
      packAtlasClusters();
      reanchorAtlasCrossLinks();
      if (resetBtn) resetBtn.hidden = true;
      return;
    }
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
    const baseGrid = 20 * (currentScale || 1);
    let gridStep = Number.isFinite(baseGrid) && baseGrid > 0 ? baseGrid : 20;
    while (gridStep > 36) gridStep /= 2;
    while (gridStep < 12) gridStep *= 2;
    const g = Math.round(gridStep * 10) / 10;
    plot.style.backgroundSize = `${g}px ${g}px`;
    plot.style.backgroundPosition = `${Math.round(panX)}px ${Math.round(panY)}px`;
  }

  function cancelCameraAnim() {
    if (cameraAnim) {
      try { cameraAnim.cancel(); } catch {}
      cameraAnim = null;
    }
  }

  function animateCamera(applyFn, duration = 260) {
    if (prefersReducedMotion() || !diagram?.animate || !plot.clientWidth) {
      cancelCameraAnim();
      applyFn();
      return;
    }
    const prevRect = diagram.getBoundingClientRect();
    const layoutW = diagram.offsetWidth;
    const prevScale = layoutW > 0 && prevRect.width > 0 ? prevRect.width / layoutW : currentScale;
    cancelCameraAnim();
    applyFn();
    if (currentScale > prevScale + 0.004) return;
    const afterRect = diagram.getBoundingClientRect();
    if (!prevRect.width || !afterRect.width) return;
    const dx = prevRect.left - afterRect.left;
    const dy = prevRect.top - afterRect.top;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5 && Math.abs(prevScale - currentScale) < 0.004) return;
    const anim = diagram.animate(
      [
        { transform: `translate(${dx}px, ${dy}px) scale(${prevScale})` },
        { transform: `translate(0px, 0px) scale(${currentScale})` }
      ],
      { duration, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
    );
    cameraAnim = anim;
    const clear = () => { if (cameraAnim === anim) cameraAnim = null; };
    anim.addEventListener?.('finish', clear, { once: true });
    anim.addEventListener?.('cancel', clear, { once: true });
  }

  function clearAlignGuides() {
    if (alignGuidesEl) alignGuidesEl.innerHTML = '';
  }

  function updateAlignGuides(activeIdx, nextX, nextY, prefix, snap) {
    if (!diagram || map.classList.contains('map-atlas')) return { x: nextX, y: nextY };
    if (!alignGuidesEl) {
      alignGuidesEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      alignGuidesEl.setAttribute('class', 'align-guides');
      alignGuidesEl.setAttribute('aria-hidden', 'true');
      alignGuidesEl.setAttribute('focusable', 'false');
      diagram.appendChild(alignGuidesEl);
    }
    if (snap) {
      clearAlignGuides();
      return { x: Math.round(nextX / 20) * 20, y: Math.round(nextY / 20) * 20 };
    }
    let outX = nextX, outY = nextY;
    let bestDx = 6, bestDy = 6;
    let matchX = null, matchY = null;
    for (const v of vertices) {
      if (v.dataset.nodeIdx === activeIdx || v.hidden || v.closest('[hidden]')) continue;
      const box = readBox(v, prefix);
      if (!Number.isFinite(box.x) || !Number.isFinite(box.y)) continue;
      const dx = Math.abs(nextX - box.x);
      if (dx < bestDx) { bestDx = dx; matchX = box; }
      const dy = Math.abs(nextY - box.y);
      if (dy < bestDy) { bestDy = dy; matchY = box; }
    }
    const lines = [];
    if (matchX) {
      outX = matchX.x;
      const y1 = Math.min(outY, matchX.y) - 36;
      const y2 = Math.max(outY, matchX.y) + 36;
      lines.push(`<line x1="${outX}" y1="${y1}" x2="${outX}" y2="${y2}"/>`);
    }
    if (matchY) {
      outY = matchY.y;
      const x1 = Math.min(outX, matchY.x) - 36;
      const x2 = Math.max(outX, matchY.x) + 36;
      lines.push(`<line x1="${x1}" y1="${outY}" x2="${x2}" y2="${outY}"/>`);
    }
    alignGuidesEl.innerHTML = lines.join('');
    return { x: outX, y: outY };
  }

  function updateClusterAlignGuides(activeFlowId, nextX, nextY, width, height, prefix, snap) {
    if (!diagram) return { x: nextX, y: nextY };
    if (!alignGuidesEl) {
      alignGuidesEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      alignGuidesEl.setAttribute('class', 'align-guides');
      alignGuidesEl.setAttribute('aria-hidden', 'true');
      alignGuidesEl.setAttribute('focusable', 'false');
      diagram.appendChild(alignGuidesEl);
    }
    if (snap) {
      clearAlignGuides();
      return { x: Math.round(nextX / 20) * 20, y: Math.round(nextY / 20) * 20 };
    }
    let outX = nextX, outY = nextY;
    let bestDx = 8, bestDy = 8;
    let guideX = null, guideY = null;
    const myCx = nextX + width / 2, myCy = nextY + height / 2;
    for (const cEl of atlasClusterEls) {
      if (cEl.dataset.clusterFlow === activeFlowId) continue;
      const box = readClusterBox(cEl, prefix);
      if (!Number.isFinite(box.x) || !Number.isFinite(box.width)) continue;
      const boxCx = box.x + box.width / 2, boxCy = box.y + box.height / 2;
      const dxLeft = Math.abs(nextX - box.x);
      if (dxLeft < bestDx) { bestDx = dxLeft; outX = box.x; guideX = { x: box.x, y1: Math.min(nextY, box.y) - 24, y2: Math.max(nextY + height, box.y + box.height) + 24 }; }
      const dxCenter = Math.abs(myCx - boxCx);
      if (dxCenter < bestDx) { bestDx = dxCenter; outX = boxCx - width / 2; guideX = { x: boxCx, y1: Math.min(nextY, box.y) - 24, y2: Math.max(nextY + height, box.y + box.height) + 24 }; }
      const dyTop = Math.abs(nextY - box.y);
      if (dyTop < bestDy) { bestDy = dyTop; outY = box.y; guideY = { y: box.y, x1: Math.min(nextX, box.x) - 24, x2: Math.max(nextX + width, box.x + box.width) + 24 }; }
      const dyCenter = Math.abs(myCy - boxCy);
      if (dyCenter < bestDy) { bestDy = dyCenter; outY = boxCy - height / 2; guideY = { y: boxCy, x1: Math.min(nextX, box.x) - 24, x2: Math.max(nextX + width, box.x + box.width) + 24 }; }
    }
    const lines = [];
    if (guideX) lines.push(`<line x1="${guideX.x}" y1="${guideX.y1}" x2="${guideX.x}" y2="${guideX.y2}"/>`);
    if (guideY) lines.push(`<line x1="${guideY.x1}" y1="${guideY.y}" x2="${guideY.x2}" y2="${guideY.y}"/>`);
    alignGuidesEl.innerHTML = lines.join('');
    return { x: outX, y: outY };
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
    const pRect = plot.getBoundingClientRect();
    const topBar = map.querySelector('.fork-options');
    const topBarRect = topBar?.getBoundingClientRect();
    const hasTopBar = Boolean(topBarRect && topBarRect.height > 0 && (topBarRect.top - pRect.top) < pRect.height / 2);
    const topBarBottom = hasTopBar ? Math.max(0, topBarRect.bottom - pRect.top) : 0;
    const safeTop = plot.clientWidth <= 760 ? Math.max(52, topBarBottom + 10) : Math.max(64, topBarBottom + 14);
    const safeBottom = plot.clientWidth <= 760 ? 52 : 68;
    const boxHeight = plot.clientHeight > 120
      ? Math.max(120, plot.clientHeight - safeTop - safeBottom)
      : (Number.isFinite(maxH) ? maxH - padY : 480);
    const mode = activeLayoutMode();
    const isAtlas = map.classList.contains('map-atlas');
    const rightInset = rightObstacleWidth();
    const bounds = isAtlas ? visibleAtlasBounds(mode.prefix) : null;
    const contentWidth = bounds ? Math.max(240, bounds.maxX - bounds.minX) : width;
    const contentHeight = bounds ? Math.max(160, bounds.maxY - bounds.minY) : height;
    const availableWidth = Math.max(160, plot.clientWidth - padX - rightInset - 12) / contentWidth;
    const availableHeight = Math.max(120, boxHeight - 8) / contentHeight;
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
    if (fitted) factor = fitFactor;
    factor = Math.max(minimum, Math.min(maximum, factor));
    currentScale = initialScale * factor;
    stage.style.setProperty('--map-scale', currentScale);
    const zoomTier = currentScale < 0.52 ? 'far' : currentScale < 0.82 ? 'mid' : 'near';
    map.dataset.zoomTier = zoomTier;
    map.style.setProperty('--inv-scale', String(Math.min(2.2, Math.max(1, Math.round((1 / (currentScale || 1)) * 100) / 100))));
    if (fitted) {
      panX = 0;
      panY = 0;
      applyPan();
      const sRect = stage.getBoundingClientRect();
      const safeLeft = pRect.left + 20;
      const safeRight = pRect.right - 20 - rightInset;
      const targetCx = (safeLeft + safeRight) / 2;
      const targetCy = pRect.top + safeTop + Math.max(40, (pRect.height - safeTop - safeBottom) / 2);
      const contentCx = bounds ? (bounds.minX + bounds.maxX) / 2 : width / 2;
      const contentCy = bounds ? (bounds.minY + bounds.maxY) / 2 : height / 2;
      panX = targetCx - (sRect.left + contentCx * currentScale);
      panY = targetCy - (sRect.top + contentCy * currentScale);
    }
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

  function reveal(options = {}) {
    const selected = map.querySelector('.node[aria-pressed=true], .node[aria-current=step]');
    if (!selected || !plot.clientWidth) return;
    const node = selected.getBoundingClientRect(), area = plot.getBoundingClientRect();
    const topBar = map.querySelector('.fork-options');
    const topBarRect = topBar?.getBoundingClientRect();
    const hasTopBar = Boolean(topBarRect && topBarRect.height > 0 && (topBarRect.top - area.top) < area.height / 2);
    const marginX = 24;
    const marginRight = 24 + rightObstacleWidth();
    const marginTop = Math.max(58, (hasTopBar ? (topBarRect.bottom - area.top) + 14 : 58));
    const marginBottom = 76;
    let dx = 0, dy = 0;
    if (node.left < area.left + marginX) dx = (area.left + marginX) - node.left;
    else if (node.right > area.right - marginRight) dx = (area.right - marginRight) - node.right;
    if (node.top < area.top + marginTop) dy = (area.top + marginTop) - node.top;
    else if (node.bottom > area.bottom - marginBottom) dy = (area.bottom - marginBottom) - node.bottom;
    if (dx || dy) {
      const applyReveal = () => {
        panX += dx;
        panY += dy;
        applyPan();
      };
      if (options?.smooth) animateCamera(applyReveal, 240);
      else applyReveal();
    }
  }

  function zoomBy(delta, anchor) {
    const ratio = delta >= 0 ? (1 + delta) : 1 / (1 - delta);
    const applyZoom = () => {
      fitted = false;
      factor = Math.max(minimum, Math.min(maximum, factor * ratio));
      let zoomAnchor = anchor;
      if (!zoomAnchor && plot.clientWidth) {
        const rect = plot.getBoundingClientRect();
        zoomAnchor = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      }
      size(zoomAnchor);
      if (!anchor) reveal();
    };
    if (anchor) {
      cancelCameraAnim();
      applyZoom();
    } else {
      animateCamera(applyZoom, 210);
    }
  }

  function fitView(smooth = true) {
    const applyFit = () => {
      fitted = true;
      panX = 0;
      panY = 0;
      size();
    };
    if (smooth) animateCamera(applyFit, 260);
    else { cancelCameraAnim(); applyFit(); }
  }

  function actualSize(smooth = true) {
    const applyActual = () => {
      fitted = false;
      factor = Math.max(minimum, Math.min(maximum, 1 / (initialScale || 1)));
      panX = 0;
      panY = 0;
      size();
      reveal();
    };
    if (smooth) animateCamera(applyActual, 260);
    else { cancelCameraAnim(); applyActual(); }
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

  function syncAtlasBranchesAllBtn() {
    const allBtn = map.querySelector('[data-atlas-branches-all]');
    if (!allBtn) return;
    const clusters = [...map.querySelectorAll('.atlas-cluster[data-cluster-flow]')].filter(c =>
      map.querySelector(`[data-atlas-toggle-branches="${CSS.escape(c.dataset.clusterFlow)}"]`)
    );
    const anyCollapsed = clusters.some(c => c.dataset.branchesCollapsed === 'true');
    allBtn.setAttribute('aria-pressed', String(!anyCollapsed));
    allBtn.textContent = anyCollapsed ? 'Expand all' : 'Happy path';
  }

  function setAtlasClusterCollapsed(flowId, collapsed, animate = false) {
    const esc = CSS.escape(flowId);
    const cluster = map.querySelector(`.atlas-cluster[data-cluster-flow="${esc}"]`);
    if (!cluster) return;
    if (collapsed) cluster.dataset.branchesCollapsed = 'true';
    else delete cluster.dataset.branchesCollapsed;
    for (const el of map.querySelectorAll(`[data-cluster-owner="${esc}"][data-is-branch="true"]`)) {
      el.toggleAttribute('hidden', Boolean(collapsed));
    }
    for (const el of map.querySelectorAll(`.vertex[data-cluster-owner="${esc}"]:not([data-is-branch="true"])`)) {
      if (collapsed) el.dataset.clusterCollapsed = 'true';
      else delete el.dataset.clusterCollapsed;
    }
    for (const el of map.querySelectorAll(`.route-edge[data-cluster-owner="${esc}"][data-d-col]`)) {
      const nextD = collapsed ? el.dataset.dCol : el.dataset.dExp;
      if (nextD) el.setAttribute('d', nextD);
    }
    for (const el of map.querySelectorAll(`.port[data-cluster-owner="${esc}"][data-cx-col]`)) {
      const cx = collapsed ? el.dataset.cxCol : el.dataset.cxExp;
      const cy = collapsed ? el.dataset.cyCol : el.dataset.cyExp;
      if (cx) el.setAttribute('cx', cx);
      if (cy) el.setAttribute('cy', cy);
    }
    for (const el of map.querySelectorAll(`.edge-pill[data-cluster-owner="${esc}"][data-lx-col]`)) {
      const lx = collapsed ? el.dataset.lxCol : el.dataset.lxExp;
      const ly = collapsed ? el.dataset.lyCol : el.dataset.lyExp;
      if (lx) el.style.left = lx + 'px';
      if (ly) el.style.top = ly + 'px';
    }
    const toggleBtn = cluster.querySelector('.atlas-branch-toggle[data-atlas-toggle-branches]');
    if (toggleBtn) {
      const count = toggleBtn.dataset.branchCount || '';
      const noun = count === '1' ? 'branch' : 'branches';
      const summary = toggleBtn.dataset.branchSummary || '';
      toggleBtn.setAttribute('aria-expanded', String(!collapsed));
      toggleBtn.textContent = collapsed ? `+${count} ${noun}` : `▾ ${count}`;
      toggleBtn.title = `${collapsed ? 'Expand' : 'Collapse'} ${count} alternate ${noun}${summary ? `: ${summary}` : ''}`;
    }
    packAtlasClusters();
    reanchorAtlasCrossLinks();
    syncAtlasBranchesAllBtn();
    if (animate && !collapsed && !prefersReducedMotion()) {
      const branchVerts = [...map.querySelectorAll(`.vertex[data-cluster-owner="${esc}"][data-is-branch="true"]:not([hidden])`)];
      branchVerts.forEach((v, idx) => {
        v.animate?.(
          [
            { opacity: 0, transform: 'translate(-50%, -50%) scale(0.94)' },
            { opacity: 1, transform: 'translate(-50%, -50%) scale(1)' }
          ],
          { duration: 220, delay: Math.min(140, idx * 28), easing: 'cubic-bezier(0.16, 1, 0.3, 1)', fill: 'backwards' }
        );
      });
      for (const edge of map.querySelectorAll(`.route-edge[data-cluster-owner="${esc}"][data-is-branch="true"]:not([hidden])`)) {
        const len = edge.getTotalLength?.() || 0;
        if (len > 0) {
          edge.animate?.(
            [
              { strokeDasharray: `${len} ${len}`, strokeDashoffset: len, opacity: 0.25 },
              { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0, opacity: 0.95 }
            ],
            { duration: 260, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' }
          );
        }
      }
    }
  }

  function setFlowBranchesHidden(hidden) {
    if (hidden) map.dataset.flowBranchesHidden = 'true';
    else delete map.dataset.flowBranchesHidden;
    for (const el of map.querySelectorAll('.branch-node, .route-edge[data-is-branch="true"], .port[data-is-branch="true"], .edge-pill[data-is-branch="true"]')) {
      el.toggleAttribute('hidden', Boolean(hidden));
    }
    const btn = map.querySelector('[data-flow-toggle-branches]');
    if (btn) {
      const count = btn.dataset.branchCount || '';
      btn.setAttribute('aria-pressed', String(!hidden));
      btn.textContent = hidden ? `+${count} branches` : `Branches (${count})`;
    }
  }

  for (const cluster of map.querySelectorAll('.atlas-cluster[data-branches-collapsed="true"]')) {
    setAtlasClusterCollapsed(cluster.dataset.clusterFlow, true);
  }

  function focusCluster(flowId, smooth = true) {
    const clusterEl = flowId
      ? map.querySelector(`.atlas-cluster[data-cluster-flow="${CSS.escape(flowId)}"]`)
      : map.querySelector('.atlas-cluster[data-status="mismatch"]');
    if (!clusterEl || !plot.clientWidth) return;
    const applyFocus = () => {
      const mode = activeLayoutMode();
      const box = readClusterBox(clusterEl, mode.prefix);
      const targetScale = Math.min(1, Math.max(0.75, initialScale * fitFactor * 1.45));
      fitted = false;
      factor = Math.max(minimum, Math.min(maximum, targetScale / (initialScale || 1)));
      size();
      const sRect = stage.getBoundingClientRect();
      const pRect = plot.getBoundingClientRect();
      const targetCx = pRect.left + (pRect.width - rightObstacleWidth()) / 2;
      const targetCy = pRect.top + pRect.height / 2;
      const boxCx = box.x + box.width / 2;
      const boxCy = box.y + box.height / 2;
      panX += targetCx - (sRect.left + boxCx * currentScale);
      panY += targetCy - (sRect.top + boxCy * currentScale);
      applyPan();
    };
    if (smooth) animateCamera(applyFocus, 320);
    else applyFocus();
  }

  function onMapClick(event) {
    const clusterToggle = event.target.closest('[data-atlas-toggle-branches]');
    if (clusterToggle) {
      const wasFitted = fitted;
      const flowId = clusterToggle.dataset.atlasToggleBranches;
      const cluster = map.querySelector(`.atlas-cluster[data-cluster-flow="${CSS.escape(flowId)}"]`);
      setAtlasClusterCollapsed(flowId, cluster?.dataset.branchesCollapsed !== 'true', true);
      if (wasFitted) fitView();
      return;
    }
    if (event.target.closest('[data-atlas-branches-all]')) {
      const clusters = [...map.querySelectorAll('.atlas-cluster[data-cluster-flow]')].filter(c =>
        map.querySelector(`[data-atlas-toggle-branches="${CSS.escape(c.dataset.clusterFlow)}"]`)
      );
      const anyCollapsed = clusters.some(c => c.dataset.branchesCollapsed === 'true');
      for (const c of clusters) setAtlasClusterCollapsed(c.dataset.clusterFlow, !anyCollapsed, true);
      fitView();
      return;
    }
    if (event.target.closest('[data-focus-mismatch]')) {
      focusCluster(null, true);
      return;
    }
    if (event.target.closest('[data-flow-toggle-branches]')) {
      setFlowBranchesHidden(map.dataset.flowBranchesHidden !== 'true');
      return;
    }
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
    clearTimeout(hoverIntentTimer);
    hoverIntentTimer = null;
    cancelCameraAnim();

    // Primary drag on a cluster box in Atlas view moves the entire flow cluster + re-routes cross-links
    if (isPrimary && !spaceDown && map.classList.contains('map-atlas') &&
        !event.target.closest('.node, .edge-pill, .atlas-branch-toggle, .fork-options, .path-menu-pop, .canvas-float-tr, .canvas-float-bl, .canvas-float-br')) {
      const clusterEl = event.target.closest('.atlas-cluster[data-cluster-flow]');
      if (clusterEl) {
        const flowId = clusterEl.dataset.clusterFlow;
        const mode = activeLayoutMode();
        const box = readClusterBox(clusterEl, mode.prefix);
        if (Number.isFinite(box.x) && Number.isFinite(box.width)) {
          clusterDrag = {
            id: event.pointerId,
            el: clusterEl,
            flowId,
            mode,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startBox: box,
            baseOffset: { ...(clusterOffsets.get(`${mode.prefix}::${flowId}`) || { dx: 0, dy: 0 }) },
            moved: false
          };
          return;
        }
      }
    }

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

    if (!isMiddle && !spaceDown && event.target.closest('button, a, input, select, .fork-options, .path-menu-pop, .canvas-float-tr, .canvas-float-bl, .canvas-float-br')) return;
    if (isMiddle || spaceDown) event.preventDefault();
    pan = { id: event.pointerId, x: event.clientX, y: event.clientY, startX: panX, startY: panY, moved: false };
    plot.classList.add('is-panning');
    plot.setPointerCapture?.(event.pointerId);
  }
  function onMove(event) {
    if (clusterDrag && event.pointerId === clusterDrag.id) {
      const dx = event.clientX - clusterDrag.startClientX;
      const dy = event.clientY - clusterDrag.startClientY;
      if (!clusterDrag.moved) {
        if (Math.hypot(dx, dy) < 5) return;
        clusterDrag.moved = true;
        clearTrace();
        clusterDrag.el.classList.add('is-dragging');
        plot.classList.add('is-dragging-cluster');
        plot.setPointerCapture?.(event.pointerId);
      }
      const mode = clusterDrag.mode;
      const rawX = clusterDrag.startBox.x + dx / (currentScale || 1);
      const rawY = clusterDrag.startBox.y + dy / (currentScale || 1);
      plot.classList.toggle('is-snapping', Boolean(event.shiftKey));
      const aligned = updateClusterAlignGuides(
        clusterDrag.flowId,
        rawX,
        rawY,
        clusterDrag.startBox.width,
        clusterDrag.startBox.height,
        mode.prefix,
        event.shiftKey
      );
      const stepDx = Math.round(aligned.x - clusterDrag.startBox.x);
      const stepDy = Math.round(aligned.y - clusterDrag.startBox.y);
      const key = `${mode.prefix}::${clusterDrag.flowId}`;
      const nextManual = { dx: clusterDrag.baseOffset.dx + stepDx, dy: clusterDrag.baseOffset.dy + stepDy };
      clusterOffsets.set(key, nextManual);
      const rec = atlasOriginals.get(clusterDrag.flowId);
      if (rec) {
        const packed = atlasPackedShifts.get(key) || { dx: 0, dy: 0 };
        const collapsed = rec.el.dataset.branchesCollapsed === 'true' && Boolean(rec.modes[mode.prefix]?.col);
        applyAtlasClusterShift(rec, mode, packed.dx + nextManual.dx, packed.dy + nextManual.dy, collapsed);
        reanchorAtlasCrossLinks(mode);
      }
      if (resetBtn) resetBtn.hidden = false;
      return;
    }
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
      plot.classList.toggle('is-snapping', Boolean(event.shiftKey));
      const aligned = updateAlignGuides(drag.idx, nextX, nextY, drag.prefix, event.shiftKey);
      nextX = aligned.x;
      nextY = aligned.y;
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
    if (clusterDrag && event.pointerId === clusterDrag.id) {
      const wasMoved = clusterDrag.moved;
      clusterDrag.el.classList.remove('is-dragging');
      plot.classList.remove('is-dragging-cluster', 'is-snapping');
      clearAlignGuides();
      clusterDrag = null;
      if (wasMoved) {
        reanchorAtlasCrossLinks();
        const swallow = e => { e.preventDefault(); e.stopPropagation(); };
        plot.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => plot.removeEventListener('click', swallow, { capture: true }), 80);
      }
      return;
    }
    if (drag && event.pointerId === drag.id) {
      const wasMoved = drag.moved;
      drag.vertex.classList.remove('is-dragging');
      plot.classList.remove('is-dragging-node', 'is-snapping');
      clearAlignGuides();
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
    } else if (!wasMoved && !spaceDown && !map.classList.contains('map-atlas') &&
        (event.target === plot || event.target === stage || event.target === diagram || event.target.classList.contains('wires'))) {
      map.dispatchEvent(new CustomEvent('canvas-blank-click', { bubbles: true }));
    }
  }

  // Trackpad pinch / Ctrl+wheel zooms to cursor; regular wheel pans smoothly
  function onWheel(event) {
    if (event.target.closest('.path-menu-pop, .zoom-help-pop')) return;
    cancelCameraAnim();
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
    if (event.target.closest('.node, .atlas-cluster')) event.preventDefault();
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
    plot.classList.remove('space-pan', 'is-panning', 'is-dragging-node', 'is-dragging-cluster', 'is-snapping');
    clearAlignGuides();
    if (drag) drag.vertex.classList.remove('is-dragging');
    if (clusterDrag) clusterDrag.el.classList.remove('is-dragging');
    pan = null;
    drag = null;
    clusterDrag = null;
  }

  // Hover path-tracing across nodes, connectors, ports, edge pills, and cross-flow links
  let tracedTrack = null;
  let tracedCross = null;
  function clearCrossTrace() {
    if (!tracedCross) return;
    tracedCross = null;
    map.classList.remove('has-cross-trace');
    for (const el of map.querySelectorAll('.is-cross-traced')) el.classList.remove('is-cross-traced');
  }
  function clearTrace() {
    clearCrossTrace();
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
  function setCrossTraceByIdx(idx) {
    const key = 'idx:' + idx;
    if (key === tracedCross) return;
    clearCrossTrace();
    tracedCross = key;
    map.classList.add('has-cross-trace');
    for (const el of map.querySelectorAll(`[data-cross-idx="${CSS.escape(idx)}"]`)) {
      el.classList.add('is-cross-traced');
    }
  }
  function setCrossTraceByFlow(flowId) {
    const key = 'flow:' + flowId;
    if (key === tracedCross) return;
    clearCrossTrace();
    tracedCross = key;
    const esc = CSS.escape(flowId);
    const matching = map.querySelectorAll(`[data-cross-from="${esc}"], [data-cross-to="${esc}"]`);
    if (!matching.length) { tracedCross = null; return; }
    map.classList.add('has-cross-trace');
    for (const el of matching) el.classList.add('is-cross-traced');
  }
  function onPointerOver(event) {
    if (pan || drag?.moved || clusterDrag?.moved) return;
    const crossPill = event.target.closest('.edge-pill-cross[data-cross-idx]');
    if (crossPill) {
      clearTimeout(hoverIntentTimer);
      const idx = crossPill.dataset.crossIdx;
      hoverIntentTimer = setTimeout(() => setCrossTraceByIdx(idx), 70);
      return;
    }
    const clusterHead = event.target.closest('.atlas-cluster-head[data-atlas-flow]');
    if (clusterHead) {
      clearTimeout(hoverIntentTimer);
      const flowId = clusterHead.dataset.atlasFlow;
      hoverIntentTimer = setTimeout(() => setCrossTraceByFlow(flowId), 70);
      return;
    }
    const target = event.target.closest('.node, .edge-pill');
    if (!target) return;
    const firstEncoded = (target.dataset.tracks || '').split(' ')[0];
    const encodedTrack = firstEncoded ? decodeURIComponent(firstEncoded) : '';
    const trackId = map.classList.contains('map-atlas')
      ? (encodedTrack || target.dataset.track || '')
      : (target.dataset.track || encodedTrack);
    if (trackId) {
      clearTimeout(hoverIntentTimer);
      hoverIntentTimer = setTimeout(() => setTrace(trackId), 70);
    }
  }
  function onPointerOut(event) {
    const from = event.target.closest('.node, .edge-pill, .atlas-cluster-head');
    if (!from) return;
    if (event.relatedTarget && from.contains(event.relatedTarget)) return;
    clearTimeout(hoverIntentTimer);
    hoverIntentTimer = null;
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
  const observer = new ResizeObserver(() => { packAtlasClusters(); reanchorAtlasCrossLinks(); size(); reveal(); });
  observer.observe(plot);
  packAtlasClusters();
  reanchorAtlasCrossLinks();
  size();
  let arriveTimer = null;
  function pulseStep(prevFrameId, nextFrameId, trackId = '') {
    clearTimeout(arriveTimer);
    for (const el of map.querySelectorAll('.is-play-step')) el.classList.remove('is-play-step');
    for (const el of map.querySelectorAll('.is-arriving')) el.classList.remove('is-arriving');
    const findVertex = frameId => {
      if (!frameId) return null;
      const escF = CSS.escape(frameId);
      if (trackId) {
        const match = map.querySelector(`.node[data-frame="${escF}"][data-track="${CSS.escape(trackId)}"]`)?.closest('.vertex[data-node-idx]');
        if (match) return match;
      }
      return map.querySelector(`.node[data-frame="${escF}"]`)?.closest('.vertex[data-node-idx]') || null;
    };
    const nextV = findVertex(nextFrameId);
    const prevV = findVertex(prevFrameId);
    if (nextV) {
      nextV.classList.add('is-arriving');
      arriveTimer = setTimeout(() => nextV.classList.remove('is-arriving'), 440);
    }
    if (prevV && nextV) {
      const fIdx = prevV.dataset.nodeIdx, tIdx = nextV.dataset.nodeIdx;
      for (const edge of map.querySelectorAll(`.route-edge[data-from="${fIdx}"][data-to="${tIdx}"]`)) {
        edge.classList.add('is-play-step');
      }
    }
    reveal({ smooth: true });
  }

  function syncSelectedNeighborhood() {
    for (const el of map.querySelectorAll('.is-selected-in, .is-selected-out')) {
      el.classList.remove('is-selected-in', 'is-selected-out');
    }
    if (map.classList.contains('map-atlas')) return;
    const selectedNode = map.querySelector('.node[aria-pressed="true"], .node[aria-current="step"]');
    const v = selectedNode?.closest('.vertex[data-node-idx]');
    if (!v) return;
    const idx = v.dataset.nodeIdx;
    for (const el of map.querySelectorAll(`.route-edge[data-to="${idx}"], .port[data-to="${idx}"], .edge-pill[data-to="${idx}"]`)) {
      el.classList.add('is-selected-in');
    }
    for (const el of map.querySelectorAll(`.route-edge[data-from="${idx}"], .port[data-from="${idx}"], .edge-pill[data-from="${idx}"]`)) {
      el.classList.add('is-selected-out');
    }
  }

  syncSelectedNeighborhood();

  return {
    reveal,
    size,
    fit: fitView,
    focusCluster,
    pulseStep,
    syncSelected: syncSelectedNeighborhood,
    dispose() {
      cancelCameraAnim();
      clearTimeout(hoverIntentTimer);
      clearTimeout(arriveTimer);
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
