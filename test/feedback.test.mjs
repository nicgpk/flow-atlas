import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { project } from '../lib/config.mjs';
import { addPin, deletePin, encodePinsTokenSync, feedbackMarkdownPath, importPins, readFeedback, updatePin, validatePinInput } from '../lib/feedback.mjs';
import { renderWalkthrough } from '../lib/export.mjs';
import { buildReproSteps, decodePinsToken, encodePinsToken, extractPinsToken, formatFeedbackMarkdown, hitTestElement, pinCountMap } from '../public/feedback.js';
import { flowGraph, graphLayouts } from '../public/flow-graph.js';
import { mapView } from '../public/walkthrough.js';

const exec = promisify(execFile);

test('hitTestElement picks the smallest nested interactive element and returns null outside', () => {
  const elements = [
    { r: [0.05, 0.05, 0.9, 0.9], tag: 'section', selector: 'main > section' },
    { r: [0.1, 0.2, 0.4, 0.3], tag: 'form', selector: '#draft-form' },
    { r: [0.15, 0.25, 0.18, 0.06], tag: 'button', role: 'button', selector: '[data-submit]', text: 'Submit draft' }
  ];
  const insideBtn = hitTestElement(elements, 0.2, 0.28);
  assert.equal(insideBtn?.selector, '[data-submit]');
  const insideForm = hitTestElement(elements, 0.45, 0.45);
  assert.equal(insideForm?.selector, '#draft-form');
  const outside = hitTestElement(elements, 0.01, 0.01);
  assert.equal(outside, null);
});

