import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { captureScenario } from '../lib/capture.mjs';
import { loadConfig, parseCliArgs, project } from '../lib/config.mjs';
import { mergeRecordedFlow, parseViewport, slugify, validateRecordUrl } from '../lib/record.mjs';

const exec = promisify(execFile);

test('parseViewport handles defaults, --mobile, custom WxH strings, and invalid dimensions', () => {
  assert.deepEqual(parseViewport(), { width: 1280, height: 900 });
  assert.deepEqual(parseViewport(undefined, true), { width: 390, height: 844 });
  assert.deepEqual(parseViewport('1440x900', false), { width: 1440, height: 900 });
  assert.deepEqual(parseViewport('390×844', false), { width: 390, height: 844 });
  assert.deepEqual(parseViewport('1440x900', true), { width: 1440, height: 900 });
  assert.throws(() => parseViewport('100x900'), /240 and 4096/);
  assert.throws(() => parseViewport('1280x5000'), /240 and 4096/);
  assert.throws(() => parseViewport('wide'), /WxH/);
});

test('slugify produces valid config identifiers with fallback', () => {
  assert.equal(slugify('Declined card!'), 'declined-card');
  assert.equal(slugify('Café & Crème'), 'cafe-creme');
  assert.equal(slugify('___Draft___'), 'draft');
  assert.equal(slugify('🎉', 'branch'), 'branch');
  assert.equal(slugify('', '---'), 'step');
});

test('validateRecordUrl accepts HTTP(S) URLs and rejects invalid or credentialed URLs', () => {
  assert.equal(validateRecordUrl('http://localhost:3000/checkout').href, 'http://localhost:3000/checkout');
  assert.equal(validateRecordUrl('https://app.example.com/cart?step=1').pathname, '/cart');
  assert.throws(() => validateRecordUrl('not-a-url'), /HTTP\(S\)/);
  assert.throws(() => validateRecordUrl('ftp://example.com/file'), /HTTP\(S\)/);
  assert.throws(() => validateRecordUrl('https://user:pass@example.com/'), /credentials/);
});

test('mergeRecordedFlow creates visual-first configs, supports --mobile, and merges branches cleanly', () => {
  const created = mergeRecordedFlow(null, {
    url: 'http://localhost:3000/checkout',
    title: 'Checkout flow',
    viewport: parseViewport(undefined, true),
    steps: [
      { title: 'Cart', trigger: 'Open page', actions: [] },
      { title: 'Enter email', trigger: 'Fill Email', actions: [{ fill: '#email', value: 'ada@example.com' }] },
      { title: 'Order confirmed', trigger: 'Click Pay', actions: [{ click: '[data-testid="pay"]' }] }
    ]
  });

  assert.equal(created.baseURL, 'http://localhost:3000/');
  assert.deepEqual(created.viewport, { width: 390, height: 844 });
  assert.equal(created.flows.length, 1);
  const [mainFlow] = created.flows;
  assert.equal(mainFlow.id, 'checkout');
  assert.equal(mainFlow.title, 'Checkout flow');
  assert.equal(mainFlow.path, '/checkout');
  assert.equal(mainFlow.observe, undefined);
  assert.deepEqual(mainFlow.paths, [
    { id: 'main', title: 'Checkout flow', steps: ['cart', 'enter-email', 'order-confirmed'] }
  ]);
  assert.equal(mainFlow.steps.cart.expect, undefined);

  // Add an alternate branch reusing the shared start step while preserving main and an unrelated flow
  const withSecondFlow = {
    ...created,
    flows: [
      ...created.flows,
      {
        id: 'profile',
        title: 'Profile',
        path: '/profile',
        observe: { Name: '#name' },
        steps: { view: { title: 'View', expect: { Name: 'Ada' } } }
      }
    ]
  };
  const branched = mergeRecordedFlow(withSecondFlow, {
    url: 'http://localhost:3000/checkout',
    pathId: 'declined',
    title: 'Declined card',
    steps: [
      { title: 'Ignored start title', trigger: 'Open page', actions: [] },
      { title: 'Card declined', trigger: 'Click Pay', actions: [{ click: '[data-testid="pay"]' }] }
    ]
  });

  assert.equal(branched.flows.length, 2);
  assert.deepEqual(branched.flows[1], withSecondFlow.flows[1]);
  const merged = branched.flows[0];
  assert.equal(merged.title, 'Checkout flow');
  assert.equal(merged.steps.cart.title, 'Cart');
  assert.deepEqual(merged.paths, [
    { id: 'main', title: 'Checkout flow', steps: ['cart', 'enter-email', 'order-confirmed'] },
    { id: 'declined', title: 'Declined card', steps: ['cart', 'card-declined'] }
  ]);
  assert.deepEqual(merged.steps['card-declined'].actions, [{ click: '[data-testid="pay"]' }]);

  // Re-recording the same branch replaces only its own non-shared steps
  const rebranched = mergeRecordedFlow(branched, {
    url: 'http://localhost:3000/checkout',
    pathId: 'declined',
    title: 'Expired card',
    steps: [
      { title: 'Start', actions: [] },
      { title: 'Card expired', trigger: 'Click Pay', actions: [{ click: '#retry' }] }
    ]
  });
  assert.equal(rebranched.flows[0].steps['card-declined'], undefined);
  assert.deepEqual(rebranched.flows[0].paths[1], {
    id: 'declined',
    title: 'Expired card',
    steps: ['cart', 'card-expired']
  });

  // Adding a branch to an unknown flow fails cleanly
  assert.throws(() => mergeRecordedFlow(null, {
    url: 'http://localhost:3000/unknown',
    pathId: 'declined',
    steps: [{ title: 'Start', actions: [] }]
  }), /Record a main path/);
});

