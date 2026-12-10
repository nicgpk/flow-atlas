import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { feedback as defaultFeedbackFile } from './config.mjs';
import { clamp01, formatFeedbackMarkdown } from '../public/feedback.js';

export { formatFeedbackMarkdown };

const VALID_STATUSES = new Set(['open', 'resolved']);
const MAX_NOTE_LEN = 2000;
const MAX_PINS = 500;

function emptyStore() {
  return { version: 1, updated: null, pins: [] };
}

function cleanString(value, maxLen = 200) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, maxLen);
}

function sanitizeElement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tag = cleanString(raw.tag, 40).toLowerCase();
  const selector = cleanString(raw.selector, 240);
  const role = cleanString(raw.role, 40);
  const text = cleanString(raw.text || raw.name, 120);
  const source = cleanString(raw.source, 160);
  let rect;
  const rawRect = raw.rect || raw.r;
  if (Array.isArray(rawRect) && rawRect.length === 4 && rawRect.every(n => Number.isFinite(Number(n)))) {
    rect = rawRect.map(clamp01);
  }
  let styles;
  if (raw.styles && typeof raw.styles === 'object' && !Array.isArray(raw.styles)) {
    const entries = Object.entries(raw.styles)
      .slice(0, 12)
      .map(([k, v]) => [cleanString(k, 32), cleanString(String(v ?? ''), 96)])
      .filter(([k, v]) => k && v);
    if (entries.length) styles = Object.fromEntries(entries);
  }
  if (!tag && !selector && !text) return null;
  return {
    ...(tag ? { tag } : {}),
    ...(role ? { role } : {}),
    ...(selector ? { selector } : {}),
    ...(text ? { text } : {}),
    ...(rect ? { rect } : {}),
    ...(styles ? { styles } : {}),
    ...(source ? { source } : {})
  };
}

function sanitizeViewport(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const width = Number(raw.width);
  const height = Number(raw.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 10000 || height > 10000) return null;
  return { width, height };
}

export function validatePinInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw Error('Feedback payload must be an object.');
  }
  const flowId = cleanString(input.flowId, 80);
  const scenarioId = cleanString(input.scenarioId, 80);
  const stepId = cleanString(input.stepId, 80);
  const note = cleanString(input.note, MAX_NOTE_LEN);
  if (!flowId || !scenarioId || !stepId) throw Error('Pin requires flowId, scenarioId, and stepId.');
  if (!note) throw Error('Enter a comment before saving the pin.');
  const x = Number(input.x);
  const y = Number(input.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) {
    throw Error('Pin coordinates must be numbers between 0 and 1.');
  }
  const status = input.status === undefined ? 'open' : String(input.status);
  if (!VALID_STATUSES.has(status)) throw Error('Pin status must be "open" or "resolved".');
  const now = new Date().toISOString();
  const repro = Array.isArray(input.repro)
    ? input.repro.slice(0, 32).map(step => cleanString(String(step ?? ''), 120)).filter(Boolean)
    : [];
  return {
    id: 'pin_' + randomUUID().replace(/-/g, '').slice(0, 12),
    flowId,
    flowTitle: cleanString(input.flowTitle, 140),
    scenarioId,
    pathTitle: cleanString(input.pathTitle, 140),
    stepId,
    stepTitle: cleanString(input.stepTitle, 140),
    pageUrl: cleanString(input.pageUrl, 240),
    viewport: sanitizeViewport(input.viewport),
    x: clamp01(x),
    y: clamp01(y),
    note,
    element: sanitizeElement(input.element),
    repro,
    status,
    resolution: cleanString(input.resolution, 500),
    createdAt: now,
    updatedAt: now
  };
}

async function atomicWriteJson(file, data) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
  return data;
}

export async function readFeedback(file = defaultFeedbackFile) {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.pins)) return emptyStore();
    return {
      version: 1,
      updated: typeof parsed.updated === 'string' ? parsed.updated : null,
      pins: parsed.pins
    };
  } catch (error) {
    if (error.code === 'ENOENT') return emptyStore();
    throw error;
  }
}

export async function addPin(input, file = defaultFeedbackFile) {
  const pin = validatePinInput(input);
  const store = await readFeedback(file);
  if (store.pins.length >= MAX_PINS) throw Error(`Feedback limit reached (${MAX_PINS} pins). Delete or clear old pins first.`);
  const next = { version: 1, updated: pin.updatedAt, pins: [...store.pins, pin] };
  await atomicWriteJson(file, next);
  return { pin, store: next };
}

export async function updatePin(id, patch, file = defaultFeedbackFile) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw Error('Update payload must be an object.');
  }
  const store = await readFeedback(file);
  const idx = store.pins.findIndex(item => item.id === id);
  if (idx < 0) return null;
  const current = store.pins[idx];
  const updated = { ...current };
  if (patch.note !== undefined) {
    const note = cleanString(patch.note, MAX_NOTE_LEN);
    if (!note) throw Error('Pin note cannot be empty.');
    updated.note = note;
  }
  if (patch.status !== undefined) {
    const status = String(patch.status);
    if (!VALID_STATUSES.has(status)) throw Error('Pin status must be "open" or "resolved".');
    updated.status = status;
  }
  if (patch.resolution !== undefined) {
    updated.resolution = cleanString(patch.resolution, 500);
  }
  updated.updatedAt = new Date().toISOString();
  const pins = store.pins.slice();
  pins[idx] = updated;
  const next = { version: 1, updated: updated.updatedAt, pins };
  await atomicWriteJson(file, next);
  return { pin: updated, store: next };
}

export async function deletePin(id, file = defaultFeedbackFile) {
  const store = await readFeedback(file);
  const pins = store.pins.filter(item => item.id !== id);
  if (pins.length === store.pins.length) return null;
  const next = { version: 1, updated: new Date().toISOString(), pins };
  await atomicWriteJson(file, next);
  return { id, store: next };
}
