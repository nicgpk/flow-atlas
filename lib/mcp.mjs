import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import {
  capture as defaultCapture,
  readBaseline as defaultReadBaseline,
  readReport as defaultReadReport,
  reconcileReportBaseline
} from './capture.mjs';
import {
  evidence as defaultEvidenceDir,
  feedback as defaultFeedbackFile,
  project as projectRoot,
  target as defaultTarget
} from './config.mjs';
import { discoverApp as defaultDiscoverApp } from './discover.mjs';
import { formatFeedbackMarkdown, importPins, readFeedback, updatePin } from './feedback.mjs';
import { openTarget as defaultOpenTarget } from './local.mjs';

const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PROTOCOL = '2025-03-26';
const MAX_PIN_IMAGES = 4;

let cachedVersion = null;
function packageVersion() {
  if (cachedVersion) return cachedVersion;
  try {
    const pkg = JSON.parse(readFileSync(join(projectRoot, 'package.json'), 'utf8'));
    cachedVersion = pkg.version || '0.3.0';
  } catch {
    cachedVersion = '0.3.0';
  }
  return cachedVersion;
}

export function formatMcpConfigSnippet(configPath) {
  const args = ['flow-atlas', 'mcp'];
  if (configPath) args.push('--config', configPath);
  return JSON.stringify({
    mcpServers: {
      'flow-atlas': {
        command: 'npx',
        args
      }
    }
  }, null, 2);
}

const TOOL_DEFINITIONS = [
  {
    name: 'list_feedback',
    description: 'List design feedback pins (with element selectors, computed styles, repro steps, and step screenshots) recorded in Flow Atlas.',
    inputSchema: {
      type: 'object',
      properties: {
        flowId: { type: 'string', description: 'Optional flow ID filter.' },
        includeResolved: { type: 'boolean', description: 'Include resolved pins in addition to open pins (default false).' },
        includeImages: { type: 'boolean', description: 'Attach step screenshots for pinned screens (default true).' }
      }
    }
  },
  {
    name: 'resolve_pin',
    description: 'Mark a Flow Atlas feedback pin resolved (or reopen it) and optionally record a resolution note.',
    inputSchema: {
      type: 'object',
      properties: {
        pinId: { type: 'string', description: 'Pin identifier (e.g. pin_abc123).' },
        resolution: { type: 'string', description: 'Short summary of the fix applied.' },
        status: { type: 'string', enum: ['resolved', 'open'], description: 'Target pin status (default "resolved").' }
      },
      required: ['pinId']
    }
  },
  {
    name: 'import_feedback',
    description: 'Import feedback pins from a Flow Atlas review link (#pins=...), review token (flow-atlas-pins:...), or JSON string into .flow-atlas/feedback.json.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Review link URL, flow-atlas-pins token, or JSON payload.' }
      },
      required: ['source']
    }
  },
  {
    name: 'get_flow_summary',
    description: 'Return configured flows, latest scenario verification statuses, baseline comparisons, and open feedback pin counts.',
    inputSchema: {
      type: 'object',
      properties: {
        flowId: { type: 'string', description: 'Optional flow ID filter.' }
      }
    }
  },
  {
    name: 'capture_flows',
    description: 'Run headless Chromium capture for all or specified flows and return scenario verification status and visual/behavior diffs.',
    inputSchema: {
      type: 'object',
      properties: {
        flowIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of flow IDs to capture; omits to capture all configured flows.'
        },
        saveBaseline: { type: 'boolean', description: 'Pin the captured result as the comparison baseline.' }
      }
    }
  },
  {
    name: 'discover_app',
    description: 'Explore a running web app in one pass (same-origin routes and safe interactive states) to synthesize a multi-flow, cross-linked flow-atlas.config.json for the bird\'s-eye Atlas view.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Starting HTTP(S) URL of the running app (e.g. http://localhost:3000/).' },
        configPath: { type: 'string', description: 'Path to write flow-atlas.config.json (default ./flow-atlas.config.json).' },
        routesDir: { type: 'string', description: 'Optional project directory to statically scan for routes and source files.' },
        name: { type: 'string', description: 'Optional project display name.' },
        maxPages: { type: 'integer', description: 'Maximum pages to visit (default 16).' },
        maxDepth: { type: 'integer', description: 'Maximum BFS link depth (default 3).' },
        includeInteractions: { type: 'boolean', description: 'Probe safe buttons/tabs/dialogs for in-page branch states (default true).' },
        force: { type: 'boolean', description: 'Overwrite existing flow-atlas.config.json instead of merging new flows (default false).' },
        capture: { type: 'boolean', description: 'Immediately run headless capture after generating config (default false).' }
      },
      required: ['url']
    }
  }
];

