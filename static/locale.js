'use strict';

// Keep message arguments separate from application data. A user's job title can
// be identical to a UI label and must still display exactly as it was entered.
class InterfaceMessage {
  constructor(de, en, args) {
    this.de = de;
    this.en = en;
    this.args = args;
  }
  toString() {
    return this[CockpitLocale.language].replace(/\{(\d+)\}/g, (_, index) => String(this.args[index] ?? ''));
  }
}

function L(de, en, ...args) {
  return new InterfaceMessage(de, en, args);
}

const CockpitLocale = (() => {
  const preference = 'jobcockpit.ui.language';
  const textBindings = new WeakMap();
  const attributeBindings = new WeakMap();
  const originalCopy = new WeakMap();
  const listeners = new Set();
  let attachmentObserver;
  let language = 'de';
  try {
    if (localStorage.getItem(preference) === 'en') language = 'en';
  } catch { /* The switch remains available without browser storage. */ }

  function bindText(node, value) {
    if (value instanceof InterfaceMessage) textBindings.set(node, value);
    else textBindings.delete(node);
    node.data = String(value ?? '');
  }

  function setText(element, value) {
    const text = document.createTextNode('');
    bindText(text, value);
    element.replaceChildren(text);
  }

  function setAttribute(element, name, value) {
    let bindings = attributeBindings.get(element);
    if (value instanceof InterfaceMessage) {
      if (!bindings) attributeBindings.set(element, bindings = new Map());
      bindings.set(name, value);
    } else bindings?.delete(name);
    if (value == null) element.removeAttribute(name);
    else element.setAttribute(name, String(value));
  }

  function remember(element, field, value) {
    let fields = originalCopy.get(element);
    if (!fields) originalCopy.set(element, fields = new Map());
    fields.set(field, value);
  }

  // Called once, on the shipped HTML, before the workspace loads any records.
  function localizePage(translations) {
    const walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const source = node.data;
      const label = source.trim();
      if (!Object.hasOwn(translations, label)) continue;
      const start = source.indexOf(label);
      const value = L(source, source.slice(0, start) + translations[label] + source.slice(start + label.length));
      if (node.parentElement.textContent.trim() === label) remember(node.parentElement, 'text', L(label, translations[label]));
      bindText(node, value);
    }
    for (const element of document.querySelectorAll('[aria-label], [title], [placeholder], optgroup[label], datalist option')) {
      for (const name of ['aria-label', 'title', 'placeholder', 'label']) {
        const source = element.getAttribute(name) ?? (name === 'label' && element.matches('datalist option') ? element.value : null);
        if (source !== null && Object.hasOwn(translations, source)) {
          const value = L(source, translations[source]);
          remember(element, name, value);
          setAttribute(element, name, value);
        }
      }
    }
    for (const button of document.querySelectorAll('[data-language-choice]')) {
      button.addEventListener('click', () => setLanguage(button.dataset.languageChoice));
    }
    reflectChoice();
  }

  function reflectChoice() {
    document.documentElement.lang = language;
    for (const button of document.querySelectorAll('[data-language-choice]')) {
      button.setAttribute('aria-pressed', String(button.dataset.languageChoice === language));
    }
  }

  function refreshTree(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let node = walker.currentNode; node; node = walker.nextNode()) {
      const message = textBindings.get(node);
      if (message && node.data !== String(message)) node.data = String(message);
      const attributes = attributeBindings.get(node);
      if (attributes) for (const [name, value] of attributes) {
        if (node.getAttribute(name) !== String(value)) node.setAttribute(name, String(value));
      }
    }
  }

  function setLanguage(next) {
    if (!['de', 'en'].includes(next) || next === language) return;
    language = next;
    try { localStorage.setItem(preference, next); } catch { /* Session-only selection. */ }
    reflectChoice();
    // Refresh only live, explicitly bound nodes. Keep forms, selections, focus,
    // review tokens, scroll positions and application state in place.
    refreshTree(document.documentElement);
    if (!attachmentObserver) {
      // Editors can detach a pane with a live draft and reattach it later.
      // Only reapply bindings that its original renderer explicitly registered.
      attachmentObserver = new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.isConnected) refreshTree(node);
        }
      });
      attachmentObserver.observe(document.body, { childList: true, subtree: true });
    }
    for (const listener of listeners) listener(next);
  }

  function join(values, separator = ' · ') {
    const parts = values.filter(value => value !== undefined && value !== null && value !== '');
    if (!parts.length) return '';
    const pattern = parts.map((_, i) => '{' + i + '}').join('{' + parts.length + '}');
    return L(pattern, pattern, ...parts, separator);
  }

  function formatDate(iso, options) {
    if (typeof iso !== 'string') return iso;
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!match) return iso;
    if (options) {
      const date = new Date(iso + 'T00:00:00Z');
      if (!Number.isFinite(date.getTime())) return iso;
      const format = {...options, timeZone: 'UTC'};
      return L(date.toLocaleDateString('de-DE', format), date.toLocaleDateString('en-GB', format));
    }
    return L(match[3] + '.' + match[2] + '.' + match[1], match[3] + '/' + match[2] + '/' + match[1]);
  }

  function number(value, options) {
    return L(value.toLocaleString('de-DE', options), value.toLocaleString('en-GB', options));
  }

  return {
    get language() { return language; },
    get locale() { return language === 'de' ? 'de-DE' : 'en-GB'; },
    setLanguage, setText, setAttribute, localizePage, join, formatDate, number,
    onChange(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    original(node, attribute) {
      return originalCopy.get(node)?.get(attribute ?? 'text') ??
        (attribute ? node.getAttribute(attribute) : node.textContent);
    }
  };
})();

function uiText(element, value) { CockpitLocale.setText(element, value); }
function uiAttr(element, name, value) { CockpitLocale.setAttribute(element, name, value); }
