export function createFeedbackRuntime() {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[ch]);

  function clamp01(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.max(0, Math.min(1, Math.round(num * 10000) / 10000));
  }

  function hitTestElement(elements, nx, ny) {
    if (!Array.isArray(elements) || !elements.length) return null;
    let best = null;
    let bestScore = Infinity;
    for (const el of elements) {
      const r = el?.r || el?.rect;
      if (!Array.isArray(r) || r.length < 4) continue;
      const [x, y, w, h] = r;
      if (nx >= x && nx <= x + w && ny >= y && ny <= y + h) {
        const area = Math.max(0.00001, w * h);
        const interactive = ['button', 'link', 'textbox', 'combobox', 'checkbox', 'radio'].includes(el.role) ||
          ['button', 'a', 'input', 'select', 'textarea'].includes(el.tag);
        const score = interactive ? area * 0.65 : area;
        if (score < bestScore) {
          bestScore = score;
          best = el;
        }
      }
    }
    return best;
  }

  function buildReproSteps(scenario, frame) {
    if (!scenario || !Array.isArray(scenario.frames) || !frame) return [];
    const idx = scenario.frames.findIndex(item => item.id === frame.id);
    const slice = idx >= 0 ? scenario.frames.slice(0, idx + 1) : [frame];
    return slice.map((item, i) => {
      const trigger = String(item.trigger || '').trim();
      const title = String(item.title || item.id || '').trim();
      if (i === 0) return title || trigger;
      return trigger && trigger !== title ? trigger : title;
    }).filter(Boolean);
  }

  function formatElementBrief(el) {
    if (!el) return '';
    const head = el.role && el.role !== el.tag ? `${el.tag}[role="${el.role}"]` : (el.tag || el.role || 'element');
    const text = String(el.text || el.name || '').trim();
    if (text) return `${head} · "${text.slice(0, 42)}${text.length > 42 ? '…' : ''}"`;
    if (el.selector) return `${head} · ${el.selector}`;
    return head;
  }

  function formatStylesLine(styles) {
    if (!styles || typeof styles !== 'object') return '';
    return Object.entries(styles)
      .filter(([, value]) => value !== undefined && value !== null && String(value).trim() !== '')
      .map(([key, value]) => `${key}: ${value}`)
      .join('; ');
  }

  function formatFeedbackMarkdown(pins, options = {}) {
    const includeResolved = Boolean(options.includeResolved);
    const list = (Array.isArray(pins) ? pins : []).filter(pin => includeResolved || pin.status !== 'resolved');
    if (!list.length) return '';

    const byFlow = new Map();
    for (const pin of list) {
      const key = pin.flowId || 'flow';
      if (!byFlow.has(key)) byFlow.set(key, []);
      byFlow.get(key).push(pin);
    }

    const lines = [];
    const multiFlow = byFlow.size > 1;
    if (multiFlow) lines.push('# Flow Atlas Design Feedback', '');

    for (const [flowId, flowPins] of byFlow) {
      const flowTitle = options.flowTitles?.[flowId] || flowPins[0]?.flowTitle || flowId;
      lines.push(`${multiFlow ? '##' : '#'} Flow Atlas Design Feedback — ${flowTitle} (\`${flowId}\`)`, '');
      const sourceFiles = options.flowSources?.[flowId];
      if (Array.isArray(sourceFiles) && sourceFiles.length) {
        lines.push(`- **Source files:** ${sourceFiles.map(file => `\`${file}\``).join(', ')}`, '');
      }

      const byStep = new Map();
      for (const pin of flowPins) {
        const key = `${pin.scenarioId || 'main'}::${pin.stepId || 'step'}`;
        if (!byStep.has(key)) byStep.set(key, []);
        byStep.get(key).push(pin);
      }

      let pinNum = 1;
      for (const group of byStep.values()) {
        const first = group[0];
        const pathLabel = first.pathTitle || first.scenarioId || 'Main path';
        const stepLabel = first.stepTitle || first.stepId || 'Step';
        lines.push(`### Path: ${pathLabel} (\`${first.scenarioId || 'main'}\`) · Step: ${stepLabel} (\`${first.stepId || 'step'}\`)`);
        const meta = [];
        if (Array.isArray(first.repro) && first.repro.length) meta.push(`**Repro:** ${first.repro.join(' → ')}`);
        if (first.viewport?.width && first.viewport?.height) meta.push(`\`${first.viewport.width}×${first.viewport.height}\``);
        if (first.pageUrl) meta.push(`\`${first.pageUrl}\``);
        if (meta.length) lines.push(`- ${meta.join(' · ')}`);

        for (const pin of group) {
          const statusTag = pin.status === 'resolved' ? ' [resolved]' : '';
          lines.push(`- **Pin #${pinNum++}${statusTag}:** ${String(pin.note || '').replace(/\s+/g, ' ').trim()}`);
          if (pin.element) {
            const parts = [];
            const tag = pin.element.tag || 'element';
            parts.push(pin.element.role && pin.element.role !== tag ? `\`${tag}[role="${pin.element.role}"]\`` : `\`${tag}\``);
            if (pin.element.selector) parts.push(`selector \`${pin.element.selector}\``);
            const label = String(pin.element.text || pin.element.name || '').trim();
            if (label) parts.push(`text "${label.replace(/"/g, '\\"')}"`);
            lines.push(`  - **Element:** ${parts.join(' · ')}`);
            const styleStr = formatStylesLine(pin.element.styles);
            if (styleStr) lines.push(`  - **Styles:** \`${styleStr}\``);
            if (pin.element.source) lines.push(`  - **Source hint:** \`${pin.element.source}\``);
          }
          const px = Math.round(clamp01(pin.x) * 100);
          const py = Math.round(clamp01(pin.y) * 100);
          lines.push(`  - **Position:** (${px}%, ${py}%) of captured region · Pin ID \`${pin.id}\``);
          if (pin.resolution) lines.push(`  - **Resolution:** ${pin.resolution}`);
        }
        lines.push('');
      }
    }

    const flowIds = [...byFlow.keys()].filter(Boolean);
    const verifyCmd = flowIds.length === 1 ? `npx flow-atlas capture ${flowIds[0]}` : 'npx flow-atlas capture';
    lines.push('### Verification');
    lines.push(`After applying fixes, run \`${verifyCmd}\` and review the updated screens in Flow Atlas.`);
    return lines.join('\n').trim() + '\n';
  }

  function pinCountMap(pins, flowId) {
    const counts = new Map();
    for (const pin of Array.isArray(pins) ? pins : []) {
      if (pin.status === 'resolved') continue;
      if (flowId && pin.flowId !== flowId) continue;
      const exactKey = `${pin.scenarioId || ''}::${pin.stepId || ''}`;
      counts.set(exactKey, (counts.get(exactKey) || 0) + 1);
      if (pin.stepId) {
        const stepKey = `*::${pin.stepId}`;
        counts.set(stepKey, (counts.get(stepKey) || 0) + 1);
      }
    }
    return counts;
  }

  function countNodeOpenPins(counts, tracks, stepId) {
    if (!(counts instanceof Map) || !stepId) return 0;
    const list = Array.isArray(tracks) && tracks.length ? tracks : [''];
    let total = 0;
    const seen = new Set();
    for (const trackId of list) {
      if (seen.has(trackId)) continue;
      seen.add(trackId);
      total += counts.get(`${trackId}::${stepId}`) || 0;
    }
    return total;
  }

  function mountPinLightbox(dialog, callbacks = {}) {
    if (!dialog) return null;
    const titleEl = dialog.querySelector('#dialog-title');
    const pathEl = dialog.querySelector('#dialog-path');
    const closeBtn = dialog.querySelector('#close-dialog');
    const stepNav = dialog.querySelector('#lightbox-step-nav');
    const stepPrev = dialog.querySelector('#lightbox-step-prev');
    const stepPos = dialog.querySelector('#lightbox-step-pos');
    const stepNext = dialog.querySelector('#lightbox-step-next');
    const pinToggle = dialog.querySelector('#lightbox-pin-toggle');
    const stage = dialog.querySelector('#lightbox-stage');
    const imgWrap = dialog.querySelector('#lightbox-img-wrap');
    const img = dialog.querySelector('#large-image');
    const hoverBox = dialog.querySelector('#pin-hover-box');
    const hoverTip = dialog.querySelector('#pin-hover-tip');
    const markersEl = dialog.querySelector('#pin-markers');
    const rail = dialog.querySelector('#pin-rail');
    const railDetails = dialog.querySelector('#pin-rail-details');
    const emptyShot = dialog.querySelector('#pin-rail-empty-shot');
    const railStatus = dialog.querySelector('#pin-rail-status');
    const railFoot = dialog.querySelector('#pin-rail-foot');
    const composer = dialog.querySelector('#pin-composer');
    const composerTarget = dialog.querySelector('#pin-composer-target');
    const composerInput = dialog.querySelector('#pin-note-input');
    const composerSave = dialog.querySelector('#pin-save-btn');
    const composerCancel = dialog.querySelector('#pin-cancel-btn');
    const listEl = dialog.querySelector('#pin-list');
    const sendFlowBtn = dialog.querySelector('#pin-send-all');
    const copyFlowBtn = dialog.querySelector('#pin-copy-all');
    const pinModeHint = dialog.querySelector('#pin-mode-hint');

    let ctx = null;
    let pinMode = true;
    let draft = null;
    let selectedPinId = null;
    let editingPinId = null;
    let saving = false;
    let statusTimer = null;

    function flashStatus(text) {
      if (!railStatus || !text) return;
      railStatus.textContent = text;
      railStatus.hidden = false;
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { railStatus.hidden = true; }, 2200);
    }

    function flashButton(btn, label) {
      if (!btn) return;
      const original = btn.textContent;
      btn.textContent = label;
      btn.dataset.flashing = 'true';
      setTimeout(() => {
        delete btn.dataset.flashing;
        if (btn === copyFlowBtn) renderPins();
        else btn.textContent = original;
      }, 1500);
    }

    function currentPins() {
      if (!ctx || typeof callbacks.getPins !== 'function') return [];
      return callbacks.getPins(ctx) || [];
    }

    function setHoverElement(el, showTip = true) {
      if (!hoverBox || !hoverTip) return;
      const r = el?.r || el?.rect;
      if (!el || !Array.isArray(r) || r.length < 4) {
        hoverBox.hidden = true;
        hoverTip.hidden = true;
        return;
      }
      hoverBox.style.left = (r[0] * 100) + '%';
      hoverBox.style.top = (r[1] * 100) + '%';
      hoverBox.style.width = (r[2] * 100) + '%';
      hoverBox.style.height = (r[3] * 100) + '%';
      hoverBox.hidden = false;
      if (!showTip) {
        hoverTip.hidden = true;
        return;
      }
      hoverTip.textContent = formatElementBrief(el);
      hoverTip.style.left = Math.min(82, Math.max(2, r[0] * 100)) + '%';
      hoverTip.style.top = (r[1] > 0.08 ? Math.max(1, r[1] * 100 - 1) : Math.min(94, (r[1] + r[3]) * 100 + 1)) + '%';
      hoverTip.dataset.below = String(r[1] <= 0.08);
      hoverTip.hidden = false;
    }

    function updateStepNavUI() {
      if (!stepNav) return;
      const hasSteps = Boolean(ctx && Number.isInteger(ctx.stepIndex) && ctx.stepTotal > 1);
      stepNav.hidden = !hasSteps;
      if (!hasSteps) return;
      if (stepPos) stepPos.textContent = `${ctx.stepIndex + 1} / ${ctx.stepTotal}`;
      if (stepPrev) stepPrev.disabled = ctx.stepIndex <= 0;
      if (stepNext) stepNext.disabled = ctx.stepIndex >= ctx.stepTotal - 1;
    }

    function updatePinModeUI() {
      const canPin = Boolean(ctx?.pinnable && ctx?.src);
      if (pinToggle) {
        pinToggle.hidden = !canPin;
        pinToggle.setAttribute('aria-pressed', String(pinMode));
        pinToggle.textContent = 'Feedback';
        pinToggle.title = pinMode ? 'Feedback mode on — click the screen to leave feedback' : 'Feedback mode off — click to leave feedback';
        pinToggle.setAttribute('aria-label', pinMode ? 'Disable feedback mode' : 'Enable feedback mode');
      }
      if (stage) stage.dataset.pinMode = canPin && pinMode ? 'on' : 'off';
      if (rail) rail.hidden = !ctx?.pinnable;
      if (pinModeHint) {
        pinModeHint.textContent = canPin && !pinMode ? 'Feedback mode is off.' : '';
        pinModeHint.hidden = !pinModeHint.textContent;
      }
      if (!pinMode || !canPin) {
        setHoverElement(null);
      }
    }

    function renderPins() {
      const pins = currentPins();
      const openCount = pins.filter(p => p.status !== 'resolved').length;
      const allOpen = typeof callbacks.getFlowOpenCount === 'function' ? callbacks.getFlowOpenCount(ctx) : openCount;
      const agent = typeof callbacks.getAgentState === 'function' ? callbacks.getAgentState() : null;
      const agentConnected = agent?.mode === 'connected';
      const activePinSet = new Set(agent?.activePinIds || []);
      if (sendFlowBtn) {
        sendFlowBtn.hidden = !agentConnected;
        sendFlowBtn.disabled = allOpen === 0 || Boolean(agent?.running);
        sendFlowBtn.textContent = agent?.running
          ? 'Fixing…'
          : allOpen > 0
            ? `Send to ${agent?.label || 'Agent'} (${allOpen})`
            : `Send to ${agent?.label || 'Agent'}`;
      }
      if (copyFlowBtn && !copyFlowBtn.dataset.flashing) {
        copyFlowBtn.className = agentConnected ? 'text-button' : 'primary-action';
        copyFlowBtn.disabled = allOpen === 0;
        copyFlowBtn.textContent = agentConnected
          ? 'Copy'
          : allOpen > 0 ? `Copy for Agent (${allOpen})` : 'Copy for Agent';
      }
      if (railFoot) railFoot.hidden = allOpen === 0;

      if (markersEl) {
        const items = pins.map((pin, idx) => {
          const isSelected = pin.id === selectedPinId;
          const isResolved = pin.status === 'resolved';
          return `<button type="button" class="pin-dot${isSelected ? ' is-selected' : ''}${isResolved ? ' is-resolved' : ''}" data-pin-marker="${esc(pin.id)}" style="left:${clamp01(pin.x) * 100}%;top:${clamp01(pin.y) * 100}%" aria-label="Feedback ${idx + 1}: ${esc(pin.note)}" title="${esc(pin.note)}">${idx + 1}</button>`;
        });
        if (draft) {
          items.push(`<span class="pin-dot is-draft" style="left:${clamp01(draft.x) * 100}%;top:${clamp01(draft.y) * 100}%" aria-hidden="true">+</span>`);
        }
        markersEl.innerHTML = items.join('');
      }

      if (composer) {
        composer.hidden = !draft;
        if (draft && composerTarget) {
          composerTarget.textContent = draft.element
            ? formatElementBrief(draft.element)
            : `Position (${Math.round(draft.x * 100)}%, ${Math.round(draft.y * 100)}%)`;
        }
      }

      if (listEl) {
        if (!pins.length && !draft) {
          listEl.innerHTML = '<p class="pin-empty">Click the screen to leave feedback.</p>';
        } else {
          const pinHeader = pins.length
            ? `<div class="pin-list-head"><span>Feedback</span><span>${openCount ? `${openCount} open` : `${pins.length} resolved`}</span></div>`
            : '';
          listEl.innerHTML = pinHeader + pins.map((pin, idx) => {
            const isSelected = pin.id === selectedPinId;
            const isResolved = pin.status === 'resolved';
            const isEditing = pin.id === editingPinId;
            const isFixing = activePinSet.has(pin.id);
            const elBrief = pin.element ? formatElementBrief(pin.element) : `(${Math.round(pin.x * 100)}%, ${Math.round(pin.y * 100)}%)`;
            const sendBtn = agentConnected && !isResolved
              ? `<button type="button" class="pin-mini-btn" data-pin-send="${esc(pin.id)}"${isFixing ? ' disabled' : ''}>${isFixing ? 'Fixing…' : 'Send'}</button>`
              : '';
            const resolutionHtml = isResolved && pin.resolution
              ? `<p class="drawer-pin-resolution">${esc(pin.resolution)}</p>`
              : '';
            const body = isEditing
              ? `<div class="pin-edit-box"><textarea class="pin-edit-input" data-pin-edit-input="${esc(pin.id)}" rows="3">${esc(pin.note)}</textarea><div class="pin-card-actions"><button type="button" class="primary-action" data-pin-save-edit="${esc(pin.id)}">Save</button><button type="button" class="text-button" data-pin-cancel-edit>Cancel</button></div></div>`
              : `<p class="pin-note">${esc(pin.note)}</p>${resolutionHtml}
                 <div class="pin-card-actions">
                   ${sendBtn}
                   <button type="button" class="pin-mini-btn" data-pin-toggle-status="${esc(pin.id)}">${isResolved ? 'Reopen' : 'Resolve'}</button>
                   <button type="button" class="pin-mini-btn" data-pin-edit="${esc(pin.id)}">Edit</button>
                   <button type="button" class="pin-mini-btn" data-pin-copy="${esc(pin.id)}">Copy</button>
                   <button type="button" class="pin-mini-btn is-danger" data-pin-delete="${esc(pin.id)}">Delete</button>
                 </div>`;
            return `<article class="pin-card${isSelected ? ' is-selected' : ''}${isResolved ? ' is-resolved' : ''}" data-pin-card="${esc(pin.id)}">
              <div class="pin-card-head">
                <span class="pin-badge">${idx + 1}</span>
                <span class="pin-el-pill" title="${esc(pin.element?.selector || elBrief)}">${esc(elBrief)}</span>
                ${isResolved ? '<span class="pin-state-tag">Resolved</span>' : ''}
              </div>
              ${body}
            </article>`;
          }).join('');
        }
      }

      if (draft?.element) {
        setHoverElement(draft.element, false);
      } else if (selectedPinId) {
        const selected = pins.find(p => p.id === selectedPinId);
        if (selected?.element) setHoverElement(selected.element, false);
        else setHoverElement(null);
      } else {
        setHoverElement(null);
      }
    }

    function cancelDraft() {
      draft = null;
      if (composerInput) composerInput.value = '';
      setHoverElement(null);
      renderPins();
    }

    async function saveDraft() {
      if (!draft || saving || !ctx) return;
      const note = String(composerInput?.value || '').trim();
      if (!note) {
        composerInput?.focus();
        return;
      }
      saving = true;
      if (composerSave) composerSave.disabled = true;
      try {
        const el = draft.element ? {
          tag: draft.element.tag,
          ...(draft.element.role ? { role: draft.element.role } : {}),
          ...(draft.element.selector ? { selector: draft.element.selector } : {}),
          ...(draft.element.text ? { text: draft.element.text } : {}),
          ...(draft.element.r ? { rect: draft.element.r } : {}),
          ...(draft.element.styles ? { styles: draft.element.styles } : {}),
          ...(draft.element.source ? { source: draft.element.source } : {})
        } : null;
        const created = await callbacks.onCreatePin?.({
          flowId: ctx.flowId,
          flowTitle: ctx.flowTitle,
          scenarioId: ctx.scenarioId,
          pathTitle: ctx.pathTitle,
          stepId: ctx.stepId,
          stepTitle: ctx.stepTitle,
          pageUrl: ctx.pageUrl || '',
          viewport: ctx.viewport || null,
          repro: ctx.repro || [],
          x: draft.x,
          y: draft.y,
          note,
          element: el
        });
        draft = null;
        if (composerInput) composerInput.value = '';
        if (created?.id) {
          selectedPinId = created.id;
          flashStatus('Feedback saved');
        }
        renderPins();
      } finally {
        saving = false;
        if (composerSave) composerSave.disabled = false;
      }
    }

    pinToggle?.addEventListener('click', () => {
      pinMode = !pinMode;
      if (!pinMode) cancelDraft();
      updatePinModeUI();
    });

    railDetails?.addEventListener('click', event => {
      const btn = event.target.closest('[data-lightbox-branch]');
      if (!btn || !ctx) return;
      callbacks.onBranchJump?.({
        scenarioId: btn.dataset.branchCase || '',
        nextFrameId: btn.dataset.branchStep || '',
        targetId: btn.dataset.branchTarget || ''
      }, ctx);
    });

    imgWrap?.addEventListener('pointermove', event => {
      if (!ctx?.pinnable || !pinMode || draft) return;
      if (event.target.closest('.pin-dot')) return;
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = clamp01((event.clientX - rect.left) / rect.width);
      const ny = clamp01((event.clientY - rect.top) / rect.height);
      const hit = hitTestElement(ctx.elements, nx, ny);
      setHoverElement(hit);
    });

    imgWrap?.addEventListener('pointerleave', () => {
      if (draft?.element) { setHoverElement(draft.element, false); return; }
      if (selectedPinId) {
        const selected = currentPins().find(p => p.id === selectedPinId);
        if (selected?.element) { setHoverElement(selected.element, false); return; }
      }
      setHoverElement(null);
    });

    imgWrap?.addEventListener('click', event => {
      const marker = event.target.closest('[data-pin-marker]');
      if (marker) {
        event.stopPropagation();
        draft = null;
        selectedPinId = marker.dataset.pinMarker;
        editingPinId = null;
        renderPins();
        const card = listEl?.querySelector(`[data-pin-card="${CSS.escape(selectedPinId)}"]`);
        card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        return;
      }
      if (!ctx?.pinnable || !pinMode) return;
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      const nx = clamp01((event.clientX - rect.left) / rect.width);
      const ny = clamp01((event.clientY - rect.top) / rect.height);
      const hit = hitTestElement(ctx.elements, nx, ny);
      draft = { x: nx, y: ny, element: hit };
      selectedPinId = null;
      editingPinId = null;
      renderPins();
      composerInput?.focus();
    });

    composerSave?.addEventListener('click', () => { void saveDraft(); });
    composerCancel?.addEventListener('click', cancelDraft);
    composerInput?.addEventListener('keydown', event => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void saveDraft();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        cancelDraft();
      }
    });

    listEl?.addEventListener('click', async event => {
      const btn = event.target.closest('button');
      const card = event.target.closest('[data-pin-card]');
      if (!btn && card) {
        selectedPinId = card.dataset.pinCard;
        draft = null;
        renderPins();
        return;
      }
      if (!btn) return;
      if (btn.dataset.pinToggleStatus) {
        const id = btn.dataset.pinToggleStatus;
        const pin = currentPins().find(p => p.id === id);
        if (!pin) return;
        const nextStatus = pin.status === 'resolved' ? 'open' : 'resolved';
        await callbacks.onUpdatePin?.(id, { status: nextStatus });
        renderPins();
        return;
      }
      if (btn.dataset.pinEdit) {
        editingPinId = btn.dataset.pinEdit;
        selectedPinId = editingPinId;
        renderPins();
        listEl.querySelector(`[data-pin-edit-input="${CSS.escape(editingPinId)}"]`)?.focus();
        return;
      }
      if (btn.hasAttribute('data-pin-cancel-edit')) {
        editingPinId = null;
        renderPins();
        return;
      }
      if (btn.dataset.pinSaveEdit) {
        const id = btn.dataset.pinSaveEdit;
        const input = listEl.querySelector(`[data-pin-edit-input="${CSS.escape(id)}"]`);
        const note = String(input?.value || '').trim();
        if (!note) { input?.focus(); return; }
        await callbacks.onUpdatePin?.(id, { note });
        editingPinId = null;
        renderPins();
        return;
      }
      if (btn.dataset.pinSend) {
        const pin = currentPins().find(p => p.id === btn.dataset.pinSend);
        if (pin && await callbacks.onSendPin?.(pin)) {
          const agent = typeof callbacks.getAgentState === 'function' ? callbacks.getAgentState() : null;
          flashStatus(`Sent to ${agent?.label || 'agent'}`);
          renderPins();
        }
        return;
      }
      if (btn.dataset.pinCopy) {
        const pin = currentPins().find(p => p.id === btn.dataset.pinCopy);
        if (pin) {
          await callbacks.onCopyPin?.(pin);
          flashButton(btn, 'Copied ✓');
          flashStatus('Feedback copied for Agent');
        }
        return;
      }
      if (btn.dataset.pinDelete) {
        const id = btn.dataset.pinDelete;
        if (selectedPinId === id) selectedPinId = null;
        if (editingPinId === id) editingPinId = null;
        await callbacks.onDeletePin?.(id);
        flashStatus('Feedback deleted');
        renderPins();
      }
    });

    sendFlowBtn?.addEventListener('click', async () => {
      if (!ctx) return;
      if (await callbacks.onSendFlow?.(ctx)) {
        const agent = typeof callbacks.getAgentState === 'function' ? callbacks.getAgentState() : null;
        flashStatus(`Sent open feedback to ${agent?.label || 'agent'}`);
        renderPins();
      }
    });

    copyFlowBtn?.addEventListener('click', async () => {
      if (!ctx) return;
      await callbacks.onCopyFlow?.(ctx);
      flashButton(copyFlowBtn, 'Copied ✓');
      flashStatus('Open feedback copied for Agent');
    });

    stepPrev?.addEventListener('click', () => {
      if (ctx) callbacks.onStepMove?.(-1, ctx);
    });
    stepNext?.addEventListener('click', () => {
      if (ctx) callbacks.onStepMove?.(1, ctx);
    });

    dialog.addEventListener('keydown', event => {
      if (!dialog.open || !ctx || draft || editingPinId) return;
      if (event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.target.closest('input, textarea, select, [contenteditable]')) return;
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        callbacks.onStepMove?.(-1, ctx);
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        callbacks.onStepMove?.(1, ctx);
      }
    });

    closeBtn?.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
    dialog.addEventListener('close', () => {
      draft = null;
      editingPinId = null;
      if (railStatus) railStatus.hidden = true;
      setHoverElement(null);
    });

    return {
      open(nextCtx) {
        ctx = nextCtx;
        draft = null;
        editingPinId = null;
        selectedPinId = nextCtx.focusPinId || null;
        const hasImg = Boolean(nextCtx.src);
        if (typeof nextCtx.pinMode === 'boolean') pinMode = nextCtx.pinMode && hasImg;
        else pinMode = Boolean(nextCtx.pinnable && hasImg);
        if (imgWrap) imgWrap.hidden = !hasImg;
        if (emptyShot) emptyShot.hidden = hasImg;
        if (img) {
          if (hasImg) {
            const prevSrc = img.getAttribute('src');
            img.src = nextCtx.src;
            img.alt = nextCtx.title || 'Captured screen';
            if (dialog.open && prevSrc && prevSrc !== nextCtx.src) {
              img.classList.remove('is-swapping');
              void img.offsetWidth;
              img.classList.add('is-swapping');
            }
          } else {
            img.removeAttribute('src');
            img.alt = '';
          }
        }
        const checks = Array.isArray(nextCtx.checks) ? nextCtx.checks : [];
        const failedChecks = checks.filter(c => !c.passed);
        if (railDetails) {
          const detailsParts = [];
          const statusVal = nextCtx.status === 'mismatch' ? 'mismatch' : nextCtx.status === 'unverified' ? 'unverified' : '';
          const statusLabel = statusVal === 'mismatch' ? 'Needs review' : statusVal === 'unverified' ? 'Unverified' : '';
          if (statusVal) {
            detailsParts.push(`<div class="pin-rail-meta-row"><span class="inspector-status" data-status="${esc(statusVal)}">${esc(statusLabel)}</span></div>`);
          }
          const changes = Array.isArray(nextCtx.changes) ? nextCtx.changes.filter(Boolean) : [];
          if (changes.length) {
            const changeInner = changes.slice(0, 2).map(ch =>
              `<div class="change-item"><small>${esc(ch.name)}</small><div><s>${esc(ch.from)}</s><span aria-hidden="true">→</span><strong>${esc(ch.to)}</strong></div></div>`
            ).join('');
            detailsParts.push(`<div class="change-strip">${changeInner}</div>`);
          }
          if (nextCtx.status === 'mismatch' || nextCtx.reason || failedChecks.length) {
            const failList = failedChecks.length
              ? `<ul class="checks">${failedChecks.map(c => `<li class="is-fail"><strong>! ${esc(c.label)}</strong> · Expected ${esc(c.expected)} · Observed ${esc(c.actual || 'empty')}</li>`).join('')}</ul>`
              : '';
            detailsParts.push(`<div class="failure-card" role="alert"><div class="failure-card-head"><span>Needs review</span><span>${checks.length ? `${checks.filter(c => c.passed).length} of ${checks.length} checks` : ''}</span></div>${nextCtx.reason ? `<p class="reason">${esc(nextCtx.reason)}</p>` : ''}${failList}</div>`);
          }
          const branches = Array.isArray(nextCtx.branches) ? nextCtx.branches : [];
          if (branches.length) {
            const branchBtns = branches.map(b =>
              `<button type="button" class="inspector-branch-btn" data-lightbox-branch data-branch-case="${esc(b.scenarioId || '')}" data-branch-step="${esc(b.nextFrameId || '')}" data-branch-target="${esc(b.targetId || '')}" title="${esc(b.scenarioTitle || b.label)}"><span aria-hidden="true">↳</span><span>${esc(b.label)}</span></button>`
            ).join('');
            detailsParts.push(`<div class="pin-rail-branches"><span class="pin-rail-sublabel">Branches</span><div class="pin-rail-branch-list">${branchBtns}</div></div>`);
          }
          railDetails.innerHTML = detailsParts.join('');
          railDetails.hidden = !detailsParts.length;
        }
        if (titleEl) titleEl.textContent = nextCtx.title || 'State capture';
        if (pathEl) {
          const pathLabel = nextCtx.pathTitle && nextCtx.pathTitle !== nextCtx.title ? nextCtx.pathTitle : '';
          pathEl.textContent = pathLabel ? '· ' + pathLabel : '';
          pathEl.hidden = !pathLabel;
        }
        dialog.classList.toggle('has-pin-rail', Boolean(nextCtx.pinnable));
        updateStepNavUI();
        updatePinModeUI();
        renderPins();
        if (!dialog.open) {
          dialog.showModal();
          if (!selectedPinId) closeBtn?.focus();
        }
        if (selectedPinId) {
          const card = listEl?.querySelector(`[data-pin-card="${CSS.escape(selectedPinId)}"]`);
          card?.scrollIntoView({ block: 'nearest' });
        }
      },
      refresh() {
        if (dialog.open && ctx) renderPins();
      },
      isOpen() {
        return dialog.open;
      }
    };
  }

  function toBase64Url(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    }
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(str) {
    const clean = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    if (!clean || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) return null;
    const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function extractPinsToken(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return '';
    if (text.startsWith('flow-atlas-pins:')) {
      const candidate = text.slice('flow-atlas-pins:'.length).trim();
      return /^(z1|u1)\.[A-Za-z0-9_-]+$/.test(candidate) ? candidate : '';
    }
    const queryMatch = /(?:^|[#&?])pins=([A-Za-z0-9._-]+)/.exec(text);
    if (queryMatch && /^(z1|u1)\.[A-Za-z0-9_-]+$/.test(queryMatch[1])) return queryMatch[1];
    return /^(z1|u1)\.[A-Za-z0-9_-]+$/.test(text) ? text : '';
  }

  async function encodePinsToken(pins) {
    const clean = (Array.isArray(pins) ? pins : []).map(pin => {
      const copy = { ...pin };
      if (!copy.resolution) delete copy.resolution;
      return copy;
    });
    const bytes = new TextEncoder().encode(JSON.stringify({ v: 1, pins: clean }));
    if (typeof CompressionStream === 'function') {
      try {
        const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const compressed = new Uint8Array(await new Response(stream).arrayBuffer());
        return 'z1.' + toBase64Url(compressed);
      } catch {}
    }
    return 'u1.' + toBase64Url(bytes);
  }

  async function decodePinsToken(raw) {
    const text = String(raw ?? '').trim();
    if (!text) return null;
    try {
      if (text.startsWith('{') || text.startsWith('[')) {
        const parsed = JSON.parse(text);
        return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.pins) ? parsed.pins : null);
      }
      const token = extractPinsToken(text);
      if (!token) return null;
      const dot = token.indexOf('.');
      if (dot < 0) return null;
      const version = token.slice(0, dot);
      const bytes = fromBase64Url(token.slice(dot + 1));
      if (!bytes) return null;
      const maxBytes = 512 * 1024;
      let jsonBytes;
      if (version === 'z1') {
        if (typeof DecompressionStream !== 'function') return null;
        const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        const chunks = [];
        let total = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {});
            return null;
          }
          chunks.push(value);
        }
        jsonBytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          jsonBytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
      } else if (version === 'u1') {
        if (bytes.byteLength > maxBytes) return null;
        jsonBytes = bytes;
      } else {
        return null;
      }
      const parsed = JSON.parse(new TextDecoder().decode(jsonBytes));
      return Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.pins) ? parsed.pins : null);
    } catch {
      return null;
    }
  }

  return {
    clamp01,
    hitTestElement,
    buildReproSteps,
    formatElementBrief,
    formatStylesLine,
    formatFeedbackMarkdown,
    pinCountMap,
    countNodeOpenPins,
    extractPinsToken,
    encodePinsToken,
    decodePinsToken,
    mountPinLightbox
  };
}

