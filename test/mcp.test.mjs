import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { project } from '../lib/config.mjs';
import { addPin, encodePinsTokenSync, feedbackMarkdownPath, readFeedback } from '../lib/feedback.mjs';
import { createMcpHandler, formatMcpConfigSnippet, startMcpServer } from '../lib/mcp.mjs';

const exec = promisify(execFile);

test('createMcpHandler serves initialize, tools, resources, images, resolve, import, summary, and capture', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-mcp-'));
  const fbFile = join(scratch, 'feedback.json');
  const evidenceDir = join(scratch, 'evidence');
  const imagesDir = join(evidenceDir, 'images');
  const logs = [];
  let capturedCount = 0;

  try {
    await mkdir(imagesDir, { recursive: true });
    const fakeJpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0xff, 0xd9]);
    await writeFile(join(imagesDir, 'draft-shot.jpg'), fakeJpg);

    const fakeReport = {
      id: 'rep-1',
      captured: '2026-12-10T01:00:00.000Z',
      flows: [{
        id: 'review',
        title: 'Review a change',
        captured: '2026-12-10T01:00:00.000Z',
        changes: [],
        scenarios: [{
          id: 'main',
          title: 'Approve a change',
          status: 'verified',
          frames: [{
            id: 'draft',
            title: 'Draft',
            image: '/evidence/images/draft-shot.jpg'
          }]
        }]
      }]
    };

    const { pin } = await addPin({
      flowId: 'review',
      flowTitle: 'Review a change',
      scenarioId: 'main',
      pathTitle: 'Approve a change',
      stepId: 'draft',
      stepTitle: 'Draft',
      x: 0.4,
      y: 0.5,
      note: 'Increase contrast on Submit button',
      element: { tag: 'button', selector: '#submit', text: 'Submit for review' }
    }, fbFile);

    const handler = createMcpHandler({
      feedbackFile: fbFile,
      evidenceDir,
      seedDir: null,
      target: {
        name: 'Review App',
        flows: [{ id: 'review', title: 'Review a change', source: ['site/index.html'] }]
      },
      readReportFn: async () => fakeReport,
      readBaselineFn: async () => null,
      openTargetFn: async () => ({ url: 'http://127.0.0.1:4555/', close: async () => {} }),
      captureFn: async ({ progress }) => {
        capturedCount++;
        progress('Capturing review');
        return fakeReport;
      },
      discoverFn: async opts => ({
        configPath: join(scratch, 'flow-atlas.config.json'),
        summary: { pagesVisited: 3, flowsGenerated: 2, totalPaths: 3, linksCount: 1, interactionsFound: 1 },
        config: {
          flows: [
            { id: 'home', title: 'Home', path: '/', paths: [{ id: 'main', title: 'Home', steps: ['home'] }], links: [{ to: 'pricing', label: 'Pricing' }] },
            { id: 'pricing', title: 'Pricing', path: '/pricing', paths: [{ id: 'main', title: 'Pricing', steps: ['pricing'] }, { id: 'annual', title: 'Annual', steps: ['pricing', 'annual'] }] }
          ]
        },
        report: opts.capture ? fakeReport : null
      }),
      version: '0.3.0',
      log: msg => logs.push(msg)
    });

    const init = await handler({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.equal(init.result.serverInfo.name, 'flow-atlas');

    assert.equal(await handler({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
    assert.deepEqual((await handler({ jsonrpc: '2.0', id: 2, method: 'ping' })).result, {});

    const toolsRes = await handler({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(toolsRes.result.tools.map(t => t.name), [
      'list_feedback',
      'resolve_pin',
      'import_feedback',
      'get_flow_summary',
      'capture_flows',
      'discover_app'
    ]);

    const listRes = await handler({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_feedback', arguments: {} } });
    assert.match(listRes.result.content[0].text, /Increase contrast on Submit button/);
    assert.equal(listRes.result.content[2].type, 'image');
    assert.equal(listRes.result.content[2].mimeType, 'image/jpeg');
    assert.equal(listRes.result.content[2].data, fakeJpg.toString('base64'));

    const resourcesRes = await handler({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
    assert.equal(resourcesRes.result.resources.length, 2);
    const fbResource = await handler({ jsonrpc: '2.0', id: 6, method: 'resources/read', params: { uri: 'flow-atlas://feedback' } });
    assert.match(fbResource.result.contents[0].text, /Increase contrast on Submit button/);

    const resolveRes = await handler({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'resolve_pin', arguments: { pinId: pin.id, resolution: 'Darkened button background to #111' } }
    });
    const resolvedPayload = JSON.parse(resolveRes.result.content[0].text);
    assert.equal(resolvedPayload.pin.status, 'resolved');
    assert.equal(resolvedPayload.remainingOpen, 0);
    assert.match(await readFile(feedbackMarkdownPath(fbFile), 'utf8'), /No open feedback pins\./);

    // Import feedback from a compressed #pins= review URL
    const token = encodePinsTokenSync([{
      id: 'pin_remote01',
      flowId: 'review',
      scenarioId: 'main',
      stepId: 'draft',
      x: 0.2,
      y: 0.3,
      note: 'Imported via MCP link'
    }]);
    const importUrl = `https://nicgpk.github.io/flow-atlas/#pins=${token}`;
    const importRes = await handler({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'import_feedback', arguments: { source: importUrl } }
    });
    assert.match(importRes.result.content[0].text, /Imported 1 pin/);
    assert.match(importRes.result.content[0].text, /Imported via MCP link/);

    // Re-importing the same link skips duplicates
    const dupRes = await handler({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'import_feedback', arguments: { source: importUrl } }
    });
    assert.match(dupRes.result.content[0].text, /Imported 0 pin\(s\) \(1 skipped/);

    // MCP import rejects local file paths (allowFile: false)
    const fileReject = await handler({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: { name: 'import_feedback', arguments: { source: fbFile } }
    });
    assert.equal(fileReject.result.isError, true);

    const summaryRes = await handler({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'get_flow_summary', arguments: {} } });
    const summary = JSON.parse(summaryRes.result.content[0].text);
    assert.equal(summary.flows[0].openPins, 1);
    assert.equal(summary.flows[0].scenarios[0].status, 'verified');

    const capRes = await handler({ jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'capture_flows', arguments: { flowIds: ['review'] } } });
    const capData = JSON.parse(capRes.result.content[0].text);
    assert.equal(capturedCount, 1);
    assert.equal(capData.verified, 1);
    assert.deepEqual(logs, ['Capturing review']);

    const badDiscover = await handler({ jsonrpc: '2.0', id: 13, method: 'tools/call', params: { name: 'discover_app', arguments: {} } });
    assert.equal(badDiscover.result.isError, true);

    const discRes = await handler({ jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'discover_app', arguments: { url: 'http://127.0.0.1:3000/', capture: true } } });
    const discData = JSON.parse(discRes.result.content[0].text);
    assert.equal(discData.summary.flowsGenerated, 2);
    assert.equal(discData.flows[0].links[0].to, 'pricing');
    assert.equal(discData.verified, 1);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('startMcpServer handles NDJSON and Content-Length framing over streams', async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const chunks = [];
  output.on('data', chunk => chunks.push(chunk));

  const serverDone = startMcpServer({
    version: '0.3.0',
    target: { name: 'Test', flows: [] }
  }, { input, output, log: () => {} });

  // Send split Content-Length message followed by ping
  const req1 = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  const frame1 = `Content-Length: ${Buffer.byteLength(req1, 'utf8')}\r\n\r\n${req1}`;
  input.write(frame1.slice(0, 20));
  input.write(frame1.slice(20));

  const req2 = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' });
  input.write(`Content-Length: ${Buffer.byteLength(req2, 'utf8')}\r\n\r\n${req2}`);
  input.end();
  await serverDone;

  const rawOut = Buffer.concat(chunks).toString('utf8');
  assert.match(rawOut, /Content-Length: \d+\r\n\r\n/);
  assert.match(rawOut, /"serverInfo":\{"name":"flow-atlas","version":"0\.3\.0"\}/);
  assert.match(rawOut, /"id":2,"result":\{\}/);

  // Also test NDJSON framing
  const ndIn = new PassThrough();
  const ndOut = new PassThrough();
  const ndChunks = [];
  ndOut.on('data', chunk => ndChunks.push(chunk));
  const ndDone = startMcpServer({ version: '0.3.0', target: { name: 'Test', flows: [] } }, { input: ndIn, output: ndOut, log: () => {} });
  ndIn.write(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'ping' }) + '\n');
  ndIn.end();
  await ndDone;
  const ndText = Buffer.concat(ndChunks).toString('utf8').trim();
  assert.deepEqual(JSON.parse(ndText), { jsonrpc: '2.0', id: 10, result: {} });
});

test('CLI mcp --print-config and feedback --import / --resolution work end-to-end', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'flow-atlas-cli-mcp-'));
  const fbFile = join(scratch, 'feedback.json');
  const cli = join(project, 'bin', 'flow-atlas.mjs');
  const env = { ...process.env, FLOW_FEEDBACK_FILE: fbFile };

  try {
    const snippet = JSON.parse(formatMcpConfigSnippet());
    assert.deepEqual(snippet.mcpServers['flow-atlas'], { command: 'npx', args: ['flow-atlas', 'mcp'] });

    const { stdout: cfgOut } = await exec(process.execPath, [cli, 'mcp', '--print-config'], { env });
    assert.deepEqual(JSON.parse(cfgOut), snippet);

    const token = encodePinsTokenSync([{
      id: 'pin_cli01',
      flowId: 'review',
      scenarioId: 'main',
      stepId: 'draft',
      x: 0.5,
      y: 0.5,
      note: 'Imported from CLI'
    }]);
    const { stdout: impOut } = await exec(process.execPath, [cli, 'feedback', '--import', `https://example.com/#pins=${token}`], { env });
    assert.match(impOut, /Imported 1 pin/);

    const { stdout: resOut } = await exec(process.execPath, [cli, 'feedback', '--resolve', 'pin_cli01', '--resolution', 'Fixed spacing'], { env });
    assert.match(resOut, /Resolved pin_cli01/);

    const store = await readFeedback(fbFile);
    assert.equal(store.pins[0].status, 'resolved');
    assert.equal(store.pins[0].resolution, 'Fixed spacing');
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
