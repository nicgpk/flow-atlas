import { createServer } from 'node:http';
import { existsSync, watch } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { capture, inspectSources, pinBaseline, readBaseline, readReport, reconcileReportBaseline, unpinBaseline } from './lib/capture.mjs';
import { openTarget, sendFile, serveTarget, targetAvailable } from './lib/local.mjs';
import { agentCommand, evidence, feedback, project, target } from './lib/config.mjs';
import { createAgentRunner } from './lib/agent.mjs';
import { addPin, deletePin, importPins, readFeedback, updatePin } from './lib/feedback.mjs';
import { saveRecording, validRecording } from './lib/recordings.mjs';

const port = Number(process.env.PORT || 4328);
const base = 'http://127.0.0.1:' + port;
const { flows } = target;
const connected = targetAvailable();
const targetBase = target.baseURL || '/target/';
const state = { running: false, progress: '', error: '', revision: '', feedbackRevision: '', watching: false, connected,
  project: target.name, targetBase, recordable: connected && !target.baseURL, demo: target.demo, featured: target.featured, agent: null };
const agentRunner = createAgentRunner({
  cwd: target.sourceRoot || process.cwd(),
  feedbackFile: feedback,
  evidenceDir: evidence,
  seedDir: target.seed,
  flows,
  initialCommand: agentCommand,
  getReport: () => readReport(),
  onStateChange: next => { state.agent = next; },
  onFeedbackUpdated: store => { state.feedbackRevision = store.updated || ''; },
  onRecapture: ids => { if (connected && ids.length) queue(ids); }
});
state.agent = agentRunner.getState();
const pending = new Set();
let debounce;
function queue(ids) {
  for (const id of ids) pending.add(id);
  if (!state.running) void runPending();
}
async function runPending() {
  state.running = true;
  state.error = '';
  let app;
  try {
    app = await openTarget();
    while (pending.size) {
      const ids = [...pending];
      pending.clear();
      const report = await capture({ url: app.url, ids, progress: message => { state.progress = message; } });
      state.revision = report.id;
    }
  } catch (e) { state.error = e.message; }
  finally { app?.close(); state.running = false; state.progress = ''; }
}
const json = (res, status, body) => res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body));
const trustedRequest = req => {
  const origin = req.headers.origin;
  return (!origin || origin === 'http://' + req.headers.host) && req.headers['x-flow-atlas'] === 'capture';
};
async function readJsonBody(req, limit = 65536) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) {
      const err = Error('Payload too large.');
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    const err = Error('Invalid JSON payload.');
    err.status = 400;
    throw err;
  }
}
const server = createServer(async (req, res) => {
  try {
    // Only loopback clients from this app can trigger a browser run.
    if (!['127.0.0.1:' + port, 'localhost:' + port].includes(req.headers.host)) { res.writeHead(403).end(); return; }
    const url = new URL(req.url, base);
    const path = decodeURIComponent(url.pathname);
    if (path === '/api/baseline' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      if (state.running) { json(res, 409, { error: 'Wait for the current capture to finish.' }); return; }
      if (req.method === 'POST') {
        try {
          const report = await pinBaseline(evidence, target.seed);
          state.revision = report.id;
          json(res, 200, { baseline: report.baseline });
        } catch (e) { json(res, 409, { error: e.message }); }
        return;
      }
      const report = await unpinBaseline(evidence, target.seed);
      state.revision = report?.id || '';
      json(res, 200, { baseline: null });
      return;
    }
    if (['/api/capture', '/api/recordings'].includes(path) && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      if (!connected) { json(res, 409, { error: 'Start Flow Atlas with a project configuration to capture this app.' }); return; }
      const id = url.searchParams.get('flow');
      if (id && !flows.some(f => f.id === id)) { json(res, 400, { error: 'Unknown journey.' }); return; }
      if (path === '/api/recordings') {
        if (!state.recordable) { json(res, 409, { error: 'Interactive recording requires a publicDir target.' }); return; }
        if (!id) { json(res, 400, { error: 'Choose a journey.' }); return; }
        const chunks = []; let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 192000) { json(res, 413, { error: 'Record a shorter scenario.' }); return; }
          chunks.push(chunk);
        }
        let spec;
        try { spec = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
        if (!validRecording(spec)) { json(res, 400, { error: 'Enter a scenario name and record at least one action.' }); return; }
        const scenario = await saveRecording(id, spec);
        queue([id]); json(res, 201, { scenario }); return;
      }
      if (!state.running) queue(id ? [id] : flows.map(f => f.id));
      json(res, 202, state); return;
    }
    if (path === '/api/feedback' && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      try {
        const body = await readJsonBody(req);
        const { pin, store } = await addPin(body, feedback);
        state.feedbackRevision = store.updated || '';
        let dispatched = false;
        if (agentRunner.shouldAutoSend()) {
          try {
            const sent = await agentRunner.dispatch({ pinIds: [pin.id] });
            dispatched = sent.accepted > 0;
          } catch {}
        }
        json(res, 201, { pin, feedback: store, dispatched, agent: agentRunner.getState() });
      } catch (e) { json(res, e.status || 400, { error: e.message }); }
      return;
    }
    if (path === '/api/feedback/dispatch' && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      try {
        const body = await readJsonBody(req);
        const result = await agentRunner.dispatch({
          pinIds: Array.isArray(body?.pinIds) ? body.pinIds : null,
          flowId: typeof body?.flowId === 'string' ? body.flowId : ''
        });
        json(res, 202, result);
      } catch (e) { json(res, e.status || 400, { error: e.message }); }
      return;
    }
    if (path === '/api/agent/config' && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      try {
        const body = await readJsonBody(req);
        const agent = await agentRunner.configure(body);
        json(res, 200, { agent });
      } catch (e) { json(res, e.status || 400, { error: e.message }); }
      return;
    }
    if (path === '/api/agent/cancel' && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      json(res, 200, { agent: agentRunner.cancel() });
      return;
    }
    if (path === '/api/feedback/import' && req.method === 'POST') {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      try {
        const body = await readJsonBody(req, 524288);
        const result = await importPins(body?.source, feedback, { allowFile: false });
        state.feedbackRevision = result.store.updated || '';
        json(res, 200, { imported: result.imported, skipped: result.skipped, feedback: result.store });
      } catch (e) { json(res, e.status || 400, { error: e.message }); }
      return;
    }
    const feedbackItem = /^\/api\/feedback\/([a-z0-9_-]+)$/i.exec(path);
    if (feedbackItem && (req.method === 'PATCH' || req.method === 'DELETE')) {
      if (!trustedRequest(req)) { res.writeHead(403).end(); return; }
      const pinId = feedbackItem[1];
      try {
        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const result = await updatePin(pinId, body, feedback);
          if (!result) { json(res, 404, { error: 'Pin not found.' }); return; }
          state.feedbackRevision = result.store.updated || '';
          json(res, 200, { pin: result.pin, feedback: result.store });
        } else {
          const result = await deletePin(pinId, feedback);
          if (!result) { json(res, 404, { error: 'Pin not found.' }); return; }
          state.feedbackRevision = result.store.updated || '';
          json(res, 200, { id: pinId, feedback: result.store });
        }
      } catch (e) { json(res, e.status || 400, { error: e.message }); }
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (path === '/api/status') { json(res, 200, state); return; }
    if (path === '/api/agent') { await agentRunner.init(); json(res, 200, agentRunner.getState()); return; }
    if (path === '/api/feedback') { json(res, 200, await readFeedback(feedback)); return; }
    if (path === '/api/report') {
      const [report, baseline] = await Promise.all([readReport(), readBaseline().catch(() => null)]);
      json(res, 200, reconcileReportBaseline(report, baseline));
      return;
    }
    if (path.startsWith('/target/')) { await serveTarget(req, res, path.slice(8)); return; }
    if (target.demo && path.startsWith('/portfolio/')) { await serveTarget(req, res, path.slice(11)); return; }
    if (/^\/evidence\/images\/[a-f0-9]{24}\.jpg$/.test(path)) {
      const image = path.slice(10);
      await sendFile(req, res, target.seed && !existsSync(join(evidence, image)) ? target.seed : evidence, image);
      return;
    }
    if (['/walkthrough', '/walkthrough.jpg', '/walkthrough.mp4'].includes(path)) {
      const file = path === '/walkthrough' ? 'watch.html' : path.slice(1);
      await sendFile(req, res, join(project, 'demo'), file, path === '/walkthrough.mp4' ? 'video/mp4' : undefined);
      return;
    }
    await sendFile(req, res, join(project, 'public'), path === '/' ? 'index.html' : path.slice(1));
  } catch (e) {
    if (!res.headersSent) json(res, e instanceof URIError ? 400 : 500, { error: 'The requested resource could not be read.' });
    else res.end();
  }
});
server.listen(port, '127.0.0.1', async () => {
  console.log('Flow Atlas listening at ' + base + '/');
  const [report, initialFeedback] = await Promise.all([
    readReport(),
    readFeedback(feedback).catch(() => null),
    agentRunner.init().catch(() => null)
  ]);
  state.revision = report?.id || '';
  state.feedbackRevision = initialFeedback?.updated || '';
  await mkdir(evidence, { recursive:true });
  await mkdir(dirname(feedback), { recursive: true });
  watch(evidence, async (_event, name) => {
    if (name?.toString() === 'report.json') {
      try { state.revision = (await readReport())?.id || ''; } catch (e) { state.error = e.message; }
    }
  }).on('error', e => { state.error = e.message; });
  watch(dirname(feedback), async (_event, name) => {
    if (name?.toString() === basename(feedback)) {
      try { state.feedbackRevision = (await readFeedback(feedback))?.updated || ''; } catch {}
    }
  }).on('error', () => {});
  if (!connected) return;
  if (process.env.FLOW_WATCH !== '0') {
    const files = new Map();
    for (const flow of flows) {
      for (const file of flow.source) {
        const directory = dirname(join(target.sourceRoot, file));
        if (!files.has(directory)) files.set(directory, new Map());
        const map = files.get(directory);
        map.set(basename(file), [...(map.get(basename(file)) || []), flow.id]);
      }
    }
    const changed = new Set();
    for (const [directory, targets] of files) {
      if (!existsSync(directory)) continue;
      const watcher = watch(directory, (_event, name) => {
        const ids = name ? targets.get(String(name)) : [...targets.values()].flat();
        if (!ids) return;
        for (const id of ids) changed.add(id);
        clearTimeout(debounce);
        debounce = setTimeout(() => { queue([...changed]); changed.clear(); }, 750);
      });
      state.watching = true;
      watcher.on('error', e => { state.watching = false; state.error = e.message; });
    }
  }
  try {
    const stale = [];
    for (const flow of flows) {
      const entry = report?.flows.find(f => f.id === flow.id);
      if (!entry?.surface || entry.source.fingerprint !== (await inspectSources(flow)).fingerprint) stale.push(flow.id);
    }
    if (stale.length) queue(stale);
  } catch (e) { state.error = e.message; }
});