test('loadConfig supports visual-first flows, goto actions, and keeps strict expect validation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-record-cfg-'));
  try {
    const file = join(dir, 'flow-atlas.config.json');
    const write = async obj => { await writeFile(file, JSON.stringify(obj)); return file; };

    const recorded = mergeRecordedFlow(null, {
      url: 'http://localhost:3000/checkout',
      title: 'Checkout flow',
      viewport: { width: 390, height: 844 },
      steps: [
        { title: 'Cart', actions: [] },
        { title: 'Payment', trigger: 'Go to payment', actions: [{ goto: '/payment' }, { click: '#pay' }] }
      ]
    });
    await write(recorded);
    const loaded = loadConfig(file);
    assert.deepEqual(loaded.viewport, { width: 390, height: 844 });
    assert.deepEqual(loaded.flows[0].observe, {});
    assert.equal(loaded.flows[0].ready, null);
    const [main] = loaded.flows[0].scenarios();
    assert.equal(main.steps.length, 2);
    assert.deepEqual(main.steps[0].check, {});
    assert.deepEqual(main.steps[1].check, {});

    // Explicit empty observe/expect + custom ready are valid
    await write({
      baseURL: 'http://localhost:3000/',
      flows: [{
        id: 'visual',
        title: 'Visual',
        ready: '#hero',
        observe: {},
        steps: {
          s1: { title: 'One', expect: {} },
          s2: { title: 'Two', actions: [{ goto: 'next?step=2#done' }] }
        }
      }]
    });
    const visualCfg = loadConfig(file);
    assert.equal(visualCfg.flows[0].ready, '#hero');

    // Invalid expect referencing missing observe keys, invalid observe/expect types, and unsafe goto paths are rejected
    const invalid = [
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', expect: { Status: 'Draft' } } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', observe: { Name: '#n' }, steps: { s1: { title: 'One', expect: { Status: 'Draft' } } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', observe: null, steps: { s1: { title: 'One' } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', expect: null } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', actions: [{ goto: '../secret' }] } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', actions: [{ goto: 'https://evil.com/x' }] } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', actions: [{ goto: '//evil.com/x' }] } } }] },
      { baseURL: 'http://localhost:3000/', flows: [{ id: 'a', title: 'A', steps: { s1: { title: 'One', actions: [{ goto: 'javascript:alert(1)' }] } } }] }
    ];
    for (const bad of invalid) {
      await write(bad);
      assert.throws(() => loadConfig(file));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('captureScenario verifies visual-first steps without observe or expect', async () => {
  const imageDir = await mkdtemp(join(tmpdir(), 'flow-atlas-visual-shot-'));
  try {
    let waitForCalls = 0;
    let evaluateFieldsCalls = 0;
    let navigatedTo = null;
    const mockBrowser = {
      async newContext() {
        const page = {
          setDefaultTimeout() {},
          url: () => 'http://127.0.0.1:3000/cart',
          async goto(targetUrl) { navigatedTo = targetUrl; return { ok: () => true, status: () => 200 }; },
          locator() {
            return {
              waitFor: async () => { waitForCalls++; },
              locator: () => ({ waitFor: async () => { throw Error('should not query ready child when ready is null'); } }),
              scrollIntoViewIfNeeded: async () => {},
              evaluate: async () => { evaluateFieldsCalls++; return {}; },
              screenshot: async () => Buffer.from('visual-shot-bytes')
            };
          },
          evaluate: async () => {},
          isClosed: () => false,
          close: async () => {}
        };
        return { newPage: async () => page, close: async () => {} };
      }
    };

    const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-visual-cfg-'));
    try {
      const cfgFile = join(dir, 'flow-atlas.config.json');
      await writeFile(cfgFile, JSON.stringify({
        baseURL: 'http://127.0.0.1:3000/',
        flows: [{
          id: 'visual',
          title: 'Visual checkout',
          path: '/cart',
          steps: {
            cart: { title: 'Cart' },
            pay: { title: 'Payment', actions: [{ goto: '/payment' }] }
          }
        }]
      }));
      const loaded = loadConfig(cfgFile);
      const [flow] = loaded.flows;
      const [scenario] = flow.scenarios();
      const result = await captureScenario(mockBrowser, loaded.baseURL, flow, scenario, imageDir, loaded);

      assert.equal(result.status, 'verified');
      assert.equal(result.frames.length, 2);
      assert.deepEqual(result.frames[0].facts, {});
      assert.deepEqual(result.frames[0].checks, []);
      assert.equal(result.frames[0].status, 'verified');
      assert.match(result.frames[0].image, /^\/evidence\/images\/[a-f0-9]{24}\.jpg$/);
      assert.equal(navigatedTo, 'http://127.0.0.1:3000/payment');
      assert.equal(evaluateFieldsCalls, 0);
      assert.ok(waitForCalls >= 2);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } finally {
    await rm(imageDir, { recursive: true, force: true });
  }
});

test('parseCliArgs and CLI help/validation accept record command and flags cleanly', async () => {
  assert.deepEqual(parseCliArgs([
    'record', 'http://localhost:3000/checkout', '--config', 'custom.json',
    '--flow', 'checkout', '--title', 'Declined card', '--path', 'declined', '--mobile', '--viewport', '390x844', '--capture'
  ]), {
    command: 'record',
    positionals: ['http://localhost:3000/checkout'],
    values: {
      config: 'custom.json',
      flow: 'checkout',
      title: 'Declined card',
      path: 'declined',
      mobile: true,
      viewport: '390x844',
      capture: true
    }
  });

  const cli = join(project, 'bin', 'flow-atlas.mjs');
  const { stdout: helpOut } = await exec(process.execPath, [cli, '--help'], { windowsHide: true });
  assert.match(helpOut, /flow-atlas record <url>/);

  await assert.rejects(
    () => exec(process.execPath, [cli, 'record', 'ftp://invalid.local/test'], { windowsHide: true }),
    err => /HTTP\(S\)/.test(err.stderr)
  );
});
