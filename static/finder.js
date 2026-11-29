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
  install({ canOpen, getJobs, getActions, openView, openJob, displayLocation }) {
    const byId = id => document.getElementById(id);
    const dialog = byId('finder-dialog');
    const input = byId('finder-input');
    const results = byId('finder-results');
    const launcher = byId('open-finder');
    uiText(launcher.querySelector('kbd'), /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : L('Strg K', 'Ctrl K'));
    const areas = [...document.querySelectorAll('#workspace-navigation button')].map(button => ({
      id: button.id.replace(/-tab$/, ''),
      label: CockpitLocale.original(button.querySelector('.nav-label')),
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

    function option(section, key, title, detail, action, icon) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.finderKey = key;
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
      for (const { id, label, run, icon } of actions) {
        option(section, 'action:' + id, label, '', run, makeFinderActionIcon(icon));
      }
    }

    function render({ keepPosition = false } = {}) {
      const focusedOption = keepPosition && results.contains(document.activeElement)
        ? document.activeElement.dataset.finderKey : null;
      const scrollTop = keepPosition ? results.scrollTop : 0;
      results.replaceChildren();
      const query = fold(input.value.trim());
      const words = query.split(/\s+/);
      const matches = text => {
        const normalized = fold(text), expanded = fold(transliterate(text));
        return words.every(word => normalized.includes(word) || expanded.includes(word));
      };
      const jobs = query ? getJobs().filter(({ id, research, catalog }) => {
        const places = catalog?.location || [];
        return matches([id, research.title, research.employer, research.location, ...places,
          ...places.filter(place => place !== 'Unklar').map(displayLocation)].filter(Boolean).join(' '));
      }) : [];
      jobs.sort((a, b) => Number(fold(b.id) === query) - Number(fold(a.id) === query) ||
        a.research.title.localeCompare(b.research.title, CockpitLocale.locale) || a.id.localeCompare(b.id));
      const queryTokens = tokens(query);
      const actions = getActions().filter(action => {
        if (!query) return action.suggest !== false;
        const phrase = [action.label, action.keywords].filter(Boolean).join(' ');
        const actionTokens = tokens(phrase + ' ' + transliterate(phrase));
        return queryTokens.length && queryTokens.every(word => actionTokens.some(token => token.startsWith(word)));
      });
      const localActions = actions.filter(action => action.context);
      const globalActions = actions.filter(action => !action.context);
      const destinations = query ? areas.filter(({ id, label }) => !['jobs', 'new'].includes(id) && matches(String(label))) : [];
      const roleIcon = byId('jobs-tab').querySelector('svg');

      if (jobs.length) {
        const section = group(L('Stellen', 'Jobs'));
        for (const job of jobs.slice(0, 8)) {
          const places = job.catalog?.location?.filter(place => place !== 'Unklar') || [];
          const location = places.map(displayLocation).join(' · ') || job.research.location?.trim();
          const detail = [job.research.employer, location].filter(Boolean).join(' · ');
          option(section, 'job:' + job.id, job.research.title, detail, () => openJob(job.id), roleIcon.cloneNode(true));
        }
      }
      renderActions(L('Aktionen für diese Stelle', 'Actions for this job'), localActions);
      if (query) {
        renderActions(L('Aktionen', 'Actions'), globalActions);
      } else {
        renderActions(L('Stellen', 'Jobs'), globalActions.filter(action => action.group !== 'intake'));
        renderActions(L('Erfassen', 'Add and import'), globalActions.filter(action => action.group === 'intake'));
      }
      if (destinations.length) {
        const section = group(L('Bereiche', 'Views'));
        for (const { id, label, icon } of destinations) {
          option(section, 'view:' + id, label, '', () => openView(id), icon?.cloneNode(true));
        }
      }
      const counts = [
        jobs.length > 8 ? L('8 von {0} Stellen', '8 of {0} jobs', CockpitLocale.number(jobs.length)) :
          resultCount(jobs.length, L('1 Stelle', '1 job'), L('{0} Stellen', '{0} jobs', jobs.length)),
        resultCount(actions.length, L('1 Aktion', '1 action'), L('{0} Aktionen', '{0} actions', actions.length)),
        resultCount(destinations.length, L('1 Bereich', '1 view'), L('{0} Bereiche', '{0} views', destinations.length)),
      ];
      uiText(byId('finder-count'), !query ? '' : CockpitLocale.join(counts) ||
        L('Keine Treffer. Versuche einen anderen Suchbegriff.', 'No results. Try another search term.'));
      results.scrollTop = scrollTop;
      if (focusedOption) {
        const replacement = [...results.querySelectorAll('button')].find(button => button.dataset.finderKey === focusedOption);
        (replacement || input).focus({ preventScroll: true });
      }
    }

    function resultCount(count, singular, plural) {
      return count === 0 ? '' : count === 1 ? singular : plural;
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
    input.addEventListener('input', () => render());
    CockpitLocale.onChange(() => { if (dialog.open) render({ keepPosition: true }); });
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
