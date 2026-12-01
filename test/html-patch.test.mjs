import test from 'node:test';
import assert from 'node:assert/strict';
import { patchHtml } from '../lib/html-patch.mjs';

const WIDGET = '<script src="/home-stats.js?v=abc" data-och-home-stats="1" defer></script>';
const CHAT = '<script src="/chat-turns.js?v=def" data-och-chat-turns="1" defer></script>';
const options = (extra = {}) => ({ label: 'index.html', widgetTag: WIDGET, chatTag: CHAT, ...extra });
const page = '<!doctype html><html><body><div id="root"></div></body></html>';

test('both tags are added before the closing body', () => {
  const result = patchHtml(page, options());
  assert.equal(result.changed, true);
  assert.match(result.html, /data-och-home-stats="1"/);
  assert.match(result.html, /data-och-chat-turns="1"/);
  assert.ok(result.html.indexOf(WIDGET) < result.html.indexOf('</body>'));
  assert.ok(result.html.indexOf(CHAT) < result.html.indexOf('</body>'));
});

test('an old query version is replaced in place', () => {
  const stale = page.replace(
    '</body>',
    '<script src="/home-stats.js?v=old" data-och-home-stats="1" defer></script><script src="/chat-turns.js?v=old" data-och-chat-turns="1" defer></script></body>',
  );
  const result = patchHtml(stale, options());
  assert.equal(result.changed, true);
  assert.equal(result.html.match(/home-stats\.js/g).length, 1);
  assert.equal(result.html.match(/chat-turns\.js/g).length, 1);
  assert.match(result.html, /home-stats\.js\?v=abc/);
  assert.match(result.html, /chat-turns\.js\?v=def/);
});

test('a current document is left untouched', () => {
  const current = page.replace('</body>', `${WIDGET}\n${CHAT}\n</body>`);
  const result = patchHtml(current, options());
  assert.equal(result.changed, false);
  assert.equal(result.html, current);
});

test('the detached chat drops the widget tag and keeps the chat tag', () => {
  const withBoth = page.replace('</body>', `${WIDGET}\n${CHAT}\n</body>`);
  const result = patchHtml(withBoth, options({ label: 'mini-chat.html', withWidget: false }));
  assert.equal(result.changed, true);
  assert.doesNotMatch(result.html, /home-stats\.js/);
  assert.match(result.html, /chat-turns\.js/);
});

test('unrelated scripts survive', () => {
  const script = '<script src="/assets/main-123.js" defer></script>';
  const result = patchHtml(page.replace('<div id="root"></div>', `<div id="root"></div>${script}`), options());
  assert.match(result.html, /assets\/main-123\.js/);
});

test('a document without a closing body is not rewritten', () => {
  const fragment = '<div id="root"></div>';
  const result = patchHtml(fragment, options());
  assert.equal(result.html, fragment);
});
