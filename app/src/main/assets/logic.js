/*
 * SubLedger logic. Pure functions with no DOM access, so the same file
 * runs in the app and in the Node tests.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Logic = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CYCLES = {
    weekly: { label: 'Weekly', days: 7 },
    biweekly: { label: 'Every 2 weeks', days: 14 },
    monthly: { label: 'Monthly', months: 1 },
    quarterly: { label: 'Every 3 months', months: 3 },
    semiannual: { label: 'Every 6 months', months: 6 },
    yearly: { label: 'Yearly', months: 12 }
  };

  var CATEGORIES = [
    'Streaming', 'Music', 'Software', 'Games', 'Cloud storage',
    'News', 'Fitness', 'Shopping', 'Other'
  ];

  var MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var MAX_CENTS = 1000000000;
  var MAX_HISTORY = 24;

  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function pad(n) {
    return (n < 10 ? '0' : '') + n;
  }

  /* m is 1 to 12 */
  function daysInMonth(y, m) {
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  /* Dates are plain "YYYY-MM-DD" strings so time zones never shift them. */
  function parseDate(s) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof s === 'string' ? s : '');
    if (!m) return null;
    var y = +m[1], mo = +m[2], d = +m[3];
    if (y < 1970 || y > 2200 || mo < 1 || mo > 12) return null;
    if (d < 1 || d > daysInMonth(y, mo)) return null;
    return { y: y, m: mo, d: d };
  }

  function formatParts(p) {
    return p.y + '-' + pad(p.m) + '-' + pad(p.d);
  }

  function dayNumber(p) {
    return Math.round(Date.UTC(p.y, p.m - 1, p.d) / 86400000);
  }

  function fromDayNumber(n) {
    var dt = new Date(n * 86400000);
    return { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
  }

  function compare(a, b) {
    return (a.y - b.y) || (a.m - b.m) || (a.d - b.d);
  }

  /* Keeps the original day of month where it exists, clamps where it does not. */
  function addMonths(p, n) {
    var total = p.y * 12 + (p.m - 1) + n;
    var y = Math.floor(total / 12);
    var m = (total % 12) + 1;
    return { y: y, m: m, d: Math.min(p.d, daysInMonth(y, m)) };
  }

  function todayString(now) {
    var d = now || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* Whole days from one date string to another. Negative if "to" is earlier. */
  function daysBetween(fromStr, toStr) {
    var a = parseDate(fromStr);
    var b = parseDate(toStr);
    if (!a || !b) return null;
    return dayNumber(b) - dayNumber(a);
  }

  /*
   * First renewal on or after today, counted forward from the saved date.
   * A renewal that falls on today counts as today.
   */
  function nextRenewal(startStr, cycle, todayStr) {
    var a = parseDate(startStr);
    var t = parseDate(todayStr);
    if (!a || !t || !has(CYCLES, cycle)) return null;
    if (compare(a, t) >= 0) return formatParts(a);

    var k;
    var span = CYCLES[cycle].days;
    if (span) {
      k = Math.ceil((dayNumber(t) - dayNumber(a)) / span);
      return formatParts(fromDayNumber(dayNumber(a) + k * span));
    }

    var step = CYCLES[cycle].months;
    var monthsApart = (t.y - a.y) * 12 + (t.m - a.m);
    k = Math.max(0, Math.floor(monthsApart / step));
    var cand = addMonths(a, k * step);
    while (compare(cand, t) < 0) {
      k++;
      cand = addMonths(a, k * step);
    }
    return formatParts(cand);
  }

  function addDays(dateStr, n) {
    var p = parseDate(dateStr);
    return p ? formatParts(fromDayNumber(dayNumber(p) + n)) : null;
  }

  /* Every charge date from one day to another, both included. */
  function chargeDates(sub, fromStr, toStr) {
    var out = [];
    var next = nextRenewal(sub.start, sub.cycle, fromStr);
    while (next && next <= toStr && out.length < 1000) {
      out.push(next);
      next = nextRenewal(sub.start, sub.cycle, addDays(next, 1));
    }
    return out;
  }

  /* A free trial runs until its start date, which is the first charge. */
  function inTrial(sub, todayStr) {
    return !!(sub.trial && todayStr && todayStr < sub.start);
  }

  function formatDate(dateStr, todayStr) {
    var p = parseDate(dateStr);
    var t = parseDate(todayStr);
    if (!p) return '';
    var text = MONTH_NAMES[p.m - 1] + ' ' + p.d;
    if (t && p.y !== t.y) text += ', ' + p.y;
    return text;
  }

  function describeDays(n) {
    if (n === 0) return 'today';
    if (n === 1) return 'tomorrow';
    return 'in ' + n + ' days';
  }

  /* Returns whole cents or null. Accepts 9.99, 9,99 and 10. */
  function parseMoney(text) {
    if (typeof text !== 'string') return null;
    var t = text.replace(/\s+/g, '');
    if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(t)) t = t.replace(/,/g, '');
    if (!/^\d{1,9}([.,]\d{1,2})?$/.test(t)) return null;
    var cents = Math.round(parseFloat(t.replace(',', '.')) * 100);
    return cents <= MAX_CENTS ? cents : null;
  }

  function formatMoney(cents, symbol) {
    var neg = cents < 0;
    var abs = Math.abs(Math.round(cents));
    var whole = Math.floor(abs / 100);
    var frac = abs % 100;
    var grouped = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + (symbol || '') + grouped + '.' + pad(frac);
  }

  /* What one subscription costs per month, as a float. */
  function monthlyCents(sub) {
    var c = sub.cents;
    switch (sub.cycle) {
      case 'weekly': return c * 52 / 12;
      case 'biweekly': return c * 26 / 12;
      case 'monthly': return c;
      case 'quarterly': return c / 3;
      case 'semiannual': return c / 6;
      case 'yearly': return c / 12;
    }
    return 0;
  }

  /*
   * Costs per month and per year. Free trials cost nothing yet, so they are
   * counted apart when today's date is given.
   */
  function totals(subs, todayStr) {
    var monthly = 0;
    var active = 0;
    var trials = 0;
    var paused = 0;
    var byCategory = {};
    subs.forEach(function (s) {
      var m = monthlyCents(s);
      if (!s.active) {
        paused += m;
        return;
      }
      active++;
      if (inTrial(s, todayStr)) {
        trials++;
        return;
      }
      monthly += m;
      var cat = s.category || 'Other';
      byCategory[cat] = (byCategory[cat] || 0) + m;
    });
    Object.keys(byCategory).forEach(function (k) {
      byCategory[k] = Math.round(byCategory[k]);
    });
    return {
      monthly: Math.round(monthly),
      yearly: Math.round(monthly * 12),
      active: active,
      trials: trials,
      pausedYearly: Math.round(paused * 12),
      byCategory: byCategory
    };
  }

  /* Actual charges (not monthly averages) that land within the next N days. */
  function dueWithin(subs, todayStr, days) {
    var cents = 0;
    var count = 0;
    subs.forEach(function (s) {
      if (!s.active) return;
      var next = nextRenewal(s.start, s.cycle, todayStr);
      var n = next ? daysBetween(todayStr, next) : null;
      if (n !== null && n <= days) {
        cents += s.cents;
        count++;
      }
    });
    return { cents: cents, count: count };
  }

  /* Each charge in the next N days, soonest first. */
  function upcoming(subs, todayStr, days) {
    var end = addDays(todayStr, days);
    var out = [];
    if (!end) return out;
    subs.forEach(function (s) {
      if (!s.active) return;
      chargeDates(s, todayStr, end).forEach(function (date) {
        out.push({
          id: s.id, name: s.name, cents: s.cents, date: date,
          days: daysBetween(todayStr, date),
          firstCharge: !!s.trial && date === s.start
        });
      });
    });
    out.sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : a.name.localeCompare(b.name);
    });
    return out;
  }

  /* What will really be charged in each calendar month, starting today. */
  function forecast(subs, todayStr, count) {
    var t = parseDate(todayStr);
    var months = [];
    if (!t) return months;
    var first = { y: t.y, m: t.m, d: 1 };
    for (var i = 0; i < count; i++) {
      var p = addMonths(first, i);
      months.push({ y: p.y, m: p.m, label: MONTH_NAMES[p.m - 1] + ' ' + p.y, cents: 0, count: 0 });
    }
    var last = addMonths(first, count - 1);
    last.d = daysInMonth(last.y, last.m);
    subs.forEach(function (s) {
      if (!s.active) return;
      chargeDates(s, todayStr, formatParts(last)).forEach(function (date) {
        var c = parseDate(date);
        var slot = months[(c.y - first.y) * 12 + (c.m - first.m)];
        slot.cents += s.cents;
        slot.count++;
      });
    });
    return months;
  }

  /*
   * Calendar repeat rule. Days 29 to 31 need the long form, because a plain
   * monthly rule skips months that are too short.
   */
  function repeatRule(sub) {
    var p = parseDate(sub.start);
    if (!p || !has(CYCLES, sub.cycle)) return '';
    var c = CYCLES[sub.cycle];
    if (c.days) return 'FREQ=WEEKLY;INTERVAL=' + (c.days / 7);
    var days = [];
    for (var d = 28; d <= p.d; d++) days.push(d);
    var clamp = p.d > 28 ? ';BYMONTHDAY=' + days.join(',') + ';BYSETPOS=-1' : '';
    if (c.months === 12) {
      return 'FREQ=YEARLY' + (p.m === 2 && p.d === 29 ? ';BYMONTH=2' + clamp : '');
    }
    return 'FREQ=MONTHLY;INTERVAL=' + c.months + clamp;
  }

  function icsText(s) {
    return String(s).replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
  }

  /* A one event calendar file, used when there is no calendar app to call. */
  function buildIcs(sub, todayStr, title) {
    var next = nextRenewal(sub.start, sub.cycle, todayStr);
    if (!next) return null;
    return [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//SubLedger//EN', 'BEGIN:VEVENT',
      'UID:' + sub.id + '@subledger',
      'DTSTAMP:' + todayStr.replace(/-/g, '') + 'T000000Z',
      'DTSTART;VALUE=DATE:' + next.replace(/-/g, ''),
      'DTEND;VALUE=DATE:' + addDays(next, 1).replace(/-/g, ''),
      'RRULE:' + repeatRule(sub),
      'SUMMARY:' + icsText(title),
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P1D', 'DESCRIPTION:' + icsText(title), 'END:VALARM',
      'END:VEVENT', 'END:VCALENDAR', ''
    ].join('\r\n');
  }

  /* Text that starts like a formula gets a quote so a spreadsheet won't run it. */
  function csvCell(value) {
    var s = String(value === null || value === undefined ? '' : value);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function buildCsv(subs, todayStr) {
    var lines = [['Name', 'Price', 'Billed', 'Next charge', 'Per month', 'Category', 'Status', 'Note']];
    subs.forEach(function (s) {
      lines.push([
        s.name, (s.cents / 100).toFixed(2), CYCLES[s.cycle].label,
        s.active ? nextRenewal(s.start, s.cycle, todayStr) : '',
        (monthlyCents(s) / 100).toFixed(2), s.category,
        !s.active ? 'Paused' : inTrial(s, todayStr) ? 'Free trial' : 'Active', s.note
      ]);
    });
    return lines.map(function (l) { return l.map(csvCell).join(','); }).join('\r\n') + '\r\n';
  }

  function matches(sub, query) {
    var q = query.trim().toLowerCase();
    return !q || [sub.name, sub.category, sub.note].some(function (t) {
      return String(t || '').toLowerCase().indexOf(q) >= 0;
    });
  }

  function newId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function sanitizeHistory(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (h) {
      return h && typeof h === 'object' && parseDate(h.until) &&
        typeof h.cents === 'number' && h.cents >= 0 && h.cents <= MAX_CENTS;
    }).slice(-MAX_HISTORY).map(function (h) {
      return { cents: Math.round(h.cents), until: h.until };
    });
  }

  /* The old price goes in the history when an edit changes it. */
  function historyAfterEdit(old, newCents, todayStr) {
    var list = old.history || [];
    if (old.cents === newCents) return list;
    return list.concat({ cents: old.cents, until: todayStr }).slice(-MAX_HISTORY);
  }

  /* Returns a clean subscription or null if the input cannot be used. */
  function sanitizeSub(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 60) : '';
    var cents = typeof raw.cents === 'number' && isFinite(raw.cents) ? Math.round(raw.cents) : NaN;
    var start = typeof raw.start === 'string' ? raw.start : '';
    if (!name || !(cents >= 0 && cents <= MAX_CENTS) || !parseDate(start)) return null;
    return {
      id: typeof raw.id === 'string' && raw.id && raw.id.length <= 40 ? raw.id : newId(),
      name: name,
      cents: cents,
      cycle: typeof raw.cycle === 'string' && has(CYCLES, raw.cycle) ? raw.cycle : 'monthly',
      start: start,
      category: CATEGORIES.indexOf(raw.category) >= 0 ? raw.category : 'Other',
      note: typeof raw.note === 'string' ? raw.note.trim().slice(0, 200) : '',
      trial: raw.trial === true,
      history: sanitizeHistory(raw.history),
      active: raw.active !== false
    };
  }

  /*
   * Accepts a backup object or a bare array. Returns
   * { subs, skipped, currency } or null if it is not a backup at all.
   */
  function sanitizeImport(raw) {
    var isArray = Array.isArray(raw);
    var list = isArray ? raw : (raw && Array.isArray(raw.subscriptions) ? raw.subscriptions : null);
    if (!list) return null;
    var subs = [];
    var seen = Object.create(null);
    var skipped = 0;
    list.slice(0, 2000).forEach(function (item) {
      var s = sanitizeSub(item);
      if (!s) {
        skipped++;
        return;
      }
      while (seen[s.id]) s.id = newId();
      seen[s.id] = true;
      subs.push(s);
    });
    skipped += Math.max(0, list.length - 2000);
    var currency = !isArray && raw && typeof raw.currency === 'string' ? raw.currency.trim().slice(0, 3) : '';
    return { subs: subs, skipped: skipped, currency: currency || '$' };
  }

  /* Imported items replace current ones with the same id, the rest are added. */
  function mergeSubs(current, incoming) {
    var result = current.slice();
    var at = Object.create(null);
    result.forEach(function (s, i) { at[s.id] = i; });
    incoming.forEach(function (s) {
      if (s.id in at) {
        result[at[s.id]] = s;
      } else {
        at[s.id] = result.length;
        result.push(s);
      }
    });
    return result;
  }

  function buildExport(state) {
    return JSON.stringify({
      app: 'SubLedger',
      version: 1,
      exportedAt: new Date().toISOString(),
      currency: state.currency,
      subscriptions: state.subs
    }, null, 2);
  }

  return {
    CYCLES: CYCLES,
    CATEGORIES: CATEGORIES,
    parseDate: parseDate,
    todayString: todayString,
    daysBetween: daysBetween,
    nextRenewal: nextRenewal,
    formatDate: formatDate,
    describeDays: describeDays,
    parseMoney: parseMoney,
    formatMoney: formatMoney,
    monthlyCents: monthlyCents,
    totals: totals,
    dueWithin: dueWithin,
    addDays: addDays,
    chargeDates: chargeDates,
    inTrial: inTrial,
    upcoming: upcoming,
    forecast: forecast,
    repeatRule: repeatRule,
    buildIcs: buildIcs,
    buildCsv: buildCsv,
    matches: matches,
    historyAfterEdit: historyAfterEdit,
    newId: newId,
    sanitizeSub: sanitizeSub,
    sanitizeImport: sanitizeImport,
    mergeSubs: mergeSubs,
    buildExport: buildExport
  };
});