const RESOURCE_DEFINITIONS = [
  {
    uri: 'flow-atlas://feedback',
    name: 'Open Design Feedback',
    description: 'Markdown summary of open Flow Atlas feedback pins.',
    mimeType: 'text/markdown'
  },
  {
    uri: 'flow-atlas://summary',
    name: 'Flow Atlas Summary',
    description: 'Configured flows, scenario statuses, and open pin counts.',
    mimeType: 'application/json'
  }
];

function flowMetadata(target) {
  const flows = Array.isArray(target?.flows) ? target.flows : [];
  const flowTitles = Object.fromEntries(flows.map(f => [f.id, f.title]));
  const flowSources = Object.fromEntries(
    flows.filter(f => Array.isArray(f.source) && f.source.length).map(f => [f.id, f.source])
  );
  return { flows, flowTitles, flowSources };
}

function resolveStepImagePath(imageRef, evidenceDir, seedDir) {
  if (typeof imageRef !== 'string' || !imageRef.startsWith('/evidence/images/')) return null;
  const name = basename(imageRef);
  if (!name || name === '.' || name === '..') return null;
  for (const dir of [evidenceDir, seedDir]) {
    if (!dir) continue;
    const candidate = join(dir, 'images', name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

async function collectPinImages(pins, report, evidenceDir, seedDir) {
  if (!report?.flows?.length || !pins.length) return [];
  const frameLookup = new Map();
  for (const flow of report.flows) {
    for (const scenario of flow.scenarios || []) {
      for (const frame of scenario.frames || []) {
        const key = `${flow.id}::${scenario.id}::${frame.id}`;
        if (!frameLookup.has(key) && frame.image) frameLookup.set(key, frame.image);
      }
    }
  }
  const seenImages = new Set();
  const blocks = [];
  for (const pin of pins) {
    if (blocks.length >= MAX_PIN_IMAGES) break;
    const imageRef = frameLookup.get(`${pin.flowId}::${pin.scenarioId}::${pin.stepId}`);
    if (!imageRef || seenImages.has(imageRef)) continue;
    const diskPath = resolveStepImagePath(imageRef, evidenceDir, seedDir);
    if (!diskPath) continue;
    seenImages.add(imageRef);
    try {
      const data = (await readFile(diskPath)).toString('base64');
      blocks.push({ type: 'image', data, mimeType: 'image/jpeg' });
    } catch {}
  }
  return blocks;
}

async function buildFlowSummary(deps, flowId) {
  const {
    feedbackFile,
    evidenceDir,
    seedDir,
    target,
    readReportFn,
    readBaselineFn
  } = deps;
  const [rawReport, baseline, store] = await Promise.all([
    readReportFn(evidenceDir, seedDir).catch(() => null),
    readBaselineFn(evidenceDir).catch(() => null),
    readFeedback(feedbackFile)
  ]);
  const report = reconcileReportBaseline(rawReport, baseline);
  const configured = (target?.flows || []).filter(flow => !flowId || flow.id === flowId);
  const reportMap = new Map((report?.flows || []).map(flow => [flow.id, flow]));
  const openByFlow = new Map();
  for (const pin of store.pins || []) {
    if (pin.status === 'resolved') continue;
    openByFlow.set(pin.flowId, (openByFlow.get(pin.flowId) || 0) + 1);
  }
  return {
    project: target?.name || 'Flow Atlas',
    captured: report?.captured || null,
    baseline: report?.baseline || null,
    flows: configured.map(flow => {
      const capturedFlow = reportMap.get(flow.id);
      const scenarios = (capturedFlow?.scenarios || []).map(s => ({
        id: s.id,
        title: s.title,
        status: s.status
      }));
      return {
        id: flow.id,
        title: flow.title,
        openPins: openByFlow.get(flow.id) || 0,
        captured: capturedFlow?.captured || null,
        changesCount: Array.isArray(capturedFlow?.changes) ? capturedFlow.changes.length : 0,
        changes: capturedFlow?.changes || [],
        scenarios
      };
    })
  };
}

export function createMcpHandler(overrides = {}) {
  const deps = {
    feedbackFile: overrides.feedbackFile ?? defaultFeedbackFile,
    evidenceDir: overrides.evidenceDir ?? defaultEvidenceDir,
    seedDir: overrides.seedDir !== undefined ? overrides.seedDir : defaultTarget.seed,
    target: overrides.target ?? defaultTarget,
    readReportFn: overrides.readReportFn ?? defaultReadReport,
    readBaselineFn: overrides.readBaselineFn ?? defaultReadBaseline,
    captureFn: overrides.captureFn ?? defaultCapture,
    discoverFn: overrides.discoverFn ?? defaultDiscoverApp,
    openTargetFn: overrides.openTargetFn ?? defaultOpenTarget,
    version: overrides.version ?? packageVersion(),
    log: overrides.log ?? (msg => process.stderr.write(msg + '\n'))
  };

  async function callTool(name, args = {}) {
    const { flowTitles, flowSources } = flowMetadata(deps.target);

    if (name === 'list_feedback') {
      const flowId = typeof args.flowId === 'string' && args.flowId.trim() ? args.flowId.trim() : '';
      const includeResolved = Boolean(args.includeResolved);
      const includeImages = args.includeImages !== false;
      const store = await readFeedback(deps.feedbackFile);
      const filtered = (store.pins || []).filter(pin =>
        (!flowId || pin.flowId === flowId) &&
        (includeResolved || pin.status !== 'resolved')
      );
      const markdown = filtered.length
        ? formatFeedbackMarkdown(filtered, { includeResolved, flowTitles, flowSources })
        : (includeResolved ? 'No feedback pins recorded.' : 'No open feedback pins.');
      const summary = {
        total: (store.pins || []).length,
        open: (store.pins || []).filter(p => p.status !== 'resolved').length,
        resolved: (store.pins || []).filter(p => p.status === 'resolved').length,
        pins: filtered
      };
      const content = [
        { type: 'text', text: markdown },
        { type: 'text', text: JSON.stringify(summary, null, 2) }
      ];
      if (includeImages && filtered.length) {
        const report = await deps.readReportFn(deps.evidenceDir, deps.seedDir).catch(() => null);
        const images = await collectPinImages(filtered, report, deps.evidenceDir, deps.seedDir);
        content.push(...images);
      }
      return { content };
    }

    if (name === 'resolve_pin') {
      const pinId = typeof args.pinId === 'string' ? args.pinId.trim() : '';
      if (!pinId) {
        return { isError: true, content: [{ type: 'text', text: 'pinId is required.' }] };
      }
      const status = args.status === undefined ? 'resolved' : String(args.status);
      const patch = { status };
      if (args.resolution !== undefined) patch.resolution = String(args.resolution);
      const result = await updatePin(pinId, patch, deps.feedbackFile);
      if (!result) {
        return { isError: true, content: [{ type: 'text', text: 'Unknown pin ID: ' + pinId }] };
      }
      const remainingOpen = (result.store.pins || []).filter(p => p.status !== 'resolved').length;
      return {
        content: [{
          type: 'text',
          text: JSON.stringify({
            pin: result.pin,
            remainingOpen
          }, null, 2)
        }]
      };
    }

    if (name === 'import_feedback') {
      if (typeof args.source !== 'string' || !args.source.trim()) {
        return { isError: true, content: [{ type: 'text', text: 'source is required.' }] };
      }
      const result = await importPins(args.source, deps.feedbackFile, { allowFile: false });
      const lines = [`Imported ${result.imported} pin(s) (${result.skipped} skipped as duplicates).`];
      if (result.pins.length) {
        lines.push('', formatFeedbackMarkdown(result.pins, { includeResolved: true, flowTitles, flowSources }));
      }
      return {
        content: [{ type: 'text', text: lines.join('\n') }]
      };
    }

    if (name === 'get_flow_summary') {
      const flowId = typeof args.flowId === 'string' && args.flowId.trim() ? args.flowId.trim() : '';
      if (flowId && !(deps.target?.flows || []).some(f => f.id === flowId)) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Unknown flow ID: ' + flowId }]
        };
      }
      const summary = await buildFlowSummary(deps, flowId);
      return {
        content: [{ type: 'text', text: JSON.stringify(summary, null, 2) }]
      };
    }

    if (name === 'capture_flows') {
      const configuredIds = (deps.target?.flows || []).map(f => f.id);
      const flowIds = Array.isArray(args.flowIds)
        ? args.flowIds.map(id => String(id).trim()).filter(Boolean)
        : [];
      const unknown = flowIds.filter(id => !configuredIds.includes(id));
      if (unknown.length) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Unknown flow ID(s): ' + unknown.join(', ') + '. Available: ' + configuredIds.join(', ') }]
        };
      }
      const targetApp = await deps.openTargetFn();
      try {
        const report = await deps.captureFn({
          url: targetApp.url,
          ids: flowIds.length ? flowIds : undefined,
          progress: msg => deps.log(String(msg)),
          saveBaseline: Boolean(args.saveBaseline)
        });
        const scenarios = (report?.flows || []).flatMap(f => f.scenarios || []);
        const verified = scenarios.filter(s => s.status === 'verified').length;
        const payload = {
          captured: report?.captured || null,
          verified,
          total: scenarios.length,
          flows: (report?.flows || []).map(f => ({
            id: f.id,
            title: f.title,
            changes: f.changes || [],
            scenarios: (f.scenarios || []).map(s => ({ id: s.id, title: s.title, status: s.status }))
          }))
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
        };
      } finally {
        await targetApp?.close?.();
      }
    }

    if (name === 'discover_app') {
      const url = typeof args.url === 'string' ? args.url.trim() : '';
      if (!url) {
        return { isError: true, content: [{ type: 'text', text: 'url is required.' }] };
      }
      const result = await deps.discoverFn({
        url,
        configPath: typeof args.configPath === 'string' && args.configPath.trim() ? args.configPath.trim() : undefined,
        routesDir: typeof args.routesDir === 'string' && args.routesDir.trim() ? args.routesDir.trim() : undefined,
        name: typeof args.name === 'string' && args.name.trim() ? args.name.trim() : undefined,
        maxPages: args.maxPages,
        maxDepth: args.maxDepth,
        includeInteractions: args.includeInteractions,
        force: Boolean(args.force),
        capture: Boolean(args.capture),
        progress: msg => deps.log(String(msg))
      });
      const reportScenarios = (result.report?.flows || []).flatMap(f => f.scenarios || []);
      const payload = {
        configPath: result.configPath,
        summary: result.summary,
        flows: (result.config?.flows || []).map(f => ({
          id: f.id,
          title: f.title,
          path: f.path,
          pathsCount: f.paths?.length || 1,
          links: f.links || []
        })),
        ...(result.report ? {
          captured: result.report.captured || null,
          verified: reportScenarios.filter(s => s.status === 'verified').length,
          total: reportScenarios.length
        } : {})
      };
      return {
        content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }]
      };
    }

    return {
      isError: true,
      content: [{ type: 'text', text: 'Unknown tool: ' + name }]
    };
  }

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } };
    }
    const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
    const id = hasId ? msg.id : null;
    const method = msg.method;

    if (!hasId || method === 'notifications/initialized' || String(method || '').startsWith('notifications/')) {
      return null;
    }

    try {
      if (method === 'initialize') {
        const requested = msg.params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL;
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'flow-atlas', version: deps.version }
          }
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOL_DEFINITIONS } };
      }
      if (method === 'tools/call') {
        const toolName = msg.params?.name;
        if (typeof toolName !== 'string' || !toolName) {
          return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Tool name is required.' } };
        }
        try {
          const result = await callTool(toolName, msg.params?.arguments || {});
          return { jsonrpc: '2.0', id, result };
        } catch (error) {
          return {
            jsonrpc: '2.0',
            id,
            result: { isError: true, content: [{ type: 'text', text: error.message }] }
          };
        }
      }
      if (method === 'resources/list') {
        return { jsonrpc: '2.0', id, result: { resources: RESOURCE_DEFINITIONS } };
      }
      if (method === 'resources/read') {
        const uri = msg.params?.uri;
        if (uri === 'flow-atlas://feedback') {
          const { flowTitles, flowSources } = flowMetadata(deps.target);
          const store = await readFeedback(deps.feedbackFile);
          const openPins = (store.pins || []).filter(p => p.status !== 'resolved');
          const text = openPins.length
            ? formatFeedbackMarkdown(openPins, { flowTitles, flowSources })
            : '# Flow Atlas Design Feedback\n\nNo open feedback pins.\n';
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'text/markdown', text }] }
          };
        }
        if (uri === 'flow-atlas://summary') {
          const summary = await buildFlowSummary(deps, '');
          return {
            jsonrpc: '2.0',
            id,
            result: { contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(summary, null, 2) }] }
          };
        }
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown resource URI: ' + String(uri || '') } };
      }
      return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + String(method || '') } };
    } catch (error) {
      return { jsonrpc: '2.0', id, error: { code: -32603, message: error.message } };
    }
  };
}

