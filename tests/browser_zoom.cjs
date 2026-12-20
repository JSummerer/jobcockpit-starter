'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function prepareZoomExtension(evidence) {
  const extension = path.join(evidence, 'qa-zoom-extension');
  fs.mkdirSync(extension, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify({
    name: 'Local viewport measurement', version: '1.0.0', manifest_version: 3,
    permissions: ['tabs'], background: { service_worker: 'background.js' },
  }));
  fs.writeFileSync(path.join(extension, 'background.js'), 'chrome.runtime.onInstalled.addListener(() => {});\n');
  return extension;
}

async function setTabZoom(context, page, factor) {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 5000 });
  const zoom = await worker.evaluate(async ({ url, factor }) => {
    const tabs = await chrome.tabs.query({});
    const tab = tabs.find(item => item.url === url);
    if (!tab) throw Error('Expected preview tab missing');
    await chrome.tabs.setZoom(tab.id, factor);
    return chrome.tabs.getZoom(tab.id);
  }, { url: page.url(), factor });
  assert.equal(zoom, factor);
  return zoom;
}

module.exports = { prepareZoomExtension, setTabZoom };