test('feedback store validates, persists atomically, updates, and deletes pins', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-feedback-'));
  const file = join(scratch, 'feedback.json');
  try {
    assert.deepEqual((await readFeedback(file)).pins, []);
    assert.throws(() => validatePinInput({ flowId: 'review', scenarioId: 'main', stepId: 'draft', x: 0.5, y: 0.5, note: '   ' }), /Enter a comment/);
    assert.throws(() => validatePinInput({ flowId: 'review', scenarioId: 'main', stepId: 'draft', x: 1.5, y: 0.5, note: 'Out of bounds' }), /between 0 and 1/);

    const { pin } = await addPin({
      flowId: 'review',
      flowTitle: 'Submit for review',
      scenarioId: 'revisions',
      pathTitle: 'Request changes',
      stepId: 'edits',
      stepTitle: 'Changes requested',
      pageUrl: '/drafts/new',
      viewport: { width: 1280, height: 900 },
      repro: ['Draft', 'Submit draft', 'Request changes'],
      x: 0.41234,
      y: 0.62567,
      note: 'Tighten error banner spacing.',
      element: { tag: 'div', role: 'alert', selector: '[data-status]', text: 'Changes requested', styles: { font: '14px Inter', padding: '16px' } }
    }, file);

    assert.match(pin.id, /^pin_[a-f0-9]{12}$/);
    assert.equal(pin.x, 0.4123);
    assert.equal(pin.status, 'open');

    const loaded = await readFeedback(file);
    assert.equal(loaded.pins.length, 1);
    assert.equal(loaded.pins[0].element.selector, '[data-status]');

    const mdFile = feedbackMarkdownPath(file);
    const mdOpen = await readFile(mdFile, 'utf8');
    assert.match(mdOpen, /Tighten error banner spacing\./);

    const updated = await updatePin(pin.id, { status: 'resolved', resolution: 'Reduced margin to 12px' }, file);
    assert.equal(updated.pin.status, 'resolved');
    assert.equal(updated.pin.resolution, 'Reduced margin to 12px');

    const mdResolved = await readFile(mdFile, 'utf8');
    assert.match(mdResolved, /No open feedback pins\./);

    const removed = await deletePin(pin.id, file);
    assert.equal(removed.store.pins.length, 0);
    assert.equal(await deletePin('pin_missing', file), null);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('review-link codec round-trips z1/u1 tokens and importPins deduplicates while syncing FEEDBACK.md', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-import-'));
  const file = join(scratch, 'feedback.json');
  try {
    const samplePins = [
      {
        id: 'pin_shared001',
        flowId: 'review',
        flowTitle: 'Review a change',
        scenarioId: 'main',
        pathTitle: 'Approve a change',
        stepId: 'draft',
        stepTitle: 'Draft',
        x: 0.25,
        y: 0.4,
        note: 'Make primary button full width on mobile',
        status: 'open'
      }
    ];
    const token = await encodePinsToken(samplePins);
    assert.match(token, /^(z1|u1)\.[A-Za-z0-9_-]+$/);
    const url = `https://example.github.io/flow-atlas/#pins=${token}`;
    assert.equal(extractPinsToken(url), token);
    const decoded = await decodePinsToken(url);
    assert.equal(decoded?.length, 1);
    assert.equal(decoded[0].id, 'pin_shared001');

    // Verify synchronous z1 codec and uncompressed u1 fallback
    const syncToken = encodePinsTokenSync(samplePins);
    assert.match(syncToken, /^z1\./);
    const u1Token = 'u1.' + Buffer.from(JSON.stringify({ v: 1, pins: samplePins }), 'utf8').toString('base64url');
    assert.equal((await decodePinsToken(`flow-atlas-pins:${u1Token}`))?.[0]?.note, 'Make primary button full width on mobile');

    const first = await importPins(url, file);
    assert.equal(first.imported, 1);
    assert.equal(first.skipped, 0);
    assert.equal(first.pins[0].id, 'pin_shared001');

    const md = await readFile(feedbackMarkdownPath(file), 'utf8');
    assert.match(md, /Make primary button full width on mobile/);

    // Re-importing same link or matching pin coordinates+note is deduplicated
    const second = await importPins(url, file);
    assert.equal(second.imported, 0);
    assert.equal(second.skipped, 1);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('formatFeedbackMarkdown produces structured agent handoff with repro, element, styles, and verify command', () => {
  const repro = buildReproSteps(
    { frames: [{ id: 'draft', title: 'Draft', trigger: 'Draft' }, { id: 'review', title: 'In review', trigger: 'Submit draft' }] },
    { id: 'review', title: 'In review', trigger: 'Submit draft' }
  );
  assert.deepEqual(repro, ['Draft', 'Submit draft']);

  const pins = [
    {
      id: 'pin_111',
      flowId: 'review',
      flowTitle: 'Submit for review',
      scenarioId: 'main',
      pathTitle: 'Approve a draft',
      stepId: 'review',
      stepTitle: 'In review',
      pageUrl: '/drafts/new',
      viewport: { width: 1280, height: 900 },
      repro,
      x: 0.5,
      y: 0.25,
      note: 'Increase contrast on secondary button.',
      status: 'open',
      element: { tag: 'button', role: 'button', selector: '#request', text: 'Request changes', styles: { font: '14px Inter', color: '#666666' }, source: 'ReviewBar.tsx:18' }
    },
    {
      id: 'pin_222',
      flowId: 'review',
      scenarioId: 'main',
      stepId: 'draft',
      note: 'Already fixed',
      status: 'resolved',
      x: 0.1,
      y: 0.1
    }
  ];

  const counts = pinCountMap(pins, 'review');
  assert.equal(counts.get('main::review'), 1);
  assert.equal(counts.get('main::draft'), undefined);

  const md = formatFeedbackMarkdown(pins);
  assert.match(md, /# Flow Atlas Design Feedback — Submit for review \(`review`\)/);
  assert.match(md, /\*\*Repro:\*\* Draft → Submit draft/);
  assert.match(md, /Increase contrast on secondary button\./);
  assert.match(md, /selector `#request`/);
  assert.match(md, /\*\*Styles:\*\* `font: 14px Inter; color: #666666`/);
  assert.match(md, /\*\*Source hint:\*\* `ReviewBar\.tsx:18`/);
  assert.match(md, /npx flow-atlas capture review/);
  assert.doesNotMatch(md, /Already fixed/);
});

test('renderWalkthrough embeds hit-maps and feedback with a matching SHA-256 CSP hash', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-export-pins-'));
  try {
    const imgName = 'aaaaaaaaaaaaaaaaaaaaaaaa.jpg';
    await mkdir(join(scratch, 'images'), { recursive: true });
    await writeFile(join(scratch, 'images', imgName), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
    const fakeReport = {
      id: 'rep-1',
      flows: [{
        id: 'review',
        title: 'Submit for review',
        captured: '2026-12-09T10:00:00.000Z',
        scenarios: [{
          id: 'main',
          title: 'Approve a draft',
          status: 'verified',
          frames: [{
            id: 'draft',
            title: 'Draft',
            trigger: 'Draft',
            status: 'verified',
            image: '/evidence/images/' + imgName,
            viewport: { width: 1280, height: 900 },
            pageUrl: '/drafts/new',
            elements: [{ r: [0.1, 0.2, 0.3, 0.1], tag: 'button', role: 'button', selector: '#submit', text: 'Submit' }],
            facts: {},
            checks: []
          }]
        }]
      }]
    };
    const pins = [{ id: 'pin_abc123', flowId: 'review', scenarioId: 'main', stepId: 'draft', stepTitle: 'Draft', pathTitle: 'Approve a draft', x: 0.2, y: 0.25, note: 'Check button alignment', status: 'open' }];
    const { html } = await renderWalkthrough({ report: fakeReport, evidenceDir: scratch, feedbackPins: pins });
    assert.match(html, /id="atlas-hitmaps"/);
    assert.match(html, /#submit/);
    assert.match(html, /id="atlas-feedback"/);
    assert.match(html, /Check button alignment/);
    assert.match(html, /data-pin-badge/);

    const cspMatch = html.match(/script-src 'sha256-([^']+)'/);
    const scriptMatch = html.match(/<script>([\s\S]+?)<\/script><\/body>/);
    assert.ok(cspMatch && scriptMatch);
    const expectedHash = createHash('sha256').update(scriptMatch[1], 'utf8').digest('base64');
    assert.equal(cspMatch[1], expectedHash);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('CLI feedback command prints Markdown, JSON, and resolves pins', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-cli-fb-'));
  const fbFile = join(scratch, 'feedback.json');
  try {
    const { pin } = await addPin({
      flowId: 'review',
      flowTitle: 'Submit for review',
      scenarioId: 'main',
      pathTitle: 'Approve a draft',
      stepId: 'draft',
      stepTitle: 'Draft',
      x: 0.3,
      y: 0.4,
      note: 'Make CTA prominent'
    }, fbFile);

    const cli = join(project, 'bin', 'flow-atlas.mjs');
    const env = { ...process.env, FLOW_FEEDBACK_FILE: fbFile };
    const { stdout: mdOut } = await exec(process.execPath, [cli, 'feedback'], { env });
    assert.match(mdOut, /Make CTA prominent/);
    assert.match(mdOut, /npx flow-atlas capture review/);

    const { stdout: jsonOut } = await exec(process.execPath, [cli, 'feedback', '--json'], { env });
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.pins.length, 1);
    assert.equal(parsed.pins[0].id, pin.id);

    const { stdout: resolveOut } = await exec(process.execPath, [cli, 'feedback', '--resolve', pin.id], { env });
    assert.match(resolveOut, new RegExp('Resolved ' + pin.id));

    const { stdout: emptyOut } = await exec(process.execPath, [cli, 'feedback'], { env });
    assert.match(emptyOut, /No open feedback pins/);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('card heights hug 1-line titles tightly and clamp very long titles to 2 lines', () => {
  const mk = (id, title) => ({ id, title, trigger: title, status: 'verified', facts: {}, checks: [] });
  const shortMain = { id: 'main', title: 'Main', frames: [mk('a', 'Draft'), mk('b', 'Changes requested by design lead'), mk('c', 'Confirm billing address, tax ID, shipping speed, and final payment details before submitting')] };
  const layouts = graphLayouts(flowGraph(shortMain), { thumbnails: true });
  const [shortNode, twoLineNode, veryLongNode] = layouts.wide.nodes;
  assert.ok(shortNode.height < twoLineNode.height, '1-line card should hug shorter than 2-line card');
  assert.equal(veryLongNode.height, twoLineNode.height, 'very long title should clamp to 2-line height');
  const html = mapView({ id: 'f', title: 'F', scenarios: [shortMain] }, shortMain, shortMain.frames[2]);
  assert.match(html, /class="node-label"/);
  assert.match(html, /title="Confirm billing address/);
});
