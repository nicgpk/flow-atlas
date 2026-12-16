import { mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { feedback as defaultFeedbackFile } from './config.mjs';
import { clamp01, extractPinsToken, formatFeedbackMarkdown } from '../public/feedback.js';

export { formatFeedbackMarkdown };

const VALID_STATUSES = new Set(['open', 'resolved']);
const MAX_NOTE_LEN = 2000;
const MAX_PINS = 500;
const MAX_IMPORT_BYTES = 512 * 1024;
const PIN_ID_RE = /^pin_[a-z0-9_-]{4,32}$/i;

export function feedbackMarkdownPath(file = defaultFeedbackFile) {
  return join(dirname(file), 'FEEDBACK.md');
}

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

export function validatePinInput(input, { preserveId = false } = {}) {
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
  const id = preserveId && typeof input.id === 'string' && PIN_ID_RE.test(input.id.trim())
    ? input.id.trim()
    : 'pin_' + randomUUID().replace(/-/g, '').slice(0, 12);
  return {
    id,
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

async function atomicWriteText(file, text) {
  const dir = dirname(file);
  await mkdir(dir, { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, text, 'utf8');
    await rename(temp, file);
  } finally {
    await unlink(temp).catch(() => {});
  }
}

async function atomicWriteJson(file, data) {
  await atomicWriteText(file, JSON.stringify(data, null, 2) + '\n');
  return data;
}

async function syncFeedbackMarkdown(store, file = defaultFeedbackFile) {
  const openPins = (store?.pins || []).filter(pin => pin.status !== 'resolved');
  const md = openPins.length
    ? formatFeedbackMarkdown(store.pins)
    : '# Flow Atlas Design Feedback\n\nNo open feedback pins.\n';
  await atomicWriteText(feedbackMarkdownPath(file), md);
}

export function encodePinsTokenSync(pins) {
  const clean = (Array.isArray(pins) ? pins : []).map(pin => {
    const copy = { ...pin };
    if (!copy.resolution) delete copy.resolution;
    return copy;
  });
  const compressed = deflateRawSync(Buffer.from(JSON.stringify({ v: 1, pins: clean }), 'utf8'));
  return 'z1.' + compressed.toString('base64url');
}

function extractPinsArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object' && Array.isArray(parsed.pins)) return parsed.pins;
  throw Error('Feedback payload must contain a pins array.');
}

export async function decodeFeedbackSource(source, { allowFile = false } = {}) {
  if (Array.isArray(source)) return source;
  if (source && typeof source === 'object') return extractPinsArray(source);
  if (typeof source !== 'string' || !source.trim()) {
    throw Error('Provide a review link, token, or feedback JSON.');
  }
  const text = source.trim();
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return extractPinsArray(JSON.parse(text));
    } catch (error) {
      if (error.message === 'Feedback payload must contain a pins array.') throw error;
      throw Error('Invalid feedback JSON.');
    }
  }
  const token = extractPinsToken(text);
  if (token) {
    const dot = token.indexOf('.');
    const version = token.slice(0, dot);
    const raw = Buffer.from(token.slice(dot + 1), 'base64url');
    let jsonBuf;
    try {
      if (version === 'z1') {
        jsonBuf = inflateRawSync(raw, { maxOutputLength: MAX_IMPORT_BYTES });
      } else if (version === 'u1') {
        if (raw.length > MAX_IMPORT_BYTES) throw Error('Review link exceeds maximum size.');
        jsonBuf = raw;
      } else {
        throw Error('Unsupported review token version.');
      }
      return extractPinsArray(JSON.parse(jsonBuf.toString('utf8')));
    } catch (error) {
      if (error.message === 'Feedback payload must contain a pins array.' || error.message.includes('maximum size') || error.message.includes('Unsupported')) {
        throw error;
      }
      throw Error('Invalid or corrupted review link token.');
    }
  }
  if (allowFile) {
    let info;
    try {
      info = await stat(text);
    } catch {
      throw Error('Unrecognized review link or missing feedback file: ' + text);
    }
    if (!info.isFile()) throw Error('Feedback import path is not a file.');
    if (info.size > MAX_IMPORT_BYTES) throw Error('Feedback file exceeds 512 KB limit.');
    try {
      return extractPinsArray(JSON.parse(await readFile(text, 'utf8')));
    } catch (error) {
      if (error.message === 'Feedback payload must contain a pins array.') throw error;
      throw Error('Invalid JSON in feedback file: ' + text);
    }
  }
  throw Error('Paste a valid Flow Atlas review link (#pins=...), token, or JSON.');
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
  await syncFeedbackMarkdown(next, file);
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
  await syncFeedbackMarkdown(next, file);
  return { pin: updated, store: next };
}

export async function deletePin(id, file = defaultFeedbackFile) {
  const store = await readFeedback(file);
  const pins = store.pins.filter(item => item.id !== id);
  if (pins.length === store.pins.length) return null;
  const next = { version: 1, updated: new Date().toISOString(), pins };
  await atomicWriteJson(file, next);
  await syncFeedbackMarkdown(next, file);
  return { id, store: next };
}

function pinFingerprint(pin) {
  return [pin.flowId, pin.scenarioId, pin.stepId, clamp01(pin.x), clamp01(pin.y), pin.note].join('\0');
}

export async function importPins(source, file = defaultFeedbackFile, options = {}) {
  const rawPins = await decodeFeedbackSource(source, options);
  const store = await readFeedback(file);
  const existingIds = new Set(store.pins.map(pin => pin.id));
  const existingKeys = new Set(store.pins.map(pinFingerprint));
  const added = [];
  let skipped = 0;
  for (const item of rawPins) {
    const pin = validatePinInput(item, { preserveId: true });
    const key = pinFingerprint(pin);
    if (existingIds.has(pin.id) || existingKeys.has(key)) {
      skipped++;
      continue;
    }
    if (store.pins.length + added.length >= MAX_PINS) {
      throw Error(`Feedback limit reached (${MAX_PINS} pins). Delete or clear old pins first.`);
    }
    existingIds.add(pin.id);
    existingKeys.add(key);
    added.push(pin);
  }
  if (!added.length) {
    return { imported: 0, skipped, pins: [], store };
  }
  const next = {
    version: 1,
    updated: added[added.length - 1].updatedAt,
    pins: [...store.pins, ...added]
  };
  await atomicWriteJson(file, next);
  await syncFeedbackMarkdown(next, file);
  return { imported: added.length, skipped, pins: added, store: next };
}
