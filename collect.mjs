// Writes the widget snapshot and patches OpenChamber's web-dist.
// Runs from Task Scheduler every few minutes: OpenChamber updates replace
// web-dist, and this puts the widget back.
//
// The app has no extension slot on the new-session screen (SDK 2.8.1 exposes
// panel/page/statusSection/blocks only), so the widget is a small shell patch:
// two script tags in index.html plus files in web-dist.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { computeSummary } from './stats.mjs';
import { DB_PATH } from './stats.mjs';
import { computeTurnStats } from './turns.mjs';

const argValue = (name, fallback) => {
  const prefix = `${name}=`;
  const hit = process.argv.slice(2).find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');

function findWebDist() {
  const candidates = [
    path.join(localAppData, 'Programs', '@openchamberelectron', 'resources', 'web-dist'),
    path.join(localAppData, 'Programs', 'openchamber', 'resources', 'web-dist'),
    path.join(localAppData, 'Programs', '@openchamber', 'electron', 'resources', 'web-dist'),
    path.join(localAppData, 'Programs', 'OpenChamber', 'resources', 'web-dist'),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) || null;
}

const webDist = argValue('--web-dist', findWebDist() || path.join(localAppData, 'Programs', '@openchamberelectron', 'resources', 'web-dist'));
const sourceDir = path.dirname(fileURLToPath(import.meta.url));
const sourceWidget = path.join(sourceDir, 'public', 'home-stats.js');
const sourceChatTurns = path.join(sourceDir, 'public', 'chat-turns.js');
const logDir = path.join(os.homedir(), '.dsh', 'home-stats');
const logPath = path.join(logDir, 'collect.log');
// Hidden-sidebar peek: OpenChamber opens the sidebar when the pointer is
// within 18 px of the left edge (below the header). Widening that strip makes
// the sidebar much easier to reach; the app bundle is minified, so the spot is
// found by its code shape, not by identifier names. The multiplier is kept as
// a constant so a re-run can retune it without hunting the bundle again.
const PEEK_EDGE_RE =
  /window\.innerWidth-([A-Za-z_$][\w$]*)\.clientX:\1\.clientX\)>([A-Za-z_$][\w$]*)(\*\d+(?:\.\d+)?)?\)return false/;
const PEEK_EDGE_FACTOR = 3;
const PEEK_EDGE_BASE = 18;

function widenSidebarPeek() {
  const assetsDir = path.join(webDist, 'assets');
  if (!fs.existsSync(assetsDir)) return 'assets folder not found';
  const files = fs.readdirSync(assetsDir).filter((name) => name.endsWith('.js'));
  for (const name of files) {
    const file = path.join(assetsDir, name);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes('window.innerWidth-')) continue;
    const match = PEEK_EDGE_RE.exec(text);
    if (!match) continue;
    const wanted = `${match[2]}*${PEEK_EDGE_FACTOR}`;
    if (match[3] === `*${PEEK_EDGE_FACTOR}`) return { file: name, changed: false };
    const next =
      text.slice(0, match.index) +
      `window.innerWidth-${match[1]}.clientX:${match[1]}.clientX)>${wanted})return false` +
      text.slice(match.index + match[0].length);
    writeAtomic(file, next);
    log(
      `patched ${name}: sidebar peek hover edge ${PEEK_EDGE_BASE}px -> ${PEEK_EDGE_BASE * PEEK_EDGE_FACTOR}px`,
    );
    return { file: name, changed: true };
  }
  return 'sidebar peek code not found';
}

const MARKER = 'data-och-home-stats="1"';
const CHAT_MARKER = 'data-och-chat-turns="1"';
// Attribute order is not guaranteed after an app-side edit.
const TAG_RE = /<script\b[^>]*\bsrc=["']\/home-stats\.js(?:\?[^"']*)?["'][^>]*><\/script>/i;
const CHAT_TAG_RE = /<script\b[^>]*\bsrc=["']\/chat-turns\.js(?:\?[^"']*)?["'][^>]*><\/script>/i;

function log(line) {
  try {
    fs.mkdirSync(logDir, { recursive: true });
    const stamp = new Date().toISOString();
    fs.appendFileSync(logPath, `${stamp} ${line}\n`, 'utf8');
    if (fs.statSync(logPath).size > 256 * 1024) {
      const tail = fs.readFileSync(logPath, 'utf8').split('\n').slice(-400).join('\n');
      fs.writeFileSync(logPath, tail, 'utf8');
    }
  } catch {
    // logging must never break the collector
  }
}

function fail(message) {
  log(`ERROR ${message}`);
  console.error(message);
  process.exitCode = 1;
}

function writeAtomic(file, content) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, file);
}

