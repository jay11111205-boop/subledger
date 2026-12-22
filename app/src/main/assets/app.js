/*
 * SubLedger interface. Plain JavaScript, no framework.
 * Data lives in localStorage inside the app's private WebView storage.
 */
(function () {
  'use strict';

  var L = window.Logic;
  var STORAGE_KEY = 'subledger.v1';
  var LAST_KEY = 'subledger.v1.last';
  var DAMAGED_KEY = 'subledger.v1.damaged';
  var SORTS = ['date', 'cost', 'name'];
  var THEMES = ['auto', 'light', 'dark'];
  var SEARCH_FROM = 6;

  var app = document.getElementById('app');
  var statusEl = document.getElementById('status');
  var bridge = window.Android || null;

  var startMessage = '';
  var state = loadState();
  var query = '';
  var shownDay = '';
  var byName = window.Intl && Intl.Collator
    ? new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }).compare
    : function (a, b) { return a.localeCompare(b); };
  var route = { name: 'list' };
  var pendingImport = null;
  var statusTimer = null;

  /* ---------- storage ---------- */

  function emptyState() {
    return { currency: '$', sort: 'date', theme: 'auto', subs: [] };
  }

  /* Returns a usable state, or null if the text is damaged. */
  function readState(raw) {
    try {
      var data = JSON.parse(raw);
      var clean = L.sanitizeImport(data);
      if (!clean) return null;
      return {
        currency: clean.currency,
        sort: SORTS.indexOf(data.sort) >= 0 ? data.sort : 'date',
        theme: THEMES.indexOf(data.theme) >= 0 ? data.theme : 'auto',
        subs: clean.subs
      };
    } catch (e) {
      return null;
    }
  }

  /*
   * The last good save is kept beside the current one. If the current one is
   * damaged, it is set aside instead of being overwritten.
   */
  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      var good = raw ? readState(raw) : null;
      if (good) return good;
      var last = localStorage.getItem(LAST_KEY);
      var older = last ? readState(last) : null;
      if (raw) {
        try { localStorage.setItem(DAMAGED_KEY, raw); } catch (e) { /* storage full */ }
      }
      if (older) {
        startMessage = 'Your saved data was damaged. The copy from before your last change is back.';
        return older;
      }
      if (raw) startMessage = 'Your saved data could not be read. Import a backup to restore it.';
    } catch (e) {
      startMessage = 'This phone is blocking storage, so changes will not be kept.';
    }
    return emptyState();
  }

  /* Returns false, and says so, if the phone refused the write. */
  function saveState() {
    try {
      var text = JSON.stringify({
        currency: state.currency,
        sort: state.sort,
        theme: state.theme,
        subscriptions: state.subs
      });
      var old = localStorage.getItem(STORAGE_KEY);
      if (old === text) return true;
      localStorage.setItem(STORAGE_KEY, text);
      if (old && readState(old)) {
        try { localStorage.setItem(LAST_KEY, old); } catch (e) { /* the main save worked */ }
      }
      return true;
    } catch (e) {
      say('Could not save. Phone storage may be full.');
      return false;
    }
  }

  function saveAndSay(message, undo) {
    if (saveState()) say(message, undo);
  }

  /* Puts the list back the way it was before a delete or a replace. */
  function undoTo(subs, currency) {
    return function () {
      state.subs = subs;
      state.currency = currency;
      saveAndSay('Put back.');
      go('list');
    };
  }

  function eraseAll() {
    [STORAGE_KEY, LAST_KEY, DAMAGED_KEY].forEach(function (k) {
      localStorage.removeItem(k);
    });
    state = emptyState();
    applyTheme();
  }

  /* ---------- light and dark ---------- */

  function applyTheme() {
    var night = bridge && bridge.isNight ? bridge.isNight()
      : !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    var dark = state.theme === 'dark' || (state.theme === 'auto' && night);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    if (bridge && bridge.setDark) bridge.setDark(dark);
  }

  window.onNightChanged = applyTheme;

  /* ---------- small helpers ---------- */

  function say(message, undo) {
    statusEl.textContent = message;
    if (undo) {
      statusEl.appendChild(h('button', {
        type: 'button', text: 'Undo',
        onclick: function () { undo(); }
      }));
    }
    clearTimeout(statusTimer);
    statusTimer = setTimeout(function () { statusEl.textContent = ''; }, undo ? 8000 : 4000);
  }

  function append(parent, child) {
    if (child === null || child === undefined || child === false) return;
    if (Array.isArray(child)) {
      child.forEach(function (c) { append(parent, c); });
    } else if (typeof child === 'string' || typeof child === 'number') {
      parent.appendChild(document.createTextNode(String(child)));
    } else {
      parent.appendChild(child);
    }
  }

  /* h('div', { class: 'x', onclick: fn }, child, child) */
  function h(tag, props) {
    var el = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  /* A button that needs two taps within four seconds. Replaces confirm(). */
  function confirmButton(label, armedLabel, action) {
    var armed = false;
    var timer = null;
    var b = h('button', { type: 'button', class: 'danger', text: label });
    b.addEventListener('click', function () {
      if (!armed) {
        armed = true;
        b.textContent = armedLabel;
        timer = setTimeout(function () {
          armed = false;
          b.textContent = label;
        }, 4000);
        return;
      }
      clearTimeout(timer);
      action();
    });
    return b;
  }

  function field(label, input, hint) {
    return h('label', { class: 'field' },
      h('span', { class: 'label', text: label }),
      input,
      hint ? h('span', { class: 'hint', text: hint }) : null);
  }

  function money(cents) {
    return L.formatMoney(cents, state.currency);
  }

  function go(name, extra) {
    route = { name: name, id: extra || null };
    render();
    window.scrollTo(0, 0);
  }

  /* ---------- list view ---------- */

  function sorter(mode) {
    return function (a, b) {
      if (a.s.active !== b.s.active) return a.s.active ? -1 : 1;
      if (mode === 'cost') return (b.monthly - a.monthly) || byName(a.s.name, b.s.name);
      if (mode === 'name') return byName(a.s.name, b.s.name);
      return (a.days - b.days) || byName(a.s.name, b.s.name);
    };
  }

  function rowFor(r, today) {
    var s = r.s;
    var trial = L.inTrial(s, today);
    var cycle = L.CYCLES[s.cycle].label;
    var when = L.formatDate(r.next, today) + ' (' + L.describeDays(r.days) + ')';
    var line2 = !s.active ? cycle + ', paused'
      : trial ? 'Free trial, first charge ' + when
        : cycle + ', renews ' + when;
    return h('button', {
      type: 'button',
      class: 'row' + (s.active && r.days <= 7 ? ' soon' : '') + (s.active ? '' : ' paused'),
      onclick: function () { go('form', s.id); }
    },
      h('span', { class: 'line1' },
        h('span', { text: s.name }),
        h('span', { text: money(s.cents) })),
      h('span', { class: 'line2', text: line2 }),
      s.note ? h('span', { class: 'line3', text: s.note }) : null);
  }

  function viewList() {
    var today = L.todayString();
    var t = L.totals(state.subs, today);
    var due = L.upcoming(state.subs, today, 7);
    var paused = state.subs.length - t.active;
    var out = [];

    out.push(h('section', { class: 'summary' },
      h('div', null,
        h('div', { class: 'label', text: 'Per month' }),
        h('div', { class: 'big', text: money(t.monthly) })),
      h('div', null,
        h('div', { class: 'label', text: 'Per year' }),
        h('div', { class: 'big', text: money(t.yearly) }))));

    var meta = t.active + ' active' +
      (t.trials ? ' (' + t.trials + ' on a free trial)' : '') +
      (paused ? ', ' + paused + ' paused' : '');
    if (due.length) {
      meta += '. Next 7 days: ' + money(due.reduce(function (sum, d) { return sum + d.cents; }, 0)) +
        ' across ' + due.length + (due.length === 1 ? ' charge' : ' charges');
    }
    out.push(h('p', { class: 'meta', text: meta }));

    if (!state.subs.length) {
      out.push(h('div', { class: 'empty' },
        h('p', { text: 'No subscriptions yet.' }),
        h('p', { text: 'Add your first one below. Everything stays on this phone.' })));
      return out;
    }

    out.push(h('button', {
      type: 'button', class: 'wide', text: 'See upcoming charges',
      onclick: function () { go('upcoming'); }
    }));

    var rows = state.subs.map(function (s) {
      var next = L.nextRenewal(s.start, s.cycle, today);
      return { s: s, next: next, days: L.daysBetween(today, next), monthly: L.monthlyCents(s) };
    });
    var list = h('div', { class: 'rows' });

    /* Only the rows are redrawn while typing or sorting. */
    function drawRows() {
      var part = document.createDocumentFragment();
      var shown = rows.filter(function (r) { return L.matches(r.s, query); });
      shown.sort(sorter(state.sort));
      shown.forEach(function (r) { part.appendChild(rowFor(r, today)); });
      if (!shown.length) part.appendChild(h('p', { class: 'empty', text: 'Nothing matches that search.' }));
      list.textContent = '';
      list.appendChild(part);
    }

    if (state.subs.length >= SEARCH_FROM) {
      out.push(h('input', {
        type: 'search', class: 'search', 'aria-label': 'Search subscriptions',
        placeholder: 'Search name, category or note', autocomplete: 'off', value: query,
        oninput: function (e) {
          query = e.target.value;
          drawRows();
        }
      }));
    } else {
      query = '';
    }

    var sortSelect = h('select', {
      'aria-label': 'Sort order',
      onchange: function (e) {
        state.sort = e.target.value;
        saveState();
        drawRows();
      }
    },
      h('option', { value: 'date', selected: state.sort === 'date', text: 'Next renewal' }),
      h('option', { value: 'cost', selected: state.sort === 'cost', text: 'Highest cost' }),
      h('option', { value: 'name', selected: state.sort === 'name', text: 'Name' }));
    out.push(h('div', { class: 'sortline' }, h('span', { text: 'Sort by' }), sortSelect));

    drawRows();
    out.push(list);

    var cats = Object.keys(t.byCategory);
    if (cats.length > 1) {
      cats.sort(function (a, b) { return t.byCategory[b] - t.byCategory[a]; });
      out.push(h('h2', { text: 'By category, per month' }));
      cats.forEach(function (c) {
        out.push(barLine(c, t.byCategory[c], t.byCategory[cats[0]]));
      });
    }
    if (t.pausedYearly) {
      out.push(h('p', {
        class: 'small',
        text: 'Your paused subscriptions would cost ' + money(t.pausedYearly) + ' a year.'
      }));
    }

    return out;
  }

  function barLine(label, cents, most) {
    var fill = h('span', { class: 'fill' });
    fill.style.width = (most ? Math.round(cents / most * 100) : 0) + '%';
    return h('div', { class: 'cat' },
      h('span', { text: label }),
      h('span', { text: money(cents) }),
      h('span', { class: 'track', 'aria-hidden': 'true' }, fill));
  }

  /* ---------- upcoming charges ---------- */

  function viewUpcoming() {
    var today = L.todayString();
    var items = L.upcoming(state.subs, today, 30);
    var months = L.forecast(state.subs, today, 12);
    var most = months.reduce(function (m, x) { return Math.max(m, x.cents); }, 0);
    var total = items.reduce(function (sum, i) { return sum + i.cents; }, 0);
    var out = [h('h2', { text: 'Next 30 days' })];

    out.push(h('p', {
      text: items.length
        ? money(total) + ' across ' + items.length + (items.length === 1 ? ' charge.' : ' charges.')
        : 'Nothing is due in the next 30 days.'
    }));
    items.forEach(function (i) {
      out.push(h('button', {
        type: 'button', class: 'row' + (i.days <= 7 ? ' soon' : ''),
        onclick: function () { go('form', i.id); }
      },
        h('span', { class: 'line1' },
          h('span', { text: i.name }),
          h('span', { text: money(i.cents) })),
        h('span', {
          class: 'line2',
          text: L.formatDate(i.date, today) + ' (' + L.describeDays(i.days) + ')' +
            (i.firstCharge ? ', free trial ends' : '')
        })));
    });

    out.push(h('h2', { text: 'Month by month' }));
    out.push(h('p', { class: 'small', text: 'What will really be charged each month. This month counts from today.' }));
    months.forEach(function (m) { out.push(barLine(m.label, m.cents, most)); });
    return out;
  }

  /* ---------- add and edit ---------- */

  function viewForm(id) {
    var editing = null;
    state.subs.forEach(function (s) { if (s.id === id) editing = s; });

    var nameIn = h('input', {
      type: 'text', maxlength: '60', autocomplete: 'off', placeholder: 'Netflix',
      value: editing ? editing.name : ''
    });
    var priceIn = h('input', {
      type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '9.99',
      value: editing ? (editing.cents / 100).toFixed(2) : ''
    });
    var cycleIn = h('select', null, Object.keys(L.CYCLES).map(function (k) {
      return h('option', {
        value: k, text: L.CYCLES[k].label,
        selected: (editing ? editing.cycle : 'monthly') === k
      });
    }));
    var startIn = h('input', {
      type: 'date', value: editing ? editing.start : L.todayString()
    });
    var catIn = h('select', null, L.CATEGORIES.map(function (c) {
      return h('option', {
        value: c, text: c,
        selected: (editing ? editing.category : 'Other') === c
      });
    }));
    var noteIn = h('input', {
      type: 'text', maxlength: '200', autocomplete: 'off', placeholder: 'Optional',
      value: editing ? editing.note : ''
    });
    var activeIn = h('input', { type: 'checkbox', checked: editing ? editing.active : true });
    var trialIn = h('input', {
      type: 'checkbox', checked: editing ? L.inTrial(editing, L.todayString()) : false
    });
    var errorEl = h('p', { class: 'error', role: 'alert' });

    function fail(message) {
      errorEl.textContent = message;
    }

    function save() {
      var name = nameIn.value.trim();
      var typed = priceIn.value.trim();
      if (state.currency && typed.indexOf(state.currency) === 0) typed = typed.slice(state.currency.length);
      var cents = L.parseMoney(typed);
      var today = L.todayString();
      if (!name) return fail('Enter a name.');
      if (cents === null) return fail('Enter a price like 9.99.');
      if (!L.parseDate(startIn.value)) return fail('Pick a renewal date.');
      if (trialIn.checked && startIn.value <= today) {
        return fail('For a free trial, set the renewal date to the day you first get charged.');
      }

      var sub = {
        id: editing ? editing.id : L.newId(),
        name: name,
        cents: cents,
        cycle: cycleIn.value,
        start: startIn.value,
        category: catIn.value,
        note: noteIn.value.trim().slice(0, 200),
        trial: trialIn.checked,
        history: editing ? L.historyAfterEdit(editing, cents, today) : [],
        active: activeIn.checked
      };
      if (editing) {
        state.subs = state.subs.map(function (s) { return s.id === sub.id ? sub : s; });
      } else {
        state.subs = state.subs.concat(sub);
      }
      saveAndSay(editing ? 'Saved.' : 'Added.');
      go('list');
    }

    var actions = h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'primary', text: 'Save', onclick: save }),
      h('button', { type: 'button', text: 'Cancel', onclick: function () { go('list'); } }));
    if (editing) {
      actions.appendChild(confirmButton('Delete', 'Tap again to delete', function () {
        var before = state.subs;
        state.subs = before.filter(function (s) { return s.id !== editing.id; });
        saveAndSay('Deleted ' + editing.name + '.', undoTo(before, state.currency));
        go('list');
      }));
    }

    return [
      field('Name', nameIn),
      field('Price', priceIn, 'What you are charged each time, in ' + state.currency + '.'),
      field('Billed', cycleIn),
      field('Renewal date', startIn, 'Any date works. A date in the past rolls forward on its own.'),
      h('label', { class: 'check' }, trialIn, h('span', { text: 'Free trial. The renewal date is the first charge.' })),
      field('Category', catIn),
      field('Note', noteIn),
      h('label', { class: 'check' }, activeIn, h('span', { text: 'Active. Untick to pause without deleting.' })),
      errorEl,
      actions,
      editing ? details(editing) : null
    ];
  }

  /* Calendar reminder and old prices, shown under an existing subscription. */
  function details(sub) {
    var today = L.todayString();
    var out = [];
    if (sub.active) {
      out.push(h('h2', { text: 'Reminder' }));
      out.push(h('p', { class: 'small', text: 'Opens your calendar app with this renewal filled in. You choose whether to save it there.' }));
      out.push(h('div', { class: 'actions' },
        h('button', { type: 'button', text: 'Add to calendar', onclick: function () { addToCalendar(sub); } })));
    }
    if (sub.history && sub.history.length) {
      out.push(h('h2', { text: 'Past prices' }));
      sub.history.slice().reverse().forEach(function (p) {
        out.push(h('div', { class: 'cat' },
          h('span', { text: 'Until ' + L.formatDate(p.until, today) }),
          h('span', { text: money(p.cents) })));
      });
    }
    return out;
  }

  function addToCalendar(sub) {
    var today = L.todayString();
    var title = sub.name + ' renews (' + money(sub.cents) + ')';
    if (bridge && bridge.addToCalendar) {
      bridge.addToCalendar(title, L.nextRenewal(sub.start, sub.cycle, today), L.repeatRule(sub));
    } else {
      downloadInBrowser(L.buildIcs(sub, today, title), 'renewal.ics', 'text/calendar');
    }
  }

  /* ---------- settings, backup, import ---------- */

  function downloadInBrowser(text, filename, type) {
    var url = URL.createObjectURL(new Blob([text], { type: type }));
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  function exportFile(text, filename, type) {
    if (bridge && bridge.exportFile) bridge.exportFile(text, filename, type);
    else downloadInBrowser(text, filename, type);
  }

  function stamp() {
    return L.todayString().replace(/-/g, '_');
  }

  function exportBackup() {
    exportFile(L.buildExport(state), 'subledger_backup_' + stamp() + '.json', 'application/json');
  }

  function exportSheet() {
    exportFile('\uFEFF' + L.buildCsv(state.subs, L.todayString()), 'subledger_' + stamp() + '.csv', 'text/csv');
  }

  function importBackup() {
    if (bridge && bridge.importBackup) {
      bridge.importBackup();
      return;
    }
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = function () {
      var file = input.files && input.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () { window.onImportedText(String(reader.result)); };
      reader.readAsText(file);
    };
    input.click();
  }

  /* Called by the Android shell, or by the browser fallback above. */
  window.onImportedText = function (text) {
    var clean = null;
    try {
      clean = L.sanitizeImport(JSON.parse(text));
    } catch (e) {
      clean = null;
    }
    if (!clean || (!clean.subs.length && !clean.skipped)) {
      say('That file is not a SubLedger backup.');
      return;
    }
    pendingImport = clean;
    go('import');
  };

  window.onNativeMessage = function (message) {
    say(String(message));
  };

  function viewSettings() {
    var currencyIn = h('input', {
      type: 'text', maxlength: '3', autocomplete: 'off', value: state.currency,
      onchange: function (e) {
        state.currency = e.target.value.trim() || '$';
        e.target.value = state.currency;
        saveAndSay('Currency symbol saved.');
      }
    });
    var themeIn = h('select', {
      onchange: function (e) {
        state.theme = e.target.value;
        applyTheme();
        saveState();
      }
    },
      h('option', { value: 'auto', selected: state.theme === 'auto', text: 'Same as phone' }),
      h('option', { value: 'light', selected: state.theme === 'light', text: 'Light' }),
      h('option', { value: 'dark', selected: state.theme === 'dark', text: 'Dark' }));
    var version = bridge && bridge.getVersion ? bridge.getVersion() : '';

    return [
      field('Currency symbol', currencyIn, 'Shown in front of prices. Examples: $, EUR, GBP.'),
      field('Appearance', themeIn),

      h('h2', { text: 'Backup' }),
      h('p', { text: 'Your data lives only on this phone. Save a backup file now and then so you can restore it after a reinstall or on a new phone.' }),
      h('div', { class: 'actions' },
        h('button', { type: 'button', text: 'Export backup', onclick: exportBackup }),
        h('button', { type: 'button', text: 'Import backup', onclick: importBackup })),

      h('h2', { text: 'Spreadsheet' }),
      h('p', { text: 'Save your list as a CSV file for Excel or Google Sheets. Use a backup, not this, to restore the app.' }),
      h('div', { class: 'actions' },
        h('button', { type: 'button', text: 'Export spreadsheet', onclick: exportSheet })),

      h('h2', { text: 'Erase' }),
      h('div', { class: 'actions' },
        confirmButton('Delete all data', 'Tap again to erase everything', function () {
          eraseAll();
          say('All data deleted.');
          go('list');
        })),

      h('h2', { text: 'About' }),
      h('p', { class: 'small', text: 'SubLedger' + (version ? ' ' + version : '') }),
      h('p', { class: 'small', text: 'Everything stays on this device. The app has no internet permission, so it cannot send your data anywhere.' }),
      h('p', { class: 'small', text: 'iOS version coming soon.' }),
      h('p', { class: 'small', text: 'Not financial advice. Prices and dates are only what you type in.' }),
      h('p', { class: 'small', text: 'Open source under the MIT license. Source: github.com/jay11111205-boop/subledger' })
    ];
  }

  function viewImport() {
    if (!pendingImport) return [h('p', { text: 'Nothing to import.' })];
    var p = pendingImport;
    var msg = 'Found ' + p.subs.length + (p.subs.length === 1 ? ' subscription' : ' subscriptions') + ' in the file.';
    if (p.skipped) msg += ' ' + p.skipped + ' could not be read and will be skipped.';

    return [
      h('p', { text: msg }),
      h('p', { text: 'You have ' + state.subs.length + ' saved now.' }),
      h('div', { class: 'actions' },
        h('button', {
          type: 'button', class: 'primary', text: 'Add to current data',
          onclick: function () {
            var before = state.subs;
            state.subs = L.mergeSubs(before, p.subs);
            pendingImport = null;
            saveAndSay('Imported.', undoTo(before, state.currency));
            go('list');
          }
        }),
        h('button', {
          type: 'button', text: 'Replace current data',
          onclick: function () {
            var undo = undoTo(state.subs, state.currency);
            state.subs = p.subs;
            state.currency = p.currency;
            pendingImport = null;
            saveAndSay('Imported.', undo);
            go('list');
          }
        }),
        h('button', {
          type: 'button', text: 'Cancel',
          onclick: function () { pendingImport = null; go('settings'); }
        }))
    ];
  }

  /* ---------- shell ---------- */

  function render() {
    var title = 'SubLedger';
    var actionLabel = 'Back';
    var actionTarget = 'list';
    var body;

    if (route.name === 'form') {
      var exists = state.subs.some(function (s) { return s.id === route.id; });
      title = exists ? 'Edit subscription' : 'Add subscription';
      body = viewForm(route.id);
    } else if (route.name === 'upcoming') {
      title = 'Upcoming charges';
      body = viewUpcoming();
    } else if (route.name === 'settings') {
      title = 'Settings';
      body = viewSettings();
    } else if (route.name === 'import') {
      title = 'Import backup';
      actionTarget = 'settings';
      body = viewImport();
    } else {
      actionLabel = 'Settings';
      actionTarget = 'settings';
      body = viewList();
    }

    shownDay = L.todayString();
    app.textContent = '';
    app.appendChild(h('header', { class: 'top' },
      h('h1', { text: title }),
      h('button', {
        type: 'button', text: actionLabel,
        onclick: function () {
          if (route.name === 'import') pendingImport = null;
          go(actionTarget);
        }
      })));
    append(app, body);

    if (route.name === 'list') {
      app.appendChild(h('div', { class: 'bar' },
        h('button', {
          type: 'button', class: 'primary', text: 'Add subscription',
          onclick: function () { go('form'); }
        })));
    }
  }

  /* The Android shell asks this when the back button is pressed. */
  window.appBack = function () {
    if (route.name === 'list') return false;
    if (route.name === 'import') {
      pendingImport = null;
      go('settings');
    } else {
      go('list');
    }
    return true;
  };

  /* Dates move on if the app was left open overnight. Forms are left alone. */
  document.addEventListener('visibilitychange', function () {
    var reading = route.name === 'list' || route.name === 'upcoming';
    if (!document.hidden && reading && shownDay !== L.todayString()) render();
  });
  if (window.matchMedia) {
    var mq = matchMedia('(prefers-color-scheme: dark)');
    if (mq.addEventListener) mq.addEventListener('change', applyTheme);
  }

  applyTheme();
  render();
  if (startMessage) say(startMessage);
})();
