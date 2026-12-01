// Read-only aggregation over the OpenCode message database.
// Shared by the dev server and the collector that writes the static snapshot.
// Aggregate numbers only: no message text, no prompts, no credentials.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const DB_PATH = process.env.OPENCODE_DB || path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
export const HEATMAP_DAYS = 364;

const pad = (n) => String(n).padStart(2, '0');
const dayKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const dayStart = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const addDays = (ms, n) => {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
};

function emptyBucket(date) {
  return {
    date,
    cost: 0,
    calls: 0,
    sessions: new Set(),
    sessionStats: new Map(),
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    ttftSum: 0,
    ttftN: 0,
    genSum: 0,
    genN: 0,
    timedOutput: 0,
    stepSum: 0,
    stepN: 0,
  };
}

function addMessage(bucket, msg, created, first, done) {
  bucket.calls += 1;
  bucket.cost += Number(msg.cost) || 0;
  bucket.input += Number(msg.tokens?.input) || 0;
  bucket.output += Number(msg.tokens?.output) || 0;
  bucket.reasoning += Number(msg.tokens?.reasoning) || 0;
  bucket.cacheRead += Number(msg.tokens?.cache?.read) || 0;
  bucket.cacheWrite += Number(msg.tokens?.cache?.write) || 0;
  if (first && first > created) {
    bucket.ttftSum += first - created;
    bucket.ttftN += 1;
  }
  if (done && first && done > first) {
    bucket.genSum += done - first;
    bucket.genN += 1;
    // Only tokens from messages that actually have generation timings.
    bucket.timedOutput += (Number(msg.tokens?.output) || 0) + (Number(msg.tokens?.reasoning) || 0);
  }
  if (done && done > created) {
    bucket.stepSum += done - created;
    bucket.stepN += 1;
  }
}

function finaliseBucket(b, titles = new Map()) {
  const sessionList = [...(b.sessionStats || new Map()).entries()]
    .map(([id, stat]) => ({
      id,
      title: String(titles.get(id) || ''),
      cost: Math.round(stat.cost * 1e6) / 1e6,
      calls: stat.calls,
    }))
    .sort((a, b) => b.cost - a.cost)
    .slice(0, 8);
  return {
    date: b.date,
    cost: Math.round(b.cost * 1e6) / 1e6,
    calls: b.calls,
    sessions: b.sessions.size,
    sessionList,
    input: b.input,
    output: b.output,
    reasoning: b.reasoning,
    cacheRead: b.cacheRead,
    cacheWrite: b.cacheWrite,
    ttftMs: b.ttftN ? Math.round(b.ttftSum / b.ttftN) : null,
    tokPerSec: b.genSum > 0 ? Math.round((b.timedOutput / (b.genSum / 1000)) * 10) / 10 : null,
    stepMs: b.stepN ? Math.round(b.stepSum / b.stepN) : null,
  };
}

function sumBuckets(buckets) {
  const total = emptyBucket('');
  for (const b of buckets) {
    total.cost += b.cost;
    total.calls += b.calls;
    for (const s of b.sessions) total.sessions.add(s);
    total.input += b.input;
    total.output += b.output;
    total.reasoning += b.reasoning;
    total.cacheRead += b.cacheRead;
    total.cacheWrite += b.cacheWrite;
    total.ttftSum += b.ttftSum;
    total.ttftN += b.ttftN;
    total.genSum += b.genSum;
    total.genN += b.genN;
    total.timedOutput += b.timedOutput;
    total.stepSum += b.stepSum;
    total.stepN += b.stepN;
  }
  return finaliseBucket(total);
}

