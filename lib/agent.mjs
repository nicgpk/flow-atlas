import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { feedback as defaultFeedbackFile, target as defaultTarget } from './config.mjs';
import { formatFeedbackMarkdown, readFeedback, updatePin } from './feedback.mjs';

export const AGENT_PRESETS = [
  {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    command: 'codex exec -s workspace-write --skip-git-repo-check -o {outputFile} -i {image} -- -',
    commandNoImage: 'codex exec -s workspace-write --skip-git-repo-check -o {outputFile} -'
  },
  {
    id: 'herdr',
    label: 'Herdr',
    binary: 'hc',
    command: 'hc run --rm --cwd {cwd} -- codex exec -s workspace-write --skip-git-repo-check --add-dir {promptDir} -o {outputFile} -i {image} -- "Read and apply the UI feedback in {promptFile}."',
    commandNoImage: 'hc run --rm --cwd {cwd} -- codex exec -s workspace-write --skip-git-repo-check --add-dir {promptDir} -o {outputFile} -- "Read and apply the UI feedback in {promptFile}."'
  },
  {
    id: 'claude',
    label: 'Claude Code',
    binary: 'claude',
    command: 'claude -p',
    commandNoImage: 'claude -p'
  }
];

const VALID_MODES = new Set(['unconfigured', 'connected', 'skipped']);
const PRESET_BY_ID = new Map(AGENT_PRESETS.map(p => [p.id, p]));
const MAX_COMMAND_LEN = 320;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;

export function agentConfigPath(feedbackFile = defaultFeedbackFile) {
  return join(dirname(feedbackFile), 'agent.json');
}

export function commandExists(binary, envPath = process.env.PATH || '') {
  if (!binary || typeof binary !== 'string') return false;
  const dirs = String(envPath).split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? ['', '.exe', '.cmd', '.bat', '.ps1']
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      if (existsSync(join(dir, binary + ext))) return true;
    }
  }
  return false;
}

export function detectAvailableAgents(envPath = process.env.PATH || '') {
  return AGENT_PRESETS.map(preset => ({
    id: preset.id,
    label: preset.label,
    installed: commandExists(preset.binary, envPath),
    defaultCommand: preset.command
  }));
}

export function resolveAgentSpec(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return null;
  const lower = raw.toLowerCase();
  if (PRESET_BY_ID.has(lower)) {
    const preset = PRESET_BY_ID.get(lower);
    return { preset: preset.id, label: preset.label, command: preset.command };
  }
  return { preset: 'custom', label: inferAgentLabel(raw), command: raw.slice(0, MAX_COMMAND_LEN) };
}

function inferAgentLabel(command, presetId = 'custom') {
  if (presetId && PRESET_BY_ID.has(presetId)) return PRESET_BY_ID.get(presetId).label;
  const first = String(command || '').trim().split(/\s+/)[0] || '';
  const bin = basename(first).replace(/\.(?:exe|cmd|bat|ps1|mjs|js|sh)$/i, '').toLowerCase();
  if (bin === 'codex') return 'Codex';
  if (bin === 'hc' || bin === 'herdr') return 'Herdr';
  if (bin === 'claude') return 'Claude Code';
  return bin ? bin.slice(0, 24) : 'Local agent';
}

function defaultConfig() {
  return { version: 1, mode: 'unconfigured', preset: '', command: '', autoSend: false, updated: null };
}

async function atomicWriteJson(file, data) {
  await mkdir(dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return data;
}

export async function readAgentConfig(file = agentConfigPath()) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return defaultConfig();
    const mode = VALID_MODES.has(parsed.mode) ? parsed.mode : 'unconfigured';
    const preset = typeof parsed.preset === 'string' ? parsed.preset.trim().slice(0, 32) : '';
    const command = typeof parsed.command === 'string' ? parsed.command.trim().slice(0, MAX_COMMAND_LEN) : '';
    return {
      version: 1,
      mode: mode === 'connected' && !command ? 'unconfigured' : mode,
      preset,
      command,
      autoSend: Boolean(parsed.autoSend),
      updated: typeof parsed.updated === 'string' ? parsed.updated : null
    };
  } catch (error) {
    if (error.code === 'ENOENT') return defaultConfig();
    return defaultConfig();
  }
}

