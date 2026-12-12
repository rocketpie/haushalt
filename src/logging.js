'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { nowIso } = require('./util');

const RETENTION_DAYS = 7;
const MAX_EVENT_BYTES = 1024 * 1024;
const DAY_MS = 86_400_000;
const SECRET_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'proxy-authorization',
]);

const IMAGE_TYPES = [
  {
    mime: 'image/png',
    matches: (buffer) =>
      buffer.length >= 8 &&
      buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  },
  {
    mime: 'image/jpeg',
    matches: (buffer) =>
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff,
  },
  {
    mime: 'image/webp',
    matches: (buffer) =>
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP',
  },
];

function randomId() {
  return crypto.randomUUID();
}

// Logs are meant to be safe to hand to an admin. Secrets only appear in
// headers, URLs and cookie-style values, so redaction stays intentionally
// narrow: prompts and model responses must remain fully readable.
function redactText(value) {
  return String(value ?? '')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(
      /((?:authorization|proxy-authorization|x-api-key|api-key)\s*[:=]\s*)([^\s,;]+)/gi,
      '$1[redacted]',
    )
    .replace(/([?&](?:c|code|token|key|api[_-]?key)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/(\/auth\/confirm\?c=)[^\s)]+/gi, '$1[redacted]');
}

function redactSensitive(value) {
  if (Array.isArray(value)) return value.map((entry) => redactSensitive(entry));
  if (value && typeof value === 'object') {
    const redacted = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SECRET_KEYS.has(key.toLowerCase())) {
        redacted[key] = '[redacted]';
      } else {
        redacted[key] = redactSensitive(entry);
      }
    }
    return redacted;
  }
  if (typeof value === 'string') return redactText(value);
  return value;
}

function headersToObject(headers) {
  if (!headers) return null;
  if (typeof headers.entries === 'function') {
    return Object.fromEntries(headers.entries());
  }
  return { ...headers };
}

function truncateEvent(event) {
  const text = JSON.stringify(event);
  if (Buffer.byteLength(text) <= MAX_EVENT_BYTES) return text;

  const shortened = {
    ...event,
    truncated: true,
    message: redactText(String(event.message || '').slice(0, 2_000)),
    data: {
      truncated: true,
      bytes: Buffer.byteLength(text),
      preview: JSON.stringify(event.data ?? null).slice(0, 800_000),
    },
  };
  return JSON.stringify(shortened);
}

function dateFolder(createdAt) {
  return String(createdAt).slice(0, 10);
}

function safeId(value) {
  return /^[A-Za-z0-9_-]{1,200}$/.test(String(value || '')) ? String(value) : null;
}