export function startMcpServer(overrides = {}, { input = process.stdin, output = process.stdout, log = msg => process.stderr.write(msg + '\n') } = {}) {
  const handleMessage = createMcpHandler({ ...overrides, log });
  let buffer = Buffer.alloc(0);
  let framingMode = 'ndjson';
  let chain = Promise.resolve();

  function writeFrame(payload, mode) {
    const json = JSON.stringify(payload);
    if (mode === 'lsp') {
      const body = Buffer.from(json, 'utf8');
      output.write(`Content-Length: ${body.length}\r\n\r\n`);
      output.write(body);
    } else {
      output.write(json + '\n');
    }
  }

  function enqueue(rawJson, mode) {
    chain = chain.then(async () => {
      let msg;
      try {
        msg = JSON.parse(rawJson);
      } catch {
        writeFrame({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, mode);
        return;
      }
      const response = await handleMessage(msg);
      if (response) writeFrame(response, mode);
    }).catch(error => {
      log('MCP error: ' + error.message);
    });
  }

  function drainBuffer() {
    while (buffer.length > 0) {
      const head = buffer.subarray(0, Math.min(buffer.length, 64)).toString('utf8');
      if (/^(?:\r?\n)+/.test(head)) {
        const match = /^(?:\r?\n)+/.exec(head);
        buffer = buffer.subarray(match[0].length);
        continue;
      }
      if (/^Content-Length:/i.test(head)) {
        framingMode = 'lsp';
        let sep = buffer.indexOf('\r\n\r\n');
        let sepLen = 4;
        if (sep < 0) {
          sep = buffer.indexOf('\n\n');
          sepLen = 2;
        }
        if (sep < 0) break;
        const header = buffer.subarray(0, sep).toString('utf8');
        const match = /Content-Length:\s*(\d+)/i.exec(header);
        if (!match) {
          buffer = buffer.subarray(sep + sepLen);
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = sep + sepLen;
        if (buffer.length < bodyStart + length) break;
        const body = buffer.subarray(bodyStart, bodyStart + length).toString('utf8');
        buffer = buffer.subarray(bodyStart + length);
        enqueue(body, 'lsp');
      } else {
        const nl = buffer.indexOf('\n');
        if (nl < 0) break;
        const line = buffer.subarray(0, nl).toString('utf8').trim();
        buffer = buffer.subarray(nl + 1);
        if (line) enqueue(line, framingMode === 'lsp' ? 'lsp' : 'ndjson');
      }
    }
  }

  input.on('data', chunk => {
    buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
    drainBuffer();
  });

  return new Promise(resolve => {
    input.once('end', () => {
      chain.then(resolve);
    });
  });
}
