import { validateSnapshot, summarizeSnapshot } from './saveState.js';

// Browser save slots: one current save and one hidden backup per slot.
// A save is a JSON record with a checksum and a strict validator, so damaged or wrong
// files are rejected before anything is changed.

export function slotIds(settings) {
  const ids = [];
  for (let i = 1; i <= settings.saves.slotCount; i++) ids.push(`slot${i}`);
  return ids;
}

export function slotLabel(settings, slotId) {
  const index = slotIds(settings).indexOf(slotId);
  return index >= 0 ? `Slot ${index + 1}` : 'Slot';
}

export function mainKey(settings, slotId) {
  return `${settings.saves.storageKey}.${slotId}`;
}

export function backupKey(settings, slotId) {
  return `${settings.saves.storageKey}.${slotId}.backup`;
}

// Two mixed 32-bit hashes plus the length, so small edits are very unlikely to slip through.
export function hashString(text) {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 16777619);
    h2 = Math.imul(h2 ^ c, 0x85ebca6b);
    h2 ^= h2 >>> 13;
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}${text.length.toString(16)}`;
}

// Stable string form (sorted keys) so a checksum does not depend on key order.
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(',')}}`;
}

function payloadOf(record) {
  return {
    format: record.format,
    version: record.version,
    slot: record.slot,
    savedAt: record.savedAt,
    summary: record.summary,
    state: record.state,
  };
}

export function makeRecord(settings, slotId, summary, state, savedAt = Date.now()) {
  const record = {
    format: settings.saves.format,
    version: settings.saves.version,
    slot: slotId,
    savedAt,
    summary,
    state,
  };
  record.checksum = hashString(stableStringify(payloadOf(record)));
  return record;
}

function validateSummary(summary) {
  if (summary === null || typeof summary !== 'object' || Array.isArray(summary)) return 'no summary';
  if (!Number.isInteger(summary.day) || summary.day < 1) return 'bad summary day';
  if (!Number.isFinite(summary.time) || summary.time < 0) return 'bad summary time';
  if (!Number.isInteger(summary.people) || summary.people < 0) return 'bad summary people';
  if (!Number.isInteger(summary.buildings) || summary.buildings < 0) return 'bad summary buildings';
  if (!Number.isInteger(summary.wave) || summary.wave < 0) return 'bad summary wave';
  return null;
}

// Checks format, version, slot, checksum and the whole game state.
export function verifyRecord(settings, value, expectedSlot = null) {
  let record = value;
  if (typeof value === 'string') {
    try {
      record = JSON.parse(value);
    } catch {
      return { ok: false, error: 'not JSON' };
    }
  }
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    return { ok: false, error: 'not a save record' };
  }
  if (record.format !== settings.saves.format) return { ok: false, error: 'wrong format' };
  if (record.version !== settings.saves.version) return { ok: false, error: 'wrong version' };
  if (typeof record.checksum !== 'string') return { ok: false, error: 'no checksum' };
  const slots = slotIds(settings);
  if (!slots.includes(record.slot)) return { ok: false, error: 'bad slot' };
  if (expectedSlot !== null && record.slot !== expectedSlot) return { ok: false, error: 'wrong slot' };
  if (typeof record.savedAt !== 'number' || !Number.isFinite(record.savedAt) || record.savedAt <= 0) {
    return { ok: false, error: 'bad saved time' };
  }
  const summaryError = validateSummary(record.summary);
  if (summaryError) return { ok: false, error: summaryError };
  const expected = hashString(stableStringify(payloadOf(record)));
  if (record.checksum !== expected) return { ok: false, error: 'checksum mismatch' };
  const stateResult = validateSnapshot(record.state, settings);
  if (!stateResult.ok) return { ok: false, error: stateResult.error };
  return { ok: true, record, error: null };
}

function storageGet(key) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return undefined;
  }
}

function storageSet(key, value) {
  window.localStorage.setItem(key, value);
}

function storageRemove(key) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Ignore unavailable storage.
  }
}

// Reads the current save. If it is damaged, the hidden backup is tried instead.
export function readSlot(settings, slotId) {
  const mainRaw = storageGet(mainKey(settings, slotId));
  const backupRaw = storageGet(backupKey(settings, slotId));
  if (mainRaw === null && backupRaw === null) {
    return { status: 'empty', slot: slotId, source: null, record: null, mainDamaged: false, reason: null };
  }
  if (mainRaw !== null) {
    const main = verifyRecord(settings, mainRaw, slotId);
    if (main.ok) {
      return { status: 'ok', slot: slotId, source: 'main', record: main.record, mainDamaged: false, reason: null };
    }
    if (backupRaw !== null) {
      const backup = verifyRecord(settings, backupRaw, slotId);
      if (backup.ok) {
        return {
          status: 'ok', slot: slotId, source: 'backup', record: backup.record,
          mainDamaged: true, reason: null,
        };
      }
      return { status: 'damaged', slot: slotId, source: null, record: null, mainDamaged: true, reason: main.error };
    }
    return { status: 'damaged', slot: slotId, source: null, record: null, mainDamaged: true, reason: main.error };
  }
  const backup = verifyRecord(settings, backupRaw, slotId);
  if (backup.ok) {
    return {
      status: 'ok', slot: slotId, source: 'backup', record: backup.record,
      mainDamaged: false, reason: null,
    };
  }
  return { status: 'damaged', slot: slotId, source: null, record: null, mainDamaged: false, reason: backup.error };
}

// Lists every slot in menu order.
export function listSlots(settings) {
  return slotIds(settings).map((slotId) => ({ ...readSlot(settings, slotId) }));
}

// Writes the current save first, then mirrors it to the hidden backup.
export function writeSlot(settings, slotId, record) {
  const text = JSON.stringify(record);
  try {
    storageSet(mainKey(settings, slotId), text);
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : 'Could not write the save.' };
  }
  try {
    storageSet(backupKey(settings, slotId), text);
    return { ok: true, backupSaved: true, error: null };
  } catch {
    // The current save is safe; the old backup stays as it was.
    return { ok: true, backupSaved: false, error: null };
  }
}

export function deleteSlot(settings, slotId) {
  storageRemove(mainKey(settings, slotId));
  storageRemove(backupKey(settings, slotId));
}

// The most recently saved slot that can be loaded.
export function latestSlot(settings) {
  let best = null;
  for (const slot of listSlots(settings)) {
    if (slot.status !== 'ok') continue;
    if (!best || slot.record.savedAt > best.record.savedAt) best = slot;
  }
  return best;
}

export function buildSummary(settings, snapshot) {
  const summary = summarizeSnapshot(snapshot, settings);
  return summary;
}

export function exportSlot(settings, slotId) {
  const slot = readSlot(settings, slotId);
  if (slot.status !== 'ok') {
    return { ok: false, error: slot.status === 'empty' ? 'That slot is empty.' : 'That save is damaged and has no usable backup.' };
  }
  return { ok: true, text: JSON.stringify(slot.record, null, 2), record: slot.record };
}

// Reads an import file. Any broken or wrong file returns ok:false before any write.
export function parseImport(settings, text, targetSlot) {
  if (typeof text !== 'string' || text.trim().length === 0) {
    return { ok: false, error: 'That file is empty.' };
  }
  if (text.length > settings.saves.maxImportChars) {
    return { ok: false, error: 'That file is too large to be a save.' };
  }
  const checked = verifyRecord(settings, text);
  if (!checked.ok) {
    return { ok: false, error: 'That file is not a valid save.', detail: checked.error };
  }
  const record = makeRecord(settings, targetSlot, checked.record.summary, checked.record.state);
  return { ok: true, record, error: null };
}