// Adds the script tags to one HTML document, keeping existing ones fresh.
// Never rewrites a tag that is already current, so a running app sees no churn.
// `withWidget: false` keeps only the chat rows patch: a detached chat window is
// narrow, and the cost card would eat half of it.
function patchHtml(source, label, { withWidget = true } = {}) {
  let html = source;
  let changed = false;
  if (withWidget) {
    if (!TAG_RE.test(html)) {
      html = html.replace('</body>', `    ${SCRIPT_TAG}\n  </body>`);
      changed = true;
      log(`patched ${label}, widget tag added`);
    } else if (!html.includes(SCRIPT_TAG)) {
      html = html.replace(TAG_RE, SCRIPT_TAG);
      changed = true;
      log(`patched ${label}, widget tag refreshed`);
    }
  } else if (TAG_RE.test(html)) {
    html = html.replace(TAG_RE, '');
    changed = true;
    log(`patched ${label}, widget tag removed`);
  }
  if (!CHAT_TAG_RE.test(html)) {
    html = html.replace('</body>', `    ${CHAT_SCRIPT_TAG}\n  </body>`);
    changed = true;
    log(`patched ${label}, chat turns tag added`);
  } else if (!html.includes(CHAT_SCRIPT_TAG)) {
    html = html.replace(CHAT_TAG_RE, CHAT_SCRIPT_TAG);
    changed = true;
    log(`patched ${label}, chat turns tag refreshed`);
  }
  return { html, changed };
}

// Currency rates for the widget. Cost in the database is always USD; the
// widget multiplies by `rates[code]`. Fetched here so the page needs no CORS
// or network permission, and cached for FX_MAX_AGE_MS so the daily-updating
// free APIs are not hit every few minutes.
const FX_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const FX_TIMEOUT_MS = 5000;
const FX_SOURCES = [
  {
    name: 'open.er-api.com',
    url: 'https://open.er-api.com/v6/latest/USD',
    rates: (json) => (json && json.result === 'success' ? json.rates : null),
    date: (json) => (json && typeof json.time_last_update_utc === 'string' ? json.time_last_update_utc : null),
  },
  {
    name: 'frankfurter.app',
    url: 'https://api.frankfurter.app/latest?from=USD',
    rates: (json) => (json && json.rates ? { ...json.rates, USD: 1 } : null),
    date: (json) => (json && typeof json.date === 'string' ? json.date : null),
  },
  {
    name: 'fawazahmed0',
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
    rates: (json) => {
      if (!json || !json.usd) return null;
      const rates = {};
      for (const [code, value] of Object.entries(json.usd)) {
        if (typeof code === 'string' && code.length === 3) rates[code.toUpperCase()] = value;
      }
      rates.USD = 1;
      return rates;
    },
    date: (json) => (json && typeof json.date === 'string' ? json.date : null),
  },
];

async function fetchJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FX_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function normalizeRates(raw) {
  const rates = {};
  if (!raw || typeof raw !== 'object') return rates;
  for (const [code, value] of Object.entries(raw)) {
    const n = Number(value);
    if (code.length === 3 && Number.isFinite(n) && n > 0) rates[code.toUpperCase()] = n;
  }
  rates.USD = 1;
  return rates;
}

