/* Use the assets declared by the real page for both jsdom and browser fixtures. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
module.exports = function loadDependencies(window, readSource) {
  const root = process.env.SOURCE_ROOT || path.resolve(__dirname, '..');
  const source = readSource || (file => fs.readFileSync(path.join(root, 'static', file), 'utf8'));
  for (const script of window.document.querySelectorAll('script[defer][src]')) {
    const file = script.getAttribute('src');
    if (!/^\/[a-z0-9_-]+\.js$/.test(file)) throw Error('Unexpected script path ' + file);
    if (!['/app.js', '/finder.js'].includes(file)) {
      window.eval(source(file.slice(1)));
    }
  }
};

// Exercise the real deferred assets in transport tests too. Do not fetch
// any host, path or query string supplied by the document.
module.exports.loadServed = async function loadServed(window, origin) {
  for (const script of window.document.querySelectorAll('script[defer][src]')) {
    const file = script.getAttribute('src');
    if (!/^\/[a-z0-9_-]+\.js$/.test(file)) throw Error('Unexpected script path ' + file);
    if (file === '/finder.js') continue;
    const response = await fetch(origin + file);
    if (!response.ok) throw Error('Script not served: ' + file);
    window.eval(await response.text());
  }
};

// Only serve top-level local styles and scripts. Downloadable examples are
// separate routes. test_source_release checks the HTML against the server.
module.exports.shellAssets = function shellAssets() {
  const page = fs.readFileSync(path.resolve(__dirname, '../static/index.html'), 'utf8');
  const routes = { '/': 'index.html' };
  for (const [, file] of page.matchAll(/(?:src|href)="\/([a-z0-9_-]+\.(?:css|js))"/g)) {
    routes['/' + file] = file;
  }
  if (!routes['/app.js'] || !routes['/style.css']) throw Error('Check the local asset declarations in index.html');
  return routes;
};