function createLogStore({
  dataDir,
  logger = console,
  now = () => new Date(),
} = {}) {
  const logDir = path.join(dataDir, 'log');
  const rollingDir = path.join(logDir, 'rolling');
  const manualDir = path.join(logDir, 'manual');

  let reportingWriteFailure = false;

  function report(level, message) {
    if (reportingWriteFailure) return;
    reportingWriteFailure = true;
    try {
      logger[level]?.(`[log] ${message}`);
    } catch {
      // The request must never fail because logging failed.
    } finally {
      reportingWriteFailure = false;
    }
  }

  function ensureDirectory(dir) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // Filesystems without POSIX modes are acceptable; writing must still work.
    }
  }

  function writeLine(file, line) {
    try {
      ensureDirectory(path.dirname(file));
      fs.appendFileSync(file, `${line}\n`, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // See ensureDirectory.
      }
      return true;
    } catch (error) {
      report('error', `Schreiben fehlgeschlagen: ${error.message}`);
      return false;
    }
  }

  function normalizeEvent(input = {}) {
    const createdAt = input.created_at || nowIso(now());
    const retention = input.retention === 'manual' ? 'manual' : 'auto';
    return {
      id: input.id || randomId(),
      created_at: createdAt,
      level: input.level || 'info',
      kind: input.kind || 'server_log',
      retention,
      request_id: input.request_id || null,
      email: input.email ? String(input.email).toLowerCase() : null,
      route: input.route || null,
      event: input.event || null,
      message: input.message ? redactText(input.message) : null,
      data: input.data === undefined ? null : redactSensitive(input.data),
      ...(input.screenshot ? { screenshot: input.screenshot } : {}),
    };
  }

  function appendRolling(input) {
    const event = normalizeEvent(input);
    const file = path.join(rollingDir, dateFolder(event.created_at), 'events.jsonl');
    writeLine(file, truncateEvent(event));
    return event;
  }

  function appendManual(issueId, input) {
    const id = safeId(issueId);
    if (!id) return null;
    const event = normalizeEvent({ ...input, retention: 'manual' });
    const file = path.join(manualDir, `${id}.jsonl`);
    writeLine(file, truncateEvent(event));
    return event;
  }

  function readJsonLines(file) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return [];
    }
    const events = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line));
      } catch {
        // A partial line can remain after an abrupt process stop. It must not
        // hide the rest of the file from the admin view.
      }
    }
    return events;
  }

  function rollingFiles({ newestFirst = true } = {}) {
    let days;
    try {
      days = fs
        .readdirSync(rollingDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(entry.name))
        .map((entry) => entry.name)
        .sort();
    } catch {
      return [];
    }
    if (newestFirst) days.reverse();
    return days.map((day) => path.join(rollingDir, day, 'events.jsonl'));
  }

  function listRolling() {
    const events = [];
    for (const file of rollingFiles()) events.push(...readJsonLines(file));
    return events.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  }

  function findRollingByRequestId(requestId) {
    if (!requestId) return [];
    return listRolling()
      .filter((event) => event.request_id === requestId)
      .reverse();
  }

  function listManual() {
    let files;
    try {
      files = fs
        .readdirSync(manualDir)
        .filter((name) => name.endsWith('.jsonl'))
        .sort();
    } catch {
      return [];
    }

    const issues = [];
    for (const name of files) {
      const id = name.slice(0, -'.jsonl'.length);
      const seen = new Set();
      const events = readJsonLines(path.join(manualDir, name))
        .filter((event) => {
          if (seen.has(event.id)) return false;
          seen.add(event.id);
          return true;
        })
        .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      if (events.length === 0) continue;
      issues.push({
        id,
        created_at: events[0].created_at,
        updated_at: events.at(-1).created_at,
        count: events.length,
        events,
        has_screenshot: fs.existsSync(path.join(manualDir, `${id}.png`)),
      });
    }
    return issues.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  }

  function readManual(issueId) {
    const id = safeId(issueId);
    if (!id) return null;
    const events = readJsonLines(path.join(manualDir, `${id}.jsonl`));
    if (events.length === 0) return null;
    return {
      id,
      created_at: events[0].created_at,
      updated_at: events.at(-1).created_at,
      count: events.length,
      events,
      has_screenshot: fs.existsSync(path.join(manualDir, `${id}.png`)),
    };
  }

  function copyRollingToManual(requestId, issueId) {
    const id = safeId(issueId);
    if (!id || !requestId) return 0;
    const existing = new Set(
      readJsonLines(path.join(manualDir, `${id}.jsonl`)).map((event) => event.id),
    );
    let copied = 0;
    for (const event of findRollingByRequestId(requestId)) {
      if (existing.has(event.id)) continue;
      appendManual(id, event);
      existing.add(event.id);
      copied += 1;
    }
    return copied;
  }

  function deleteManual(issueId) {
    const id = safeId(issueId);
    if (!id) return false;
    let removed = false;
    for (const file of [path.join(manualDir, `${id}.jsonl`), path.join(manualDir, `${id}.png`)]) {
      try {
        fs.unlinkSync(file);
        removed = true;
      } catch (error) {
        if (error.code !== 'ENOENT') report('warn', `Löschen fehlgeschlagen: ${error.message}`);
      }
    }
    return removed;
  }

  function imageType(buffer) {
    return IMAGE_TYPES.find((type) => type.matches(buffer))?.mime || null;
  }

  function saveManualScreenshot(issueId, buffer) {
    const id = safeId(issueId);
    if (!id || !Buffer.isBuffer(buffer)) return false;
    const mime = imageType(buffer);
    if (!mime) return false;
    try {
      ensureDirectory(manualDir);
      const file = path.join(manualDir, `${id}.png`);
      fs.writeFileSync(file, buffer, { mode: 0o600 });
      try {
        fs.chmodSync(file, 0o600);
      } catch {
        // See ensureDirectory.
      }
      return true;
    } catch (error) {
      report('error', `Screenshot konnte nicht gespeichert werden: ${error.message}`);
      return false;
    }
  }

  function readManualScreenshot(issueId) {
    const id = safeId(issueId);
    if (!id) return null;
    try {
      const buffer = fs.readFileSync(path.join(manualDir, `${id}.png`));
      const mime = imageType(buffer);
      return mime ? { buffer, mime } : null;
    } catch {
      return null;
    }
  }

  function cleanup(current = now()) {
    const cutoff = new Date(current.getTime() - RETENTION_DAYS * DAY_MS)
      .toISOString()
      .slice(0, 10);
    let removed = 0;
    let days;
    try {
      days = fs.readdirSync(rollingDir, { withFileTypes: true });
    } catch {
      return 0;
    }
    for (const entry of days) {
      if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
      if (entry.name >= cutoff) continue;
      try {
        fs.rmSync(path.join(rollingDir, entry.name), { recursive: true, force: true });
        removed += 1;
      } catch (error) {
        report('warn', `Aufräumen fehlgeschlagen: ${error.message}`);
      }
    }
    return removed;
  }

  function createRequestLog({
    requestId = randomId(),
    email = null,
    route = null,
    page = null,
  } = {}) {
    const buffered = [];
    let failed = false;
    let failureReason = '';

    function record(input) {
      const event = normalizeEvent({
        request_id: requestId,
        email,
        route,
        ...input,
        retention: 'auto',
      });
      buffered.push({ event, written: false });
      return event;
    }

    function start(summary = {}) {
      const event = normalizeEvent({
        request_id: requestId,
        email,
        route,
        kind: 'assistant',
        event: 'assistant.request_started',
        level: 'info',
        message: 'Assistant request started.',
        data: { page, ...summary },
        retention: 'auto',
      });
      appendRolling(event);
      buffered.push({ event, written: true });
      return event;
    }

    function markFailure(reason) {
      failed = true;
      if (!failureReason) failureReason = String(reason || 'assistant_error');
    }

    function flush() {
      if (failed) {
        for (const entry of buffered) appendManual(requestId, entry.event);
        appendManual(requestId, {
          request_id: requestId,
          email,
          route,
          kind: 'assistant',
          event: 'assistant.request_failed',
          level: 'error',
          message: `Assistant request failed: ${failureReason}`,
          data: { reason: failureReason, events: buffered.length },
        });
      } else {
        for (const entry of buffered) {
          if (!entry.written) appendRolling(entry.event);
        }
      }
      buffered.length = 0;
      return { failed, requestId };
    }

    return { requestId, email, route, page, record, start, markFailure, flush };
  }

  return {
    logDir,
    rollingDir,
    manualDir,
    appendRolling,
    appendManual,
    createRequestLog,
    listRolling,
    listManual,
    readManual,
    findRollingByRequestId,
    copyRollingToManual,
    deleteManual,
    saveManualScreenshot,
    readManualScreenshot,
    cleanup,
  };
}

function eventFromMessage(message) {
  const match = /^\[([^\]]+)\]/.exec(String(message || ''));
  return match ? match[1] : 'server';
}

function createLogger({ logStore, console: consoleImpl = console, now = () => new Date() } = {}) {
  function write(level, message, meta = {}) {
    const text = `${now().toISOString()} ${message}`;
    consoleImpl[level]?.(text);
    if (!logStore) return;
    try {
      logStore.appendRolling({
        level,
        kind: 'server_log',
        retention: 'auto',
        event: meta.event || eventFromMessage(message),
        message: String(message),
        request_id: meta.requestId || meta.request_id || null,
        email: meta.email || null,
        route: meta.route || null,
        data: meta.data ?? null,
      });
    } catch {
      // The console output above is the fallback.
    }
  }

  return {
    info: (message, meta) => write('info', message, meta),
    warn: (message, meta) => write('warn', message, meta),
    error: (message, meta) => write('error', message, meta),
  };
}

module.exports = {
  RETENTION_DAYS,
  createLogStore,
  createLogger,
  headersToObject,
  redactSensitive,
  redactText,
};