export async function saveAgentConfig(patch, file = agentConfigPath()) {
  const current = await readAgentConfig(file);
  const mode = patch?.mode !== undefined ? String(patch.mode) : current.mode;
  if (!VALID_MODES.has(mode)) {
    const err = Error('Agent mode must be "unconfigured", "connected", or "skipped".');
    err.status = 400;
    throw err;
  }
  let preset = patch?.preset !== undefined ? String(patch.preset).trim().slice(0, 32) : current.preset;
  let command = patch?.command !== undefined ? String(patch.command).trim().slice(0, MAX_COMMAND_LEN) : current.command;
  if (mode === 'connected') {
    if (!command && PRESET_BY_ID.has(preset)) {
      command = PRESET_BY_ID.get(preset).command;
    }
    if (!command) {
      const err = Error('Choose an agent preset or enter a local CLI command.');
      err.status = 400;
      throw err;
    }
    if (!preset) {
      const matched = resolveAgentSpec(command);
      preset = matched?.preset || 'custom';
    }
  }
  const autoSend = patch?.autoSend !== undefined ? Boolean(patch.autoSend) : current.autoSend;
  const next = {
    version: 1,
    mode,
    preset,
    command,
    autoSend: mode === 'connected' ? autoSend : false,
    updated: new Date().toISOString()
  };
  return atomicWriteJson(file, next);
}

function quoteShellArg(value) {
  const str = String(value ?? '');
  if (!str) return '""';
  if (/^[a-zA-Z0-9_./:\\-]+$/.test(str)) return str;
  return `"${str.replace(/"/g, '\\"')}"`;
}

export function buildAgentCommand(config, { imagePath = '', promptFile = '', promptDir = '', outputFile = '', cwd = '' } = {}) {
  let template = String(config?.command || '').trim();
  const preset = PRESET_BY_ID.get(config?.preset);
  if (!imagePath && preset && template === preset.command && preset.commandNoImage) {
    template = preset.commandNoImage;
  }
  if (!imagePath) {
    template = template.replace(/\s+(?:-i|--image)\s+\{image\}(?:\s+--)?/g, '').replace(/\{image\}/g, '');
  } else {
    template = template.replace(/\{image\}/g, quoteShellArg(imagePath));
  }
  template = template.replace(/\{promptFile\}/g, promptFile ? quoteShellArg(promptFile) : '');
  template = template.replace(/\{promptDir\}/g, promptDir ? quoteShellArg(promptDir) : '');
  template = template.replace(/\{outputFile\}/g, outputFile ? quoteShellArg(outputFile) : '');
  template = template.replace(/\{cwd\}/g, cwd ? quoteShellArg(cwd) : '');
  return template.replace(/\s+/g, ' ').trim();
}

export function buildAgentPrompt(pins, { report, flows = [], evidenceDir, seedDir } = {}) {
  const flowTitles = Object.fromEntries((flows || []).map(f => [f.id, f.title]));
  const flowSources = Object.fromEntries(
    (flows || []).filter(f => Array.isArray(f.source) && f.source.length).map(f => [f.id, f.source])
  );
  const body = formatFeedbackMarkdown(pins, { includeResolved: false, flowTitles, flowSources });
  const imagePaths = [];
  for (const pin of pins) {
    const imgPath = resolvePinImagePath(pin, report, evidenceDir, seedDir);
    if (imgPath && !imagePaths.includes(imgPath)) imagePaths.push(imgPath);
  }
  const lines = [
    body.trim(),
    '',
    ...(imagePaths.length ? ['## Captured Step Screenshots', ...imagePaths.map(p => `- \`${p}\``), ''] : []),
    '## Instructions',
    'Apply the requested UI changes directly in this workspace. Keep changes focused on the pinned elements and output a short one-line summary of what you changed when finished.'
  ];
  return { prompt: lines.join('\n') + '\n', imagePath: imagePaths[0] || '', imagePaths };
}