async function loadFx(previous) {
  if (
    previous &&
    previous.rates &&
    Object.keys(previous.rates).length > 2 &&
    Number(previous.fetchedAt) > 0 &&
    Date.now() - Number(previous.fetchedAt) < FX_MAX_AGE_MS
  ) {
    return previous;
  }
  for (const source of FX_SOURCES) {
    try {
      const json = await fetchJson(source.url);
      const rates = normalizeRates(source.rates(json));
      if (Object.keys(rates).length > 2) {
        log(`fx ok: ${source.name}, ${Object.keys(rates).length} currencies`);
        return { base: 'USD', rates, date: source.date(json), source: source.name, fetchedAt: Date.now() };
      }
    } catch (error) {
      log(`fx fail ${source.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (previous && previous.rates && Object.keys(previous.rates).length > 2) {
    log('fx: keeping cached rates');
    return { ...previous, stale: true };
  }
  log('fx: no rates available');
  return null;
}

function readPreviousData() {
  try {
    return JSON.parse(fs.readFileSync(path.join(webDist, 'home-stats-data.json'), 'utf8'));
  } catch {
    return null;
  }
}

// Remaining provider balance. The key lives in OpenCode's credential table and
// never leaves this process: only the numbers go into the snapshot.
const BALANCE_MAX_AGE_MS = 10 * 60 * 1000;
const BALANCE_TIMEOUT_MS = 6000;

function readDeepSeekKey() {
  try {
    const db = new DatabaseSync(DB_PATH, { readOnly: true, timeout: 3000 });
    const row = db
      .prepare(
        "SELECT value FROM credential WHERE integration_id = 'deepseek' AND active = 1 ORDER BY time_updated DESC LIMIT 1",
      )
      .get();
    db.close();
    if (!row || typeof row.value !== 'string') return '';
    const parsed = JSON.parse(row.value);
    const key = typeof parsed?.key === 'string' ? parsed.key.trim() : '';
    return key.startsWith('sk-') ? key : '';
  } catch {
    return '';
  }
}

async function loadBalance(previous) {
  if (
    previous &&
    Number(previous.fetchedAt) > 0 &&
    Date.now() - Number(previous.fetchedAt) < BALANCE_MAX_AGE_MS
  ) {
    return previous;
  }
  const key = readDeepSeekKey();
  if (!key) return previous || null;
  let timer = 0;
  try {
    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), BALANCE_TIMEOUT_MS);
    const response = await fetch('https://api.deepseek.com/user/balance', {
      headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return previous || null;
    const json = await response.json();
    const info = Array.isArray(json?.balance_infos) ? json.balance_infos[0] : null;
    if (!info) return previous || null;
    return {
      available: json.is_available !== false,
      currency: String(info.currency || 'CNY').toUpperCase(),
      total: Number(info.total_balance) || 0,
      granted: Number(info.granted_balance) || 0,
      toppedUp: Number(info.topped_up_balance) || 0,
      fetchedAt: Date.now(),
      source: 'deepseek',
    };
  } catch {
    return previous || null;
  } finally {
    clearTimeout(timer);
  }
}

if (!fs.existsSync(webDist)) {
  fail(`web-dist not found: ${webDist}`);
  process.exit(1);
}
if (!fs.existsSync(sourceWidget)) {
  fail(`widget source not found: ${sourceWidget}`);
  process.exit(1);
}
if (!fs.existsSync(sourceChatTurns)) {
  fail(`chat turns source not found: ${sourceChatTurns}`);
  process.exit(1);
}

// A changing query makes the browser fetch the new script after a soft reload.
const widgetVersion = Math.round(fs.statSync(sourceWidget).mtimeMs).toString(36);
const chatTurnsVersion = Math.round(fs.statSync(sourceChatTurns).mtimeMs).toString(36);
const SCRIPT_TAG = `<script src="/home-stats.js?v=${widgetVersion}" ${MARKER} defer></script>`;
const CHAT_SCRIPT_TAG = `<script src="/chat-turns.js?v=${chatTurnsVersion}" ${CHAT_MARKER} defer></script>`;

const dataPath = path.join(webDist, 'home-stats-data.json');
const widgetPath = path.join(webDist, 'home-stats.js');
const turnsDataPath = path.join(webDist, 'home-stats-turns.json');
const chatTurnsPath = path.join(webDist, 'chat-turns.js');
const indexPath = path.join(webDist, 'index.html');

let html;
try {
  html = fs.readFileSync(indexPath, 'utf8');
  if (!html.includes('</body>')) throw new Error('index.html has no </body>');
} catch (error) {
  fail(`index.html unreadable: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}

let summary;
try {
  summary = computeSummary();
} catch (error) {
  fail(`stats failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
if (!summary.ok) {
  fail(`stats failed: ${summary.error || 'unknown error'}`);
  process.exit(1);
}

let turnsSummary = null;
try {
  turnsSummary = computeTurnStats();
  if (!turnsSummary.ok) log(`turns failed: ${turnsSummary.error || 'unknown error'}`);
} catch (error) {
  log(`turns failed: ${error instanceof Error ? error.message : String(error)}`);
}

try {
  const previous = readPreviousData();
  const fx = await loadFx(previous && previous.fx);
  if (fx) summary.fx = fx;
  const balance = await loadBalance(previous && previous.balance);
  if (balance) summary.balance = balance;
  const payload = JSON.stringify(summary);
  writeAtomic(dataPath, payload);
  fs.copyFileSync(sourceWidget, widgetPath);
  fs.copyFileSync(sourceChatTurns, chatTurnsPath);

  let turnsBytes = 0;
  if (turnsSummary?.ok) {
    const turnsPayload = JSON.stringify({
      generatedAt: turnsSummary.generatedAt,
      schema: turnsSummary.schema,
      count: turnsSummary.count,
      turns: turnsSummary.turns,
      aliases: turnsSummary.aliases,
    });
    writeAtomic(turnsDataPath, turnsPayload);
    turnsBytes = turnsPayload.length;
  }

  const patchedIndex = patchHtml(html, 'index.html');
  html = patchedIndex.html;
  if (patchedIndex.changed) writeAtomic(indexPath, html);

  // A chat opened in its own window loads mini-chat.html, a separate
  // document; without the tags there the stats row stays native.
  const miniChatPath = path.join(webDist, 'mini-chat.html');
  if (fs.existsSync(miniChatPath)) {
    try {
      const mini = patchHtml(fs.readFileSync(miniChatPath, 'utf8'), 'mini-chat.html', { withWidget: false });
      if (mini.changed) writeAtomic(miniChatPath, mini.html);
    } catch (error) {
      log(`mini-chat.html unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  widenSidebarPeek();

  log(
    `ok schema=${summary.schema || '?'} days=${summary.days.length} today=${summary.today.calls} calls d7=${summary.d7.calls} cost30=${summary.d30.cost} bytes=${payload.length} turns=${turnsSummary?.count || 0} turnsBytes=${turnsBytes} fx=${summary.fx ? summary.fx.source : 'none'} balance=${summary.balance ? `${summary.balance.total} ${summary.balance.currency}` : 'none'}`,
  );
  console.log(
    `[och-home-stats] ok (${summary.schema || '?'}): today ${summary.today.calls} steps, $${summary.today.cost.toFixed(2)}; d7 ${summary.d7.calls} steps; d30 $${summary.d30.cost.toFixed(2)}; turns ${turnsSummary?.count || 0}`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
