// Per-turn activity summary for the chat view.
// Reads the same OpenCode database as stats.mjs, but keeps the numbers per
// user turn: how long it took, how many steps/tokens, what the tools did.
// Aggregate numbers only: no message text, no prompts, no credentials.

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { DB_PATH } from './stats.mjs';

const MAX_TURNS = 2000;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|webp|gif|avif|bmp)$/i;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function lineCount(text) {
  if (typeof text !== 'string' || text.length === 0) return 0;
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
  return lines.length;
}

function pathKey(value) {
  return String(value || '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .toLowerCase();
}

function filePath(input) {
  return input?.path ?? input?.filePath ?? input?.file_path ?? input?.file ?? '';
}

function modelLabel(model) {
  if (!model || typeof model !== 'object') return '';
  const provider = model.providerID || model.provider || '?';
  const id = model.id || model.modelID || '?';
  const variant = model.variant ? `#${model.variant}` : '';
  return `${provider}/${id}${variant}`;
}

function parseJson(value) {
  try {
    return typeof value === 'string' ? JSON.parse(value) : value;
  } catch {
    return null;
  }
}

function detectSchema(db) {
  const names = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name),
  );
  if (names.has('session_message')) return 'v2';
  if (names.has('message')) return 'v1';
  return null;
}

function loadMessages(db, schema) {
  if (schema === 'v2') {
    return db
      .prepare('SELECT id, session_id, type, seq, time_created, data FROM session_message ORDER BY session_id, seq ASC')
      .all();
  }
  return db
    .prepare('SELECT id, session_id, time_created, data FROM message ORDER BY session_id, time_created ASC')
    .all();
}

function loadParts(db, schema) {
  const names = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name),
  );
  const table = schema === 'v2' && names.has('session_part') ? 'session_part' : names.has('part') ? 'part' : null;
  if (!table) return new Map();
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => column.name));
  const typeColumn = columns.has('type') ? 'type' : 'NULL AS type';
  const order = columns.has('ordinal')
    ? 'ordinal'
    : columns.has('time_created')
      ? 'time_created'
      : 'rowid';
  const rows = db
    .prepare(`SELECT message_id, session_id, ${typeColumn}, data FROM ${table} ORDER BY message_id, ${order} ASC`)
    .all();
  const byMessage = new Map();
  for (const row of rows) {
    const data = parseJson(row.data) || {};
    const part = { ...row, type: row.type || data.type || '' };
    const list = byMessage.get(row.message_id);
    if (list) list.push(part);
    else byMessage.set(row.message_id, [part]);
  }
  return byMessage;
}