function resolvePinImagePath(pin, report, evidenceDir, seedDir) {
  const flow = report?.flows?.find(f => f.id === pin.flowId);
  const scenario = flow?.scenarios?.find(s => s.id === pin.scenarioId) || flow?.scenarios?.[0];
  const frame = scenario?.frames?.find(f => f.id === pin.stepId);
  const imageRef = frame?.image;
  if (typeof imageRef !== 'string' || !imageRef.startsWith('/evidence/images/')) return '';
  const name = basename(imageRef);
  if (!name || name === '.' || name === '..') return '';
  for (const dir of [evidenceDir, seedDir]) {
    if (!dir) continue;
    const candidate = join(dir, 'images', name);
    if (existsSync(candidate)) return candidate;
  }
  return '';
}

function lastNonEmptyLine(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  return (lines.at(-1) || '').slice(0, 180);
}

function lastMeaningfulError(text) {
  const lines = String(text || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!/^\[hc\]\s+\S+\s+exited\b/i.test(lines[i])) return lines[i].slice(0, 180);
  }
  return (lines.at(-1) || '').slice(0, 180);
}

export function createAgentRunner({
  cwd = process.cwd(),
  feedbackFile = defaultFeedbackFile,
  configFile = agentConfigPath(feedbackFile),
  evidenceDir,
  seedDir = defaultTarget.seed,
  flows = defaultTarget.flows || [],
  initialCommand = '',
  timeoutMs = DEFAULT_TIMEOUT_MS,
  getReport = async () => null,
  onStateChange = () => {},
  onFeedbackUpdated = () => {},
  onRecapture = () => {}
} = {}) {
  const available = detectAvailableAgents();
  let config = defaultConfig();
  let initialized = false;
  const jobs = [];
  let activeJob = null;
  let activeChild = null;
  let running = false;
  let lastLine = '';
  let lastError = '';
  let lastRunAt = null;
  let cancelled = false;

  async function init() {
    if (initialized) return getState();
    initialized = true;
    const saved = await readAgentConfig(configFile);
    const cliSpec = resolveAgentSpec(initialCommand);
    if (cliSpec) {
      config = {
        ...saved,
        mode: 'connected',
        preset: cliSpec.preset,
        command: cliSpec.command
      };
    } else {
      config = saved;
    }
    emit();
    return getState();
  }

  function getState() {
    const label = config.command ? inferAgentLabel(config.command, config.preset) : '';
    return {
      mode: config.mode,
      preset: config.preset,
      label,
      command: config.command,
      autoSend: Boolean(config.autoSend && config.mode === 'connected'),
      available,
      running,
      activePinIds: activeJob ? activeJob.pinIds.slice() : [],
      queuedCount: jobs.reduce((sum, j) => sum + j.pinIds.length, 0),
      lastLine,
      lastError,
      lastRunAt
    };
  }

  function emit() {
    onStateChange(getState());
  }

  async function configure(patch) {
    await init();
    config = await saveAgentConfig(patch, configFile);
    lastError = '';
    lastLine = '';
    emit();
    return getState();
  }

  function shouldAutoSend() {
    return config.mode === 'connected' && Boolean(config.autoSend) && Boolean(config.command);
  }

  async function dispatch({ pinIds = null, flowId = '' } = {}) {
    await init();
    if (config.mode !== 'connected' || !config.command) {
      const err = Error('Connect a local agent first before dispatching feedback.');
      err.status = 409;
      throw err;
    }
    const store = await readFeedback(feedbackFile);
    const requested = Array.isArray(pinIds) && pinIds.length ? new Set(pinIds.map(String)) : null;
    const selected = (store.pins || []).filter(pin => {
      if (pin.status === 'resolved') return false;
      if (requested) return requested.has(pin.id);
      return !flowId || pin.flowId === flowId;
    });
    if (!selected.length) {
      const err = Error('No open pins to send.');
      err.status = 400;
      throw err;
    }
    const inFlight = new Set([
      ...(activeJob ? activeJob.pinIds : []),
      ...jobs.flatMap(j => j.pinIds)
    ]);
    const fresh = selected.filter(pin => !inFlight.has(pin.id));
    if (!fresh.length) {
      return { accepted: 0, state: getState() };
    }
    jobs.push({
      id: randomUUID().slice(0, 8),
      pinIds: fresh.map(p => p.id),
      flowIds: [...new Set(fresh.map(p => p.flowId))]
    });
    lastError = '';
    emit();
    if (!running) void drain();
    return { accepted: fresh.length, pinIds: fresh.map(p => p.id), state: getState() };
  }

  function cancel() {
    jobs.length = 0;
    if (activeChild) {
      cancelled = true;
      try { activeChild.kill(); } catch {}
    }
    emit();
    return getState();
  }

  async function drain() {
    if (running) return;
    running = true;
    emit();
    try {
      while (jobs.length) {
        const job = jobs.shift();
        activeJob = job;
        cancelled = false;
        lastLine = '';
        lastError = '';
        emit();
        await runJob(job);
        activeJob = null;
        activeChild = null;
        emit();
      }
    } finally {
      running = false;
      activeJob = null;
      activeChild = null;
      emit();
    }
  }

  async function runJob(job) {
    const store = await readFeedback(feedbackFile);
    const pins = (store.pins || []).filter(p => job.pinIds.includes(p.id) && p.status !== 'resolved');
    if (!pins.length) return;
    const report = await getReport().catch(() => null);
    const { prompt, imagePath } = buildAgentPrompt(pins, { report, flows, evidenceDir, seedDir });
    const promptDir = dirname(feedbackFile);
    await mkdir(promptDir, { recursive: true });
    const promptFile = join(promptDir, `.agent-prompt-${job.id}.md`);
    const outputFile = join(promptDir, `.agent-output-${job.id}.txt`);
    await writeFile(promptFile, prompt, 'utf8');
    const cmd = buildAgentCommand(config, { imagePath, promptFile, promptDir, outputFile, cwd });
    const label = inferAgentLabel(config.command, config.preset);
    let output = '';
    let timedOut = false;

    try {
      const code = await new Promise((resolveCode, rejectErr) => {
        const child = spawn(cmd, {
          cwd,
          shell: true,
          stdio: ['pipe', 'pipe', 'pipe'],
          env: {
            ...process.env,
            FLOW_ATLAS_PIN_IDS: pins.map(p => p.id).join(','),
            FLOW_ATLAS_FLOW_IDS: job.flowIds.join(','),
            FLOW_ATLAS_IMAGE_PATH: imagePath,
            FLOW_ATLAS_PROMPT_FILE: promptFile,
            FLOW_ATLAS_OUTPUT_FILE: outputFile
          }
        });
        activeChild = child;
        const timer = setTimeout(() => {
          timedOut = true;
          try { child.kill(); } catch {}
        }, timeoutMs);
        const onChunk = chunk => {
          const text = chunk.toString('utf8');
          output = (output + text).slice(-4000);
          const line = lastNonEmptyLine(text);
          if (line) {
            lastLine = line;
            emit();
          }
        };
        child.stdout?.on('data', onChunk);
        child.stderr?.on('data', onChunk);
        child.on('error', err => {
          clearTimeout(timer);
          rejectErr(err);
        });
        child.on('close', exitCode => {
          clearTimeout(timer);
          resolveCode(exitCode ?? 1);
        });
        try {
          child.stdin?.end(prompt);
        } catch {}
      });

      lastRunAt = new Date().toISOString();
      if (cancelled) {
        lastError = 'Agent run cancelled.';
        return;
      }
      if (timedOut) {
        lastError = `${label} timed out after ${Math.round(timeoutMs / 60000)}m.`;
        return;
      }
      if (code !== 0) {
        lastError = lastMeaningfulError(output) || `${label} exited with code ${code}.`;
        return;
      }
      const savedOutput = await readFile(outputFile, 'utf8').catch(() => '');
      const summary = lastNonEmptyLine(savedOutput) || lastNonEmptyLine(output) || `Applied by ${label}`;
      let latestStore = null;
      for (const pin of pins) {
        const updated = await updatePin(pin.id, { status: 'resolved', resolution: summary }, feedbackFile);
        if (updated?.store) latestStore = updated.store;
      }
      if (latestStore) onFeedbackUpdated(latestStore);
      if (job.flowIds.length) onRecapture(job.flowIds);
    } catch (error) {
      lastRunAt = new Date().toISOString();
      lastError = error?.message || `Could not launch ${label}.`;
    } finally {
      await unlink(promptFile).catch(() => {});
      await unlink(outputFile).catch(() => {});
    }
  }

  return { init, getState, configure, shouldAutoSend, dispatch, cancel };
}
