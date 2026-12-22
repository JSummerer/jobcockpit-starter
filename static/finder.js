'use strict';

const finderActionIcons = {
  search: 'M21 21l-5-5m2-5a7 7 0 1 1-14 0 7 7 0 0 1 14 0Z',
  bookmark: 'M6 3.5h12v17l-6-4-6 4z',
  clock: 'M12 7v5l3 2m6-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  import: 'M12 3v12m-4-4 4 4 4-4M4 15v5h16v-5',
  plus: 'M12 5v14M5 12h14',
  filter: 'M4 7h9m4 0h3M4 17h3m4 0h9m-3-10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  step: 'M4 6h8M4 12h16m-5-5 5 5-5 5M4 18h8',
  file: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5',
  external: 'M13 5h6v6m0-6-8 8m8 1v5H5V5h5',
};

function makeFinderActionIcon(name) {
  const shape = finderActionIcons[name];
  if (!shape) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', shape);
  svg.append(path);
  return svg;
}

// This dialog reads the current workspace, including when another view refreshed it.
// Its callbacks use the same navigation and unsaved-edit checks as ordinary links.
window.CockpitFinder = {
  install({ canOpen, getJobs, getActions, openView, openJob, searchTexts, openTexts }) {
    const t = window.CockpitLanguage?.t ?? (text => text);
    const byId = id => document.getElementById(id);
    const dialog = byId('finder-dialog');
    const input = byId('finder-input');
    const results = byId('finder-results');
    const launcher = byId('open-finder');
    launcher.querySelector('kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : t('Strg K');
    const areas = [...document.querySelectorAll('#workspace-navigation [id$="-tab"]')].map(button => ({
      id: button.id.replace(/-tab$/, ''),
      label: button.querySelector('.nav-label').textContent,
      icon: button.querySelector('svg')
    }));
    let returnFocus;
    const fold = text => text.toLocaleLowerCase('de').normalize('NFD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss');
    const umlauts = { ä: 'ae', ö: 'oe', ü: 'ue' };
    const transliterate = text => text.toLocaleLowerCase('de').normalize('NFC')
      .replace(/[äöü]/g, letter => umlauts[letter]);
    const tokens = text => fold(text).match(/[\p{L}\p{N}]+/gu) || [];

    function close() {
      dialog.close();
      if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
      input.value = '';
      results.replaceChildren();
    }

    function group(heading) {
      const section = document.createElement('section');
      const title = document.createElement('h3');
      title.textContent = heading;
      section.append(title);
      results.append(section);
      return section;
    }

    function option(section, title, detail, action, icon) {
      const button = document.createElement('button');
      button.type = 'button';
      const name = document.createElement('span');
      name.textContent = title;
      if (icon) {
        const mark = document.createElement('span');
        mark.className = 'finder-option-icon';
        mark.append(icon);
        button.append(mark);
      }
      const text = document.createElement('span');
      text.className = 'finder-option-text';
      text.append(name);
      button.append(text);
      if (detail) {
        const description = document.createElement('small');
        description.textContent = detail;
        text.append(description);
      }
      button.addEventListener('click', () => {
        close();
        if (canOpen()) action();
      });
      section.append(button);
    }

    function renderActions(heading, actions) {
      if (!actions.length) return;
      const section = group(heading);
      for (const { label, run, icon } of actions) {
        option(section, label, '', run, makeFinderActionIcon(icon));
      }
    }

    function render() {
      results.replaceChildren();
      const query = fold(input.value.trim());
      const words = query.split(/\s+/);
      const matches = text => {
        const normalized = fold(text), expanded = fold(transliterate(text));
        return words.every(word => normalized.includes(word) || expanded.includes(word));
      };
      const jobs = query ? getJobs().filter(({ id, research, catalog }) =>
        matches([id, research.title, research.employer, research.location, ...(catalog?.location || [])].filter(Boolean).join(' '))) : [];
      jobs.sort((a, b) => Number(fold(b.id) === query) - Number(fold(a.id) === query) ||
        a.research.title.localeCompare(b.research.title, 'de') || a.id.localeCompare(b.id));
      const queryTokens = tokens(query);
      const actions = getActions().filter(action => {
        if (!query) return action.suggest !== false;
        const phrase = [action.label, action.keywords].filter(Boolean).join(' ');
        const actionTokens = tokens(phrase + ' ' + transliterate(phrase));
        return queryTokens.length && queryTokens.every(word => actionTokens.some(token => token.startsWith(word)));
      });
      const localActions = actions.filter(action => action.context);
      const globalActions = actions.filter(action => !action.context);
      const destinations = query ? areas.filter(({ id, label }) => !['jobs', 'new'].includes(id) && matches(label)) : [];
      const roleIcon = byId('jobs-tab').querySelector('svg');

      // “Research” opens Research. A longer command such as “Import
      // research suggestions” can share the keyword without taking Enter.
      // Keep exact, stable job IDs ahead of named areas.
      function renderAreas() {
        if (!destinations.length) return;
        const section = group(t('Bereiche'));
        for (const { id, label, icon } of destinations) option(section, label, '', () => openView(id), icon?.cloneNode(true));
      }
      const namedArea = destinations.some(area => fold(area.label) === query) && (!jobs.length || fold(jobs[0].id) !== query);
      if (namedArea) renderAreas();
      if (jobs.length) {
        const section = group(t('Stellen'));
        for (const job of jobs.slice(0, 8)) {
          const places = job.catalog?.location?.filter(place => place !== 'Unklar') || [];
          const location = places.join(' · ') || job.research.location?.trim();
          const detail = [job.research.employer, location].filter(Boolean).join(' · ');
          option(section, job.research.title, detail, () => openJob(job.id), roleIcon.cloneNode(true));
        }
      }
      renderActions(t('Aktionen für diese Stelle'), localActions);
      if (query) {
        renderActions(t('Aktionen'), globalActions);
      } else {
        renderActions(t('Stellen'), globalActions.filter(action => action.group !== 'intake'));
        renderActions(t('Erfassen'), globalActions.filter(action => action.group === 'intake'));
      }
      if (!namedArea) renderAreas();
      // The list also searches the wording of listings and notes. Offer it
      // last, and only if it finds a job that the names above do not.
      const text = input.value.trim(), inTexts = text ? searchTexts(text) : [], named = new Set(jobs);
      const more = inTexts.some(job => !named.has(job));
      if (more) {
        option(group(t('Weitere Treffer')), t('In Stellentexten und Notizen suchen'),
          inTexts.length + (inTexts.length === 1 ? t(' Stelle') : t(' Stellen')), () => openTexts(text), makeFinderActionIcon('search'));
      }
      const counts = [
        jobs.length > 8 ? t('8 von ') + jobs.length + t(' Stellen') : jobs.length ? jobs.length + (jobs.length === 1 ? t(' Stelle') : t(' Stellen')) : '',
        actions.length ? actions.length + (actions.length === 1 ? t(' Aktion') : t(' Aktionen')) : '',
        destinations.length ? destinations.length + (destinations.length === 1 ? t(' Bereich') : t(' Bereiche')) : '',
      ].filter(Boolean);
      byId('finder-count').textContent = !query ? '' :
        counts.join(' · ') || (more ? t('Nicht in Titel, Unternehmen oder Ort gefunden.') : t('Keine Treffer. Versuche einen anderen Suchbegriff.'));
      results.scrollTop = 0;
    }

    function open() {
      if (!canOpen() || dialog.open) return;
      returnFocus = document.activeElement;
      input.value = '';
      render();
      dialog.showModal();
      input.focus();
    }

    launcher?.addEventListener('click', open);
    byId('finder-close').addEventListener('click', close);
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    input.addEventListener('input', render);
    dialog.addEventListener('keydown', event => {
      if (event.isComposing) return;
      if (event.key === 'Escape') {
        // A native search field may otherwise consume the first Escape to clear its text.
        event.preventDefault();
        event.stopPropagation();
        close();
        return;
      }
      const buttons = [...results.querySelectorAll('button')];
      if (!buttons.length) return;
      if (event.key === 'Enter' && event.target === input && input.value.trim()) {
        event.preventDefault();
        buttons[0].click();
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      if (event.target !== input && !results.contains(event.target)) return;
      const index = buttons.indexOf(event.target);
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? Math.min(index + 1, buttons.length - 1) : index - 1;
      (next < 0 ? input : buttons[next]).focus();
    });
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.repeat || event.altKey || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k' || !canOpen()) return;
      event.preventDefault();
      if (dialog.open) input.focus(); else open();
    });
  }
};