const runtime = createFeedbackRuntime();
export const {
  clamp01,
  hitTestElement,
  buildReproSteps,
  formatElementBrief,
  formatStylesLine,
  formatFeedbackMarkdown,
  pinCountMap,
  countNodeOpenPins,
  extractPinsToken,
  encodePinsToken,
  decodePinsToken,
  mountPinLightbox
} = runtime;

export function buildHitMapStore(paths, imageIds) {
  const store = {};
  for (const path of paths || []) {
    for (const frame of path.frames || []) {
      const imgId = imageIds?.get(frame.image);
      if (imgId && !store[imgId] && Array.isArray(frame.elements) && frame.elements.length) {
        store[imgId] = frame.elements;
      }
    }
  }
  return JSON.stringify(store).replace(/</g, '\\u003c');
}

export const offlinePinStyles = `
#feedback-btn{display:inline-flex;align-items:center;gap:6px;background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:550}
#feedback-btn:hover{background:var(--hover)}
.pin-count-pill{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:18px;padding:0 5px;border-radius:999px;background:var(--warn-dot);color:#111;font-family:var(--font-mono);font-size:10px;font-weight:700;line-height:1}
.dialog-title-group{display:flex;align-items:baseline;gap:8px;min-width:0}
.dialog-path{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dialog-head-actions{display:inline-flex;align-items:center;gap:8px;flex:none}
.lightbox-step-nav{display:inline-flex;align-items:center;gap:16px;margin-top:4px}
.lightbox-step-nav button{padding:4px 8px!important;border-radius:7px!important;border:0!important;background:transparent!important;color:var(--muted)!important;font-size:12.5px!important;font-weight:500!important;line-height:1.2}
.lightbox-step-nav button:hover:not(:disabled){color:var(--ink)!important;background:var(--hover)!important}
.lightbox-step-nav button:disabled{opacity:.32;cursor:not-allowed}
.lightbox-step-nav span{font-family:var(--font-mono);font-size:11px;color:var(--subtle)}
.pin-rail-status{margin:0 14px 8px;padding:6px 10px;border-radius:8px;background:var(--ok-bg);border:1px solid var(--ok-border);color:var(--ok-ink);font-size:11.5px;font-weight:550;text-align:center}
.pin-toggle-btn{min-height:28px;padding:0 9px!important;font-size:12px!important;font-weight:500;background:transparent;color:var(--muted);border:1px solid var(--line)}
.pin-toggle-btn:hover{color:var(--ink);border-color:var(--line-strong)}
.pin-toggle-btn[aria-pressed="true"]{background:var(--raised);border-color:var(--line-strong);color:var(--ink);font-weight:550}
#lightbox.has-pin-rail{width:min(1220px,95vw)}
.lightbox-body{display:grid;grid-template-columns:minmax(0,1fr);max-height:calc(92dvh - 57px)}
#lightbox.has-pin-rail .lightbox-body{grid-template-columns:minmax(0,1fr) 296px}
.lightbox-stage{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:18px;background:var(--raised);min-width:0;min-height:0;overflow:auto}
:root[data-theme="dark"] .lightbox-stage{background:#0c0c0d}
.lightbox-img-wrap{position:relative;display:inline-block;line-height:0;max-width:100%;user-select:none}
.lightbox-stage[data-pin-mode="on"] .lightbox-img-wrap{cursor:crosshair}
.lightbox-img-wrap img{display:block;max-height:68dvh;max-width:100%;width:auto;height:auto;border-radius:8px;border:1px solid var(--line-strong);box-shadow:0 4px 20px rgba(0,0,0,.07)}
.pin-empty-shot{margin:24px 0;font-size:13px;color:var(--muted)}
.pin-hover-box{position:absolute;pointer-events:none;z-index:2;border:2px solid var(--info-dot);background:rgba(59,130,246,.14);border-radius:4px}
.pin-hover-tip{position:absolute;pointer-events:none;z-index:4;transform:translateY(-100%);padding:3px 8px;border-radius:6px;background:#111;color:#fff;border:1px solid rgba(255,255,255,.16);font-family:var(--font-mono);font-size:11px;line-height:1.3;white-space:nowrap;max-width:300px;overflow:hidden;text-overflow:ellipsis}
.pin-hover-tip[data-below="true"]{transform:translateY(0)}
.pin-markers{position:absolute;inset:0;pointer-events:none;z-index:3}
.pin-dot{position:absolute;pointer-events:auto;transform:translate(-50%,-50%);width:24px;height:24px;min-width:24px;min-height:24px;padding:0;border-radius:999px;border:2px solid #fff;background:var(--warn-dot);color:#111;font-family:var(--font-mono);font-size:11px;font-weight:700;display:grid;place-items:center;box-shadow:0 3px 10px rgba(0,0,0,.4)}
.pin-dot.is-selected{background:var(--info-dot);color:#fff;box-shadow:0 0 0 4px rgba(59,130,246,.35),0 4px 12px rgba(0,0,0,.45)}
.pin-dot.is-resolved{background:var(--ok-dot);color:#052e16;opacity:.82}
.pin-dot.is-draft{background:var(--info-dot);color:#fff}
.pin-mode-hint{margin:0;font-size:11.5px;color:var(--muted);text-align:center}
.pin-rail{display:flex;flex-direction:column;min-height:0;border-left:1px solid var(--line);background:var(--panel)}
.pin-rail-details{display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-bottom:1px solid var(--line);max-height:34dvh;overflow-y:auto}
.pin-rail-meta-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
.pin-rail-details .change-strip{display:flex;flex-direction:column;gap:6px;padding:7px 9px;border-radius:8px;background:var(--raised);border:1px solid var(--line)}
.pin-rail-details .change-item{display:flex;flex-direction:column;gap:3px}
.pin-rail-details .change-item small{font:10px/1.2 var(--font-mono);text-transform:uppercase;letter-spacing:.04em;color:var(--subtle)}
.pin-rail-details .change-item>div{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:11px}
.pin-rail-details .change-strip s{font-family:var(--font-mono);font-size:10.5px;color:var(--muted);padding:1px 5px;border-radius:4px;background:var(--panel);border:1px solid var(--line)}
.pin-rail-details .change-strip strong{font-family:var(--font-mono);font-size:10.5px;font-weight:600;color:var(--inv-ink);background:var(--inv-bg);padding:1px 6px;border-radius:4px}
.pin-rail-details .failure-card{margin:0;padding:8px 10px;border-radius:8px;background:var(--err-bg);border:1px solid var(--err-border);color:var(--err-ink);font-size:11.5px}
.pin-rail-details .failure-card-head{display:flex;align-items:center;justify-content:space-between;gap:6px;font-weight:650;margin-bottom:3px}
.pin-rail-details .failure-card .reason{margin:0 0 4px;color:var(--err-ink);font-size:11.5px}
.pin-rail-details .failure-card .checks{list-style:none;padding:0;margin:4px 0 0;display:flex;flex-direction:column;gap:4px;font-size:11px}
.pin-rail-branches{display:flex;flex-direction:column;gap:6px}
.pin-rail-sublabel{font:11px/1.3 var(--font-sans);text-transform:none;letter-spacing:0;color:var(--subtle);font-weight:500}
.pin-rail-branch-list{display:flex;flex-wrap:wrap;gap:5px}
.pin-rail-details .inspector-branch-btn{display:inline-flex;align-items:center;gap:5px;max-width:100%;padding:3px 8px;border-radius:7px;border:1px solid var(--line);background:transparent;color:var(--muted);font-size:11.5px;font-weight:500;cursor:pointer}
.pin-rail-details .inspector-branch-btn:hover{border-color:var(--line-strong);background:var(--hover);color:var(--ink)}
#lightbox[open]{animation:lightbox-in .18s cubic-bezier(.16,1,.3,1)}
#lightbox[open]::backdrop{animation:backdrop-in .18s ease}
#large-image.is-swapping{animation:img-swap .16s ease}
@keyframes lightbox-in{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:none}}
@keyframes backdrop-in{from{opacity:0}to{opacity:1}}
@keyframes img-swap{from{opacity:.35;transform:translateX(6px)}to{opacity:1;transform:none}}
.pin-rail-context{font-size:12px;font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pin-rail-count{font-family:var(--font-mono);font-size:11px;color:var(--muted);flex:none}
.pin-composer{padding:12px 14px;border-bottom:1px solid var(--line);background:var(--raised);display:flex;flex-direction:column;gap:8px}
.pin-composer-target-row{display:flex;align-items:center;gap:6px;min-width:0}
.pin-composer-label{font-size:11px;font-weight:600;color:var(--muted);flex:none}
.pin-composer textarea,.pin-edit-input{width:100%;resize:vertical;min-height:64px;padding:8px 10px;border:1px solid var(--line-strong);border-radius:8px;background:var(--panel);color:var(--ink);font:12.5px/1.45 var(--font-sans)}
.pin-composer-actions{display:flex;align-items:center;gap:6px;justify-content:flex-end}
.pin-shortcut-hint{font-size:10.5px;color:var(--subtle);margin-right:auto}
.pin-list{flex:1;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:9px}
.pin-list-head{display:flex;align-items:center;justify-content:space-between;font-size:11px;color:var(--subtle);margin-bottom:2px}
.pin-empty{font-size:12px;color:var(--subtle);line-height:1.5;margin:2px 0}
.pin-card{border:1px solid var(--line);border-radius:10px;padding:10px 11px;background:var(--raised);display:flex;flex-direction:column;gap:7px;cursor:pointer}
.pin-card.is-selected{border-color:var(--ink);background:var(--panel)}
.pin-card.is-resolved{opacity:.72}
.pin-card-head{display:flex;align-items:center;gap:6px;min-width:0}
.pin-badge{display:inline-grid;place-items:center;flex:none;width:20px;height:20px;border-radius:999px;background:var(--warn-dot);color:#111;font-family:var(--font-mono);font-size:10.5px;font-weight:700}
.pin-card.is-resolved .pin-badge,.drawer-pin-card.is-resolved .pin-badge{background:var(--ok-dot);color:#052e16}
.pin-el-pill{font-family:var(--font-mono);font-size:10.5px;color:var(--muted);background:var(--panel);border:1px solid var(--line);border-radius:6px;padding:2px 6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.pin-state-tag{margin-left:auto;flex:none;font-size:10px;font-weight:600;text-transform:uppercase;color:var(--ok-ink);background:var(--ok-bg);border:1px solid var(--ok-border);border-radius:999px;padding:1px 6px}
.pin-note{font-size:12.5px;line-height:1.45;overflow-wrap:anywhere}
.pin-card-actions{display:flex;flex-wrap:wrap;gap:5px}
.pin-mini-btn{padding:3px 8px;border-radius:6px;font-size:11px;font-weight:550;background:var(--panel);border:1px solid var(--line-strong);color:var(--muted)}
.pin-mini-btn:hover{background:var(--hover);color:var(--ink)}
.pin-mini-btn.is-danger:hover{background:var(--err-bg);border-color:var(--err-border);color:var(--err-ink)}
.pin-edit-box{display:flex;flex-direction:column;gap:7px}
.pin-rail-foot{padding:11px 14px;border-top:1px solid var(--line)}
.pin-rail-foot button{width:100%}
.text-button{background:var(--panel);color:var(--ink);border-color:var(--line-strong);font-weight:500}
.feedback-drawer{position:fixed;top:58px;right:14px;bottom:14px;z-index:45;width:min(380px,calc(100vw - 28px));display:flex;flex-direction:column;background:var(--panel);border:1px solid var(--line-strong);border-radius:14px;box-shadow:0 18px 46px rgba(0,0,0,.22);overflow:hidden}
.feedback-drawer-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;padding:13px 15px;border-bottom:1px solid var(--line)}
.feedback-drawer-head h2{font-size:15px;margin:0}
.feedback-drawer-head .minor{font-size:11.5px;color:var(--muted);margin-top:2px}
.feedback-drawer-head button{min-width:28px;min-height:28px;padding:0;font-size:16px;background:var(--panel);color:var(--ink);border-color:var(--line-strong)}
.feedback-tabs{display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:9px 14px;border-bottom:1px solid var(--line);background:var(--raised)}
.feedback-tabs button{padding:5px 10px;border-radius:7px;font-size:12px;font-weight:550;border:1px solid transparent;background:transparent;color:var(--muted)}
.feedback-tabs button[aria-pressed="true"]{background:var(--panel);border-color:var(--line-strong);color:var(--ink)}
.feedback-drawer-list{flex:1;min-height:0;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.drawer-pin-card{border:1px solid var(--line);border-radius:10px;padding:10px 11px;background:var(--raised);display:flex;flex-direction:column;gap:8px}
.drawer-pin-jump{display:flex;flex-direction:column;align-items:flex-start;gap:6px;width:100%;padding:0;border:0;background:transparent;text-align:left;color:inherit}
.drawer-pin-meta{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;width:100%}
.drawer-pin-path{color:var(--muted);font-size:11px;margin-left:auto}
.drawer-pin-note{font-size:12.5px;line-height:1.45;overflow-wrap:anywhere}
.feedback-drawer-foot{padding:12px 14px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.feedback-drawer-foot .primary-action{flex:1}
#toast{position:fixed;z-index:60;bottom:20px;left:50%;transform:translateX(-50%);padding:8px 15px;border-radius:10px;background:var(--inv-bg);color:var(--inv-ink);font-size:12.5px;font-weight:500;box-shadow:0 10px 26px rgba(0,0,0,.25)}
@media(max-width:860px){#lightbox.has-pin-rail .lightbox-body{grid-template-columns:minmax(0,1fr)}.pin-rail{border-left:0;border-top:1px solid var(--line);max-height:44dvh}.lightbox-img-wrap img{max-height:44dvh}}
`;

