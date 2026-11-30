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
import { computeSummary } from './stats.mjs';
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

  let changed = false;
  if (!TAG_RE.test(html)) {
    html = html.replace('</body>', `    ${SCRIPT_TAG}\n  </body>`);
    changed = true;
    log('patched index.html, widget tag added');
  } else if (!html.includes(SCRIPT_TAG)) {
    html = html.replace(TAG_RE, SCRIPT_TAG);
    changed = true;
    log('patched index.html, widget tag refreshed');
  }
  if (!CHAT_TAG_RE.test(html)) {
    html = html.replace('</body>', `    ${CHAT_SCRIPT_TAG}\n  </body>`);
    changed = true;
    log('patched index.html, chat turns tag added');
  } else if (!html.includes(CHAT_SCRIPT_TAG)) {
    html = html.replace(CHAT_TAG_RE, CHAT_SCRIPT_TAG);
    changed = true;
    log('patched index.html, chat turns tag refreshed');
  }
  if (changed) writeAtomic(indexPath, html);

  log(
    `ok schema=${summary.schema || '?'} days=${summary.days.length} today=${summary.today.calls} calls d7=${summary.d7.calls} cost30=${summary.d30.cost} bytes=${payload.length} turns=${turnsSummary?.count || 0} turnsBytes=${turnsBytes}`,
  );
  console.log(
    `[och-home-stats] ok (${summary.schema || '?'}): today ${summary.today.calls} steps, $${summary.today.cost.toFixed(2)}; d7 ${summary.d7.calls} steps; d30 $${summary.d30.cost.toFixed(2)}; turns ${turnsSummary?.count || 0}`,
  );
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
