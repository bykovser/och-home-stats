// Dev/demo server for the OpenChamber new-session widget.
// The installed widget does not need it: collect.mjs writes a static snapshot
// into web-dist and the widget reads it from the app origin.
// This server is for preview (/demo), manual checks (/summary) and health.

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { computeSummary, DB_PATH } from './stats.mjs';

const PORT = Number(process.env.OCH_HOME_STATS_PORT || 47821);
const HOST = '127.0.0.1';
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const CACHE_MS = 10_000;

// Cross-origin callers are limited to the app shells and loopback dev pages.
// The widget itself reads /home-stats-data.json from its own origin; this list
// only keeps a deliberate preview or a dev tool from being blocked.
const CORS_ORIGINS = new Set(['openchamber-ui://app', 'capacitor://localhost', 'https://localhost']);
const LOCAL_ORIGIN = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?$/;

function applyCors(req, res) {
  res.setHeader('Vary', 'Origin');
  const origin = String(req.headers.origin || '');
  if (!origin) return;
  if (!CORS_ORIGINS.has(origin) && !LOCAL_ORIGIN.test(origin)) return;
  res.setHeader('Access-Control-Allow-Origin', origin);
}

let cache = null;
let cacheAt = 0;

function getSummary() {
  const now = Date.now();
  if (cache && now - cacheAt < CACHE_MS) return cache;
  try {
    cache = computeSummary();
  } catch (error) {
    cache = { ok: false, error: error instanceof Error ? error.message : String(error), generatedAt: now };
  }
  cacheAt = now;
  return cache;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function file(res, name, type) {
  const full = path.join(PUBLIC_DIR, name);
  if (!fs.existsSync(full)) {
    res.writeHead(404).end('not found');
    return;
  }
  const body = fs.readFileSync(full);
  res.writeHead(200, {
    'Content-Type': type,
    'Cache-Control': 'no-cache',
    'Content-Length': body.length,
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Access-Control-Max-Age': '600',
    });
    res.end();
    return;
  }
  if (req.method === 'POST' && url.pathname === '/dump') {
    // Local debug aid: the page posts its own DOM here for inspection.
    const chunks = [];
    let bytes = 0;
    let stopped = false;
    req.on('data', (chunk) => {
      if (stopped) return;
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) {
        stopped = true;
        json(res, 413, { ok: false, error: 'body too large' });
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (stopped) return;
      const name = (url.searchParams.get('name') || 'app-dom.html').replace(/[^\w.-]/g, '_');
      const dir = path.join(os.tmpdir(), 'opencode');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, name);
      fs.writeFileSync(target, Buffer.concat(chunks));
      json(res, 200, { ok: true, path: target, bytes: fs.statSync(target).size });
    });
    return;
  }
  if (req.method !== 'GET') {
    json(res, 405, { ok: false, error: 'method not allowed' });
    return;
  }
  switch (url.pathname) {
    case '/health':
      json(res, 200, { ok: true, uptime: process.uptime(), db: DB_PATH });
      return;
    case '/summary':
    case '/home-stats-data.json':
      json(res, 200, getSummary());
      return;
    case '/home-stats.js':
      file(res, 'home-stats.js', 'text/javascript; charset=utf-8');
      return;
    case '/demo':
    case '/demo.html':
      file(res, 'demo.html', 'text/html; charset=utf-8');
      return;
    case '/demo-desktop':
    case '/demo-desktop.html':
      file(res, 'demo-desktop.html', 'text/html; charset=utf-8');
      return;
    case '/icons':
    case '/icon-pack':
    case '/icon-pack.html':
      file(res, 'icon-pack.html', 'text/html; charset=utf-8');
      return;
    case '/presentation':
    case '/presentation.html':
      file(res, '../presentation.html', 'text/html; charset=utf-8');
      return;
    default:
      json(res, 404, { ok: false, error: 'not found' });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`[home-stats] http://${HOST}:${PORT} db=${DB_PATH}`);
});

server.on('error', (error) => {
  console.error('[home-stats] server error', error);
  process.exitCode = 1;
});