export function computeSummary() {
  if (!fs.existsSync(DB_PATH)) {
    return { ok: false, error: 'opencode.db not found', dbPath: DB_PATH };
  }
  const db = new DatabaseSync(DB_PATH, { readOnly: true, timeout: 5000 });
  let schema = null;
  let rows = [];
  const titles = new Map();
  try {
    const tables = new Set(
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name),
    );
    // OpenCode 2.x uses session_message; 1.x uses message with role in JSON.
    if (tables.has('session_message')) {
      const count = Number(db.prepare('SELECT COUNT(*) AS n FROM session_message').get()?.n) || 0;
      if (count > 0) schema = 'v2';
    }
    if (!schema && tables.has('message')) schema = 'v1';
    if (!schema && tables.has('session_message')) schema = 'v2';
    if (!schema) return { ok: false, error: 'no message table (v1/v2)', dbPath: DB_PATH };
    rows =
      schema === 'v2'
        ? db
            .prepare(
              "SELECT session_id, time_created, data FROM session_message WHERE type='assistant' ORDER BY time_created ASC",
            )
            .all()
        : db.prepare('SELECT session_id, time_created, data FROM message ORDER BY time_created ASC').all();
    const titleTable = tables.has('session_v2') ? 'session_v2' : tables.has('session') ? 'session' : null;
    if (titleTable) {
      try {
        for (const row of db.prepare(`SELECT id, title FROM ${titleTable}`).all()) {
          titles.set(row.id, String(row.title || ''));
        }
      } catch {
        // Older schemas may not have a title column; sessions stay unnamed.
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      dbPath: DB_PATH,
    };
  } finally {
    db.close();
  }

  const byDay = new Map();
  const models = new Map();
  let latest = 0;

  for (const row of rows) {
    let msg;
    try {
      msg = JSON.parse(row.data);
    } catch {
      continue;
    }
    if (!msg || !msg.tokens) continue;
    if (schema === 'v1' && String(msg.role || '').toLowerCase() !== 'assistant') continue;
    const created = Number(msg.time?.created ?? row.time_created);
    if (!Number.isFinite(created)) continue;
    latest = Math.max(latest, created);
    const first = Number(msg.time?.firstToken) || 0;
    const done = Number(msg.time?.completed || msg.time?.streamed) || 0;
    const key = dayKey(created);
    if (!byDay.has(key)) byDay.set(key, emptyBucket(key));
    const bucket = byDay.get(key);
    bucket.sessions.add(row.session_id);
    const sessionStat = bucket.sessionStats.get(row.session_id) || { cost: 0, calls: 0 };
    sessionStat.cost += Number(msg.cost) || 0;
    sessionStat.calls += 1;
    bucket.sessionStats.set(row.session_id, sessionStat);
    addMessage(bucket, msg, created, first, done);

    const modelId = msg.model
      ? `${msg.model.providerID || '?'}/${msg.model.id || '?'}`
      : msg.modelID
        ? `${msg.providerID || '?'}/${msg.modelID}`
        : 'unknown';
    const variant = msg.model?.variant || msg.variant || '';
    const modelKey = variant ? `${modelId}#${variant}` : modelId;
    if (!models.has(modelKey)) {
      models.set(modelKey, { model: modelKey, cost: 0, calls: 0, output: 0, ttftSum: 0, ttftN: 0, genSum: 0, genN: 0, timedOutput: 0 });
    }
    const m = models.get(modelKey);
    m.cost += Number(msg.cost) || 0;
    m.calls += 1;
    m.output += (Number(msg.tokens.output) || 0) + (Number(msg.tokens.reasoning) || 0);
    if (first && first > created) {
      m.ttftSum += first - created;
      m.ttftN += 1;
    }
    if (done && first && done > first) {
      m.genSum += done - first;
      m.genN += 1;
      m.timedOutput += (Number(msg.tokens.output) || 0) + (Number(msg.tokens.reasoning) || 0);
    }
  }

  const now = Date.now();
  const today = dayStart(now);
  const heatStart = addDays(today, -(HEATMAP_DAYS - 1));
  const days = [];
  for (let i = 0; i < HEATMAP_DAYS; i += 1) {
    const key = dayKey(addDays(heatStart, i));
    const b = byDay.get(key);
    days.push(b ? finaliseBucket(b, titles) : finaliseBucket(emptyBucket(key), titles));
  }

  const period = (from) => {
    const buckets = [];
    for (const [key, b] of byDay) {
      const t = new Date(`${key}T00:00:00`).getTime();
      if (t >= from) buckets.push(b);
    }
    return sumBuckets(buckets);
  };

  const todayStats = (() => {
    const b = byDay.get(dayKey(today));
    return b ? finaliseBucket(b, titles) : finaliseBucket(emptyBucket(dayKey(today)), titles);
  })();
  const d7 = period(addDays(today, -6));
  const d30 = period(addDays(today, -29));
  const all = sumBuckets([...byDay.values()]);

  // Consecutive days with at least one call, ending today or yesterday.
  let streak = 0;
  let cursor = byDay.has(dayKey(today)) ? today : addDays(today, -1);
  while (byDay.has(dayKey(cursor)) && byDay.get(dayKey(cursor)).calls > 0) {
    streak += 1;
    cursor = addDays(cursor, -1);
  }

  return {
    ok: true,
    schema,
    generatedAt: now,
    latestMessageAt: latest || null,
    range: { from: heatStart, to: addDays(today, 1) },
    activeDays: days.filter((d) => d.calls > 0).length,
    activeDaysAll: [...byDay.values()].filter((b) => b.calls > 0).length,
    streak,
    today: todayStats,
    d7,
    d30,
    all,
    days,
    models: [...models.values()]
      .map((m) => ({
        model: m.model,
        cost: Math.round(m.cost * 1e6) / 1e6,
        calls: m.calls,
        output: m.output,
        ttftMs: m.ttftN ? Math.round(m.ttftSum / m.ttftN) : null,
        tokPerSec: m.genSum > 0 ? Math.round((m.timedOutput / (m.genSum / 1000)) * 10) / 10 : null,
      }))
      .sort((a, b) => b.cost - a.cost)
      .slice(0, 6),
  };
}