export const offlinePinOverlaysMarkup = `<aside id="feedback-drawer" class="feedback-drawer" aria-label="Design feedback" hidden>
  <div class="feedback-drawer-head"><div><h2>Feedback</h2><p id="feedback-drawer-sub" class="minor"></p></div><button id="feedback-drawer-close" type="button" aria-label="Close feedback drawer">×</button></div>
  <div class="feedback-tabs" role="tablist" aria-label="Filter feedback"><button type="button" id="feedback-tab-open" data-feedback-filter="open" aria-pressed="true">Open (0)</button><button type="button" id="feedback-tab-resolved" data-feedback-filter="resolved" aria-pressed="false">Resolved (0)</button></div>
  <div id="feedback-drawer-list" class="feedback-drawer-list"></div>
  <div class="feedback-drawer-foot"><button id="feedback-copy-all" type="button" class="primary-action" disabled>Copy for Agent</button><button id="feedback-copy-link" type="button" class="text-button" disabled>Copy review link</button><button id="feedback-download-json" type="button" class="text-button" disabled>Download JSON</button></div>
</aside>
<dialog id="lightbox" aria-labelledby="dialog-title">
  <div class="dialog-head"><div class="dialog-title-group"><h2 id="dialog-title">State capture</h2><span id="dialog-path" class="dialog-path" hidden></span></div><div class="dialog-head-actions"><button id="lightbox-pin-toggle" type="button" class="pin-toggle-btn" aria-pressed="true" hidden>Feedback</button><button id="close-dialog" type="button" aria-label="Close screenshot">×</button></div></div>
  <div class="lightbox-body">
    <div id="lightbox-stage" class="lightbox-stage" data-pin-mode="off"><div id="lightbox-img-wrap" class="lightbox-img-wrap"><img id="large-image" alt=""><div id="pin-hover-box" class="pin-hover-box" hidden aria-hidden="true"></div><div id="pin-hover-tip" class="pin-hover-tip" hidden aria-hidden="true"></div><div id="pin-markers" class="pin-markers"></div></div><p id="pin-rail-empty-shot" class="pin-empty-shot" hidden>No captured screenshot for this step.</p><div id="lightbox-step-nav" class="lightbox-step-nav" hidden><button id="lightbox-step-prev" type="button" aria-label="Previous step">← Prev</button><span id="lightbox-step-pos">1 / 1</span><button id="lightbox-step-next" type="button" aria-label="Next step">Next →</button></div><p id="pin-mode-hint" class="pin-mode-hint"></p></div>
    <aside id="pin-rail" class="pin-rail" hidden aria-label="Screen feedback">
      <div id="pin-rail-details" class="pin-rail-details" hidden></div>
      <div id="pin-composer" class="pin-composer" hidden><div class="pin-composer-target-row"><span class="pin-composer-label">Target</span><span id="pin-composer-target" class="pin-el-pill"></span></div><textarea id="pin-note-input" rows="3" placeholder="Describe what to change for your coding agent or engineer…"></textarea><div class="pin-composer-actions"><span class="pin-shortcut-hint">Ctrl+Enter to save</span><button id="pin-cancel-btn" type="button" class="text-button">Cancel</button><button id="pin-save-btn" type="button" class="primary-action">Save</button></div></div>
      <div id="pin-list" class="pin-list"></div>
      <p id="pin-rail-status" class="pin-rail-status" role="status" hidden></p>
      <div id="pin-rail-foot" class="pin-rail-foot" hidden><button id="pin-copy-all" type="button" class="primary-action" disabled>Copy for Agent</button></div>
    </aside>
  </div>
</dialog>
<div id="toast" role="status" hidden></div>`;

