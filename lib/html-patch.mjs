// Script-tag patching for OpenChamber's web-dist documents.
// Separate from collect.mjs so the tag handling can be tested without a
// filesystem, a database or the running app.

// Attribute order is not guaranteed after an app-side edit.
const TAG_RE = /<script\b[^>]*\bsrc=["']\/home-stats\.js(?:\?[^"']*)?["'][^>]*><\/script>/i;
const CHAT_TAG_RE = /<script\b[^>]*\bsrc=["']\/chat-turns\.js(?:\?[^"']*)?["'][^>]*><\/script>/i;

// Adds the script tags to one HTML document, keeping existing ones fresh.
// Never rewrites a tag that is already current, so a running app sees no churn.
// `withWidget: false` keeps only the chat rows patch: a detached chat window is
// narrow, and the cost card would eat half of it.
export function patchHtml(source, { label = '', widgetTag = '', chatTag = '', withWidget = true, log = () => {} } = {}) {
  let html = source;
  let changed = false;
  if (withWidget) {
    if (!TAG_RE.test(html)) {
      html = html.replace('</body>', `    ${widgetTag}\n  </body>`);
      changed = true;
      log(`patched ${label}, widget tag added`);
    } else if (!html.includes(widgetTag)) {
      html = html.replace(TAG_RE, widgetTag);
      changed = true;
      log(`patched ${label}, widget tag refreshed`);
    }
  } else if (TAG_RE.test(html)) {
    html = html.replace(TAG_RE, '');
    changed = true;
    log(`patched ${label}, widget tag removed`);
  }
  if (!CHAT_TAG_RE.test(html)) {
    html = html.replace('</body>', `    ${chatTag}\n  </body>`);
    changed = true;
    log(`patched ${label}, chat turns tag added`);
  } else if (!html.includes(chatTag)) {
    html = html.replace(CHAT_TAG_RE, chatTag);
    changed = true;
    log(`patched ${label}, chat turns tag refreshed`);
  }
  return { html, changed };
}
