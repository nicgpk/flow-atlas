import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  agentConfigPath,
  buildAgentCommand,
  createAgentRunner,
  readAgentConfig,
  resolveAgentSpec,
  saveAgentConfig
} from '../lib/agent.mjs';
import { addPin, readFeedback } from '../lib/feedback.mjs';

test('resolveAgentSpec and buildAgentCommand handle Codex, Herdr, Claude, and custom templates', () => {
  const codex = resolveAgentSpec('codex');
  assert.equal(codex.preset, 'codex');
  assert.equal(codex.label, 'Codex');
  assert.equal(
    buildAgentCommand(codex, { imagePath: 'C:/tmp/shot 1.jpg', outputFile: 'C:/tmp/out.txt' }),
    'codex exec -s workspace-write --skip-git-repo-check -o C:/tmp/out.txt -i "C:/tmp/shot 1.jpg" -- -'
  );
  assert.equal(
    buildAgentCommand(codex, { imagePath: '', outputFile: 'C:/tmp/out.txt' }),
    'codex exec -s workspace-write --skip-git-repo-check -o C:/tmp/out.txt -'
  );

  const herdr = resolveAgentSpec('herdr');
  assert.equal(herdr.preset, 'herdr');
  assert.equal(herdr.label, 'Herdr');
  assert.equal(
    buildAgentCommand(herdr, { cwd: 'C:/repo', promptDir: 'C:/repo/.flow-atlas', promptFile: 'C:/repo/.flow-atlas/p.md', outputFile: 'C:/repo/.flow-atlas/o.txt', imagePath: '' }),
    'hc run --rm --cwd C:/repo -- codex exec -s workspace-write --skip-git-repo-check --add-dir C:/repo/.flow-atlas -o C:/repo/.flow-atlas/o.txt -- "Read and apply the UI feedback in C:/repo/.flow-atlas/p.md."'
  );

  const claude = resolveAgentSpec('claude');
  assert.equal(claude.preset, 'claude');
  assert.equal(buildAgentCommand(claude, {}), 'claude -p');

  const custom = resolveAgentSpec('my-tool --file {promptFile}');
  assert.equal(custom.preset, 'custom');
  assert.equal(buildAgentCommand(custom, { promptFile: '/tmp/p.md' }), 'my-tool --file /tmp/p.md');
});

test('readAgentConfig and saveAgentConfig persist opt-in, skip, and reconnect transitions', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-agent-cfg-'));
  try {
    const file = agentConfigPath(join(dir, 'feedback.json'));
    const initial = await readAgentConfig(file);
    assert.equal(initial.mode, 'unconfigured');

    const skipped = await saveAgentConfig({ mode: 'skipped' }, file);
    assert.equal(skipped.mode, 'skipped');
    assert.equal((await readAgentConfig(file)).mode, 'skipped');

    const connected = await saveAgentConfig({ mode: 'connected', preset: 'codex', autoSend: true }, file);
    assert.equal(connected.mode, 'connected');
    assert.equal(connected.preset, 'codex');
    assert.match(connected.command, /codex exec/);
    assert.equal(connected.autoSend, true);

    const disconnected = await saveAgentConfig({ mode: 'skipped' }, file);
    assert.equal(disconnected.mode, 'skipped');
    assert.equal(disconnected.autoSend, false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('createAgentRunner dispatches pins to a local CLI agent, auto-resolves on exit 0, and keeps open on failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-atlas-agent-run-'));
  try {
    const feedbackFile = join(dir, '.flow-atlas', 'feedback.json');
    const capturedLog = join(dir, 'received.txt');
    const okAgentScript = join(dir, 'mock-agent-ok.mjs');
    const failAgentScript = join(dir, 'mock-agent-fail.mjs');

    await writeFile(okAgentScript, `
      import { readFileSync, writeFileSync } from 'node:fs';
      const stdin = readFileSync(0, 'utf8');
      writeFileSync(${JSON.stringify(capturedLog)}, JSON.stringify({
        pinIds: process.env.FLOW_ATLAS_PIN_IDS,
        flowIds: process.env.FLOW_ATLAS_FLOW_IDS,
        hasPrompt: stdin.includes('Make button bigger')
      }));
      console.log('Increased Pay button padding and contrast');
    `, 'utf8');

    await writeFile(failAgentScript, `
      console.error('Simulated agent failure');
      process.exit(1);
    `, 'utf8');

    const { pin } = await addPin({
      flowId: 'checkout',
      flowTitle: 'Checkout',
      scenarioId: 'main',
      pathTitle: 'Main',
      stepId: 'pay',
      stepTitle: 'Pay',
      x: 0.5,
      y: 0.5,
      note: 'Make button bigger'
    }, feedbackFile);

    const recaptured = [];
    const runner = createAgentRunner({
      cwd: dir,
      feedbackFile,
      flows: [{ id: 'checkout', title: 'Checkout', source: [] }],
      onRecapture: ids => recaptured.push(...ids)
    });
    await runner.init();
    assert.equal(runner.getState().mode, 'unconfigured');

    // Opt in with mock OK CLI agent
    await runner.configure({ mode: 'connected', preset: 'custom', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(okAgentScript)}` });
    const sent = await runner.dispatch({ pinIds: [pin.id] });
    assert.equal(sent.accepted, 1);

    const deadline = Date.now() + 8000;
    while (runner.getState().running && Date.now() < deadline) await delay(50);
    assert.equal(runner.getState().running, false);
    assert.equal(runner.getState().lastError, '');
    assert.deepEqual(recaptured, ['checkout']);

    const received = JSON.parse(await readFile(capturedLog, 'utf8'));
    assert.equal(received.pinIds, pin.id);
    assert.equal(received.flowIds, 'checkout');
    assert.equal(received.hasPrompt, true);

    const afterOk = await readFeedback(feedbackFile);
    assert.equal(afterOk.pins[0].status, 'resolved');
    assert.equal(afterOk.pins[0].resolution, 'Increased Pay button padding and contrast');

    // Failure case keeps pin open and records lastError
    const { pin: pin2 } = await addPin({
      flowId: 'checkout',
      scenarioId: 'main',
      stepId: 'pay',
      x: 0.2,
      y: 0.2,
      note: 'Another tweak'
    }, feedbackFile);
    await runner.configure({ mode: 'connected', preset: 'custom', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(failAgentScript)}` });
    await runner.dispatch({ pinIds: [pin2.id] });
    const deadline2 = Date.now() + 8000;
    while (runner.getState().running && Date.now() < deadline2) await delay(50);
    assert.match(runner.getState().lastError, /Simulated agent failure/);
    const afterFail = await readFeedback(feedbackFile);
    const p2 = afterFail.pins.find(p => p.id === pin2.id);
    assert.equal(p2.status, 'open');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
