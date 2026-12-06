import assert from 'node:assert/strict';
import test from 'node:test';
import { compareCaptures } from '../lib/compare.mjs';

const IMG_A = '/evidence/images/0123456789abcdef01234567.jpg';
const IMG_B = '/evidence/images/fedcba9876543210fedcba98.jpg';
const IMG_C = '/evidence/images/aaaaaaaaaaaaaaaaaaaaaaaa.jpg';

const frame = (id, facts, image = IMG_A, extra = {}) => ({
  id,
  title: id,
  trigger: 'Run ' + id,
  status: 'verified',
  facts,
  image,
  ...extra
});

const report = frames => ({
  flows: [{ id: 'review', scenarios: [{ id: 'main', title: 'Main path', frames }] }]
});

test('ignores visual-only hash differences unless includeVisual is enabled', () => {
  const before = report([frame('draft', { Status: 'Draft' }, IMG_A)]);
  const after = report([frame('draft', { Status: 'Draft' }, IMG_B)]);
  assert.deepEqual(compareCaptures(before, after), []);
  assert.deepEqual(compareCaptures(before, after, { includeVisual: false }), []);
});

test('detects visual-only changes when includeVisual is true', () => {
  const before = report([frame('draft', { Status: 'Draft' }, IMG_A)]);
  const after = report([frame('draft', { Status: 'Draft' }, IMG_B)]);
  const changes = compareCaptures(before, after, { includeVisual: true });
  assert.deepEqual(changes, [{
    flow: 'review',
    scenario: 'main',
    title: 'Main path',
    frame: 'draft',
    state: 'draft',
    beforeImage: IMG_A,
    afterImage: IMG_B,
    label: 'Visual change',
    fields: [],
    visualChanged: true
  }]);
});

test('does not emit a visual change when image hashes are identical', () => {
  const before = report([frame('draft', { Status: 'Draft' }, IMG_A), frame('done', { Status: 'Done' }, IMG_C)]);
  const after = report([frame('draft', { Status: 'Draft' }, IMG_A), frame('done', { Status: 'Done' }, IMG_C)]);
  assert.deepEqual(compareCaptures(before, after, { includeVisual: true }), []);
});

test('marks visualChanged on combined behavior and visual changes without dropping fields', () => {
  const before = report([frame('draft', { Status: 'Draft' }, IMG_A)]);
  const after = report([frame('draft', { Status: 'Approved' }, IMG_B)]);

  for (const opts of [undefined, { includeVisual: true }]) {
    const changes = compareCaptures(before, after, opts);
    assert.equal(changes.length, 1);
    assert.equal(changes[0].label, 'Behavior changed');
    assert.equal(changes[0].visualChanged, true);
    assert.equal(changes[0].beforeImage, IMG_A);
    assert.equal(changes[0].afterImage, IMG_B);
    assert.deepEqual(changes[0].fields, [{ name: 'Status', from: 'Draft', to: 'Approved' }]);
  }
});

test('does not set visualChanged when behavior changes with identical image hash', () => {
  const before = report([frame('draft', { Status: 'Draft' }, IMG_A)]);
  const after = report([frame('draft', { Status: 'Approved' }, IMG_A)]);
  const [change] = compareCaptures(before, after, { includeVisual: true });
  assert.equal(change.label, 'Behavior changed');
  assert.equal('visualChanged' in change, false);
});

test('handles missing images cleanly without false-positive visual changes', () => {
  const missingLeft = report([frame('draft', { Status: 'Draft' }, undefined)]);
  const missingRight = report([frame('draft', { Status: 'Draft' }, '')]);
  const present = report([frame('draft', { Status: 'Draft' }, IMG_A)]);

  assert.deepEqual(compareCaptures(missingLeft, present, { includeVisual: true }), []);
  assert.deepEqual(compareCaptures(present, missingRight, { includeVisual: true }), []);
  assert.deepEqual(compareCaptures(missingLeft, missingRight, { includeVisual: true }), []);

  const behaviorMissingImg = compareCaptures(
    missingLeft,
    report([frame('draft', { Status: 'Approved' }, IMG_A)]),
    { includeVisual: true }
  );
  assert.equal(behaviorMissingImg.length, 1);
  assert.equal(behaviorMissingImg[0].label, 'Behavior changed');
  assert.equal('visualChanged' in behaviorMissingImg[0], false);
});

test('does not emit empty-to-empty diffs when a field changes between empty string and undefined', () => {
  const before = report([frame('step', { Status: 'Payment', Alert: '' }, IMG_A)]);
  const after = report([{ id: 'step', title: 'step', trigger: 'step', status: 'unverified', facts: {}, image: undefined }]);
  const [change] = compareCaptures(before, after);
  assert.ok(change, 'expected status/field change');
  assert.equal(change.fields.some(field => field.name === 'Alert'), false);
  assert.equal(change.fields.some(field => field.from === '' && field.to === ''), false);
});