function emptyStats(turn) {
  return {
    sessionID: turn.sessionID,
    start: turn.start,
    end: 0,
    durationMs: 0,
    live: false,
    steps: 0,
    tokens: { input: 0, output: 0, reasoning: 0, generated: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    tools: 0,
    commands: 0,
    scripts: 0,
    created: 0,
    changedFiles: 0,
    additions: 0,
    deletions: 0,
    reads: 0,
    readFiles: 0,
    readLines: 0,
    searches: 0,
    web: 0,
    memory: 0,
    images: 0,
    vision: 0,
    compactions: 0,
    compactionWords: 0,
    compactionTokens: 0,
    shellSearches: 0,
    shellReads: 0,
    shellWrites: 0,
    words: 0,
    thinking: 0,
    failed: 0,
    subagents: 0,
    model: '',
  };
}

function wordCount(text) {
  if (typeof text !== 'string') return 0;
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

// Shell commands hide the real work: rg/grep for searches, cat/Get-Content for
// reads, Set-Content/redirects for writes. Count the obvious ones, best effort.
const SHELL_SEARCH = /^(rg|ripgrep|grep|egrep|fgrep|findstr|select-string|fd|ag|ack)(\.exe)?$/;
const SHELL_READ = /^(cat|type|get-content|gc|head|tail|less|more|bat)(\.exe)?$/;
const SHELL_WRITE =
  /^(set-content|add-content|out-file|tee|new-item|copy-item|move-item|remove-item|del|erase|rm|mkdir|md|ren|rename-item)(\.exe)?$/;

function classifyShell(stats, command) {
  if (typeof command !== 'string' || !command.trim()) return;
  const segments = command.split(/&&|\|\||[;|\n]/).slice(0, 40);
  for (const raw of segments) {
    let seg = raw.trim();
    if (!seg) continue;
    seg = seg.replace(/^(?:powershell(?:\.exe)?|pwsh|cmd(?:\.exe)?|bash|sh)\b[^"']*?["']?/i, '');
    seg = seg.replace(/^\(|\)$/g, '').trim();
    if (!seg) continue;
    if (/^git\s+(?:grep|ls-files)\b/i.test(seg) || /^(?:rg|grep|findstr|select-string)\b/i.test(seg)) {
      stats.shellSearches += 1;
      continue;
    }
    const first = seg.split(/\s+/)[0].replace(/^["']|["']$/g, '').toLowerCase();
    const base = first.split(/[\\/]/).pop() || '';
    if (SHELL_SEARCH.test(base)) stats.shellSearches += 1;
    else if (SHELL_READ.test(base)) stats.shellReads += 1;
    else if (SHELL_WRITE.test(base)) stats.shellWrites += 1;
    if (/(^|[^<])>{1,2}\s*\S/.test(seg) && !/2>&1/.test(seg)) stats.shellWrites += 1;
  }
}

function classifyTool(stats, name, nested = false) {
  const tool = String(name || '').toLowerCase();
  if (tool === 'shell' || tool === 'bash') stats.commands += 1;
  if (!nested && (tool === 'execute' || tool === 'run_code')) stats.scripts += 1;
  if (
    tool.startsWith('sharedmem_') ||
    tool.startsWith('brain_') ||
    tool.includes('knowledge') ||
    tool.startsWith('openchamber_memory') ||
    tool.startsWith('memory_')
  ) {
    stats.memory += 1;
  }
  if (
    tool.startsWith('clover') ||
    tool === 'generate_image' ||
    tool === 'generate_video' ||
    tool === 'openchamber_image'
  ) {
    stats.images += 1;
  }
  if (tool.includes('image_analysis') || tool === 'vision' || tool === 'analyze_image') {
    stats.vision += 1;
  }
  if (
    tool === 'webfetch' ||
    tool === 'web_search' ||
    tool === 'web_search_ddg' ||
    tool === 'web_fetch_ts' ||
    tool === 'ds_search'
  ) {
    stats.web += 1;
  }
  if (tool === 'grep' || tool === 'glob') stats.searches += 1;
  if (tool === 'subagent') stats.subagents += 1;
}

function applyPart(stats, part, changed, readFiles) {
  const data = parseJson(part.data);
  if (!data) return;
  if (part.type === 'reasoning') stats.thinking += 1;
  if (part.type === 'text' || part.type === 'reasoning') {
    const text =
      typeof data.text === 'string'
        ? data.text
        : typeof data.content === 'string'
          ? data.content
          : '';
    stats.words += wordCount(text);
  }
  if (part.type !== 'tool') return;
  const name = String(data.name || data.tool || '');
  const state = data.state || {};
  const input = state.input || {};
  const ok = state.status === 'completed';
  stats.tools += 1;
  if (state.status === 'error') stats.failed += 1;

  classifyTool(stats, name);
  if ((name === 'shell' || name === 'bash') && typeof input.command === 'string') {
    classifyShell(stats, input.command);
  }
  if (name === 'execute' || name === 'run_code') {
    const calls = Array.isArray(state.metadata?.toolCalls) ? state.metadata.toolCalls : [];
    for (const call of calls) classifyTool(stats, call?.tool, true);
  }
  if (name === 'write' && ok) {
    stats.created += 1;
    const key = pathKey(filePath(input));
    if (key) {
      changed.add(key);
      stats.additions += lineCount(input.content);
    }
  } else if (name === 'edit' && ok) {
    const key = pathKey(filePath(input));
    if (key) changed.add(key);
    const patch = Array.isArray(state.metadata?.files)
      ? state.metadata.files.find((file) => typeof file?.patch === 'string')?.patch
      : '';
    if (patch) {
      for (const line of patch.split(/\r?\n/)) {
        if (line.startsWith('+') && !line.startsWith('+++')) stats.additions += 1;
        else if (line.startsWith('-') && !line.startsWith('---')) stats.deletions += 1;
      }
    } else {
      stats.additions += lineCount(input.newString);
      stats.deletions += lineCount(input.oldString);
    }
  } else if ((name === 'patch' || name === 'apply_patch') && ok) {
    const text = String(input.patchText || input.patch || input.diff || '');
    if (text) {
      for (const line of text.split(/\r?\n/)) {
        if (line.startsWith('*** Update File:') || line.startsWith('*** Add File:')) {
          const key = pathKey(line.replace(/^\*\*\* (?:Update|Add) File:\s*/, ''));
          if (key) changed.add(key);
        } else if (line.startsWith('+') && !line.startsWith('+++')) {
          stats.additions += 1;
        } else if (line.startsWith('-') && !line.startsWith('---')) {
          stats.deletions += 1;
        }
      }
    }
  }

  if (name === 'read') {
    stats.reads += 1;
    const key = pathKey(filePath(input));
    if (key) readFiles.add(key);
    if (ok && IMAGE_EXT_RE.test(String(filePath(input) || ''))) stats.vision += 1;
    if (ok) {
      const text = state.content;
      const lines = Array.isArray(text)
        ? text.reduce((sum, block) => sum + lineCount(block?.text), 0)
        : lineCount(text);
      stats.readLines += lines;
    }
  }
}

function finalizeTurn(turn, partsByMessage, now) {
  const stats = emptyStats(turn);
  stats.compactions = num(turn.compactions);
  stats.compactionWords = num(turn.compactionWords);
  stats.compactionTokens = num(turn.compactionTokens);
  const changed = new Set();
  const readFiles = new Set();
  let completed = 0;
  let streamed = 0;

  for (const assistant of turn.assistants) {
    const msg = assistant.msg;
    stats.steps += 1;
    const finished = num(msg.time?.completed);
    const streamedAt = num(msg.time?.streamed);
    if (finished) completed = Math.max(completed, finished);
    if (streamedAt) streamed = Math.max(streamed, streamedAt);
    if (msg.model) stats.model = modelLabel(msg.model) || stats.model;
    else if (msg.modelID) {
      stats.model = `${msg.providerID || '?'}/${msg.modelID}${msg.variant ? `#${msg.variant}` : ''}`;
    }
    stats.cost += num(msg.cost);
    stats.tokens.input += num(msg.tokens?.input);
    stats.tokens.output += num(msg.tokens?.output);
    stats.tokens.reasoning += num(msg.tokens?.reasoning);
    stats.tokens.cacheRead += num(msg.tokens?.cache?.read ?? msg.tokens?.cacheRead);
    stats.tokens.cacheWrite += num(msg.tokens?.cache?.write ?? msg.tokens?.cacheWrite);

    const parts = partsByMessage.get(assistant.id);
    if (parts) for (const part of parts) applyPart(stats, part, changed, readFiles);
  }

  stats.tokens.generated = stats.tokens.output + stats.tokens.reasoning;
  stats.tokens.total = stats.tokens.input + stats.tokens.generated;
  stats.changedFiles = changed.size;
  stats.readFiles = readFiles.size;
  stats.searches += stats.shellSearches;

  const last = turn.assistants.at(-1)?.msg;
  const lastCompleted = num(last?.time?.completed);
  const lastStreamed = num(last?.time?.streamed);
  stats.start = Math.max(0, stats.start);
  const endedAt = Math.max(completed, streamed, lastCompleted, lastStreamed);
  stats.live = lastCompleted === 0 && now - stats.start < 15 * 60_000;
  stats.end = stats.live ? now : endedAt || now;
  stats.durationMs = Math.max(0, stats.end - stats.start);
  return stats;
}

export function computeTurnStats() {
  if (!fs.existsSync(DB_PATH)) {
    return { ok: false, error: 'opencode.db not found', dbPath: DB_PATH };
  }
  const db = new DatabaseSync(DB_PATH, { readOnly: true, timeout: 5000 });
  try {
    const schema = detectSchema(db);
    if (!schema) return { ok: false, error: 'no message table (v1/v2)', dbPath: DB_PATH };
    const messages = loadMessages(db, schema);
    const partsByMessage = loadParts(db, schema);
    const turns = new Map();
    let current = null;
    let currentSession = '';

    for (const row of messages) {
      if (row.session_id !== currentSession) {
        currentSession = row.session_id;
        current = null;
      }
      const msg = parseJson(row.data) || {};
      const type = schema === 'v2' ? row.type : String(msg.role || '');
      const isUser = type === 'user';
      const isAssistant = type === 'assistant';
      if (isUser) {
        current = {
          id: row.id,
          sessionID: row.session_id,
          start: num(msg.time?.created) || num(row.time_created),
          assistants: [],
        };
        continue;
      }
      // A compaction belongs to the turn that just filled the context.
      if (type === 'compaction') {
        if (current) {
          current.compactions = num(current.compactions) + 1;
          current.compactionWords = num(current.compactionWords) + wordCount(msg.summary);
          const tokens = msg.tokens || {};
          current.compactionTokens =
            num(current.compactionTokens) + num(tokens.output) + num(tokens.reasoning);
        }
        continue;
      }
      if (!isAssistant) continue;
      if (!current) {
        current = {
          id: row.id,
          sessionID: row.session_id,
          start: num(msg.time?.created) || num(row.time_created),
          assistants: [],
        };
      }
      current.assistants.push({ id: row.id, msg });
      turns.set(current.id, current);
    }

    const now = Date.now();
    const out = {};
    const aliases = {};
    let count = 0;
    for (const turn of [...turns.values()].sort((a, b) => b.start - a.start)) {
      if (turn.assistants.length === 0) continue;
      const stats = finalizeTurn(turn, partsByMessage, now);
      out[turn.id] = stats;
      for (const assistant of turn.assistants) aliases[assistant.id] = turn.id;
      count += 1;
      if (count >= MAX_TURNS) break;
    }

    return {
      ok: true,
      schema,
      generatedAt: now,
      turns: out,
      aliases,
      count,
      sessions: new Set(Object.values(out).map((turn) => turn.sessionID)).size,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      dbPath: DB_PATH,
    };
  } finally {
    db.close();
  }
}
